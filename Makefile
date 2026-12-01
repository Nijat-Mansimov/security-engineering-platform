# Security Engineering Platform — developer entry points.
SHELL := /bin/bash
.DEFAULT_GOAL := help

COMPOSE ?= docker compose
VENV    ?= .venv
PY      := $(VENV)/bin

.PHONY: scan sbom perf dast up-observability backup restore dr-drill
.PHONY: help env install install-node install-python build lint typecheck test test-node test-python test-go \
        format up down reset logs ps migrate migrate-dev migrate-status smoke ci clean dev-api dev-worker dev-converter

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

env: ## Create .env with random secrets (idempotent)
	@./scripts/generate-env.sh

install: install-node install-python ## Install all dependencies

install-node:
	npm ci --ignore-scripts
	npm run prisma:generate

install-python:
	test -d $(VENV) || python3 -m venv $(VENV)
	$(PY)/pip install -q --upgrade pip
	$(PY)/pip install -q -e './converter[dev]' -e './apps/converter[dev]'

build: ## Build all Node packages and apps
	npm run build

lint: ## Lint TypeScript and Python
	npm run lint
	npm run format:check
	$(PY)/ruff check converter apps/converter
	$(PY)/ruff format --check converter apps/converter

typecheck: ## Type-check TypeScript and Python
	npm run typecheck
	cd converter && ../$(PY)/mypy
	cd apps/converter && ../../$(PY)/mypy

test: test-node test-python test-go ## Run all unit/HTTP tests (no infrastructure needed)

test-node:
	npm test

test-python:
	$(PY)/pytest -q converter apps/converter

GO_IMAGE ?= golang:1.27.4-bookworm
GO_RUN = docker run --rm -v "$(CURDIR)/apps/connector-agent":/src -w /src -e GOFLAGS=-mod=mod $(GO_IMAGE)

test-go: ## Connector agent: gofmt, vet, tests (in Docker; no local Go needed)
	$(GO_RUN) sh -c 'test -z "$$(gofmt -l .)" && go vet ./... && go test ./...'

format: ## Auto-format code
	npm run format
	$(PY)/ruff format converter apps/converter

up: env ## Build and start the full stack, wait until healthy
	$(COMPOSE) up -d --build --wait api worker converter connector-gateway keycloak forgejo opensearch

up-observability: env ## Stack + OpenTelemetry Collector, Tempo, Prometheus, Grafana
	OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318 $(COMPOSE) --profile observability up -d --build --wait api worker converter connector-gateway keycloak forgejo opensearch otel-collector tempo prometheus grafana

down: ## Stop the stack (keeps data volumes)
	$(COMPOSE) down

reset: ## Stop the stack and DELETE local data volumes
	$(COMPOSE) down -v

logs: ## Follow service logs
	$(COMPOSE) logs -f --tail=100

ps: ## Show service status
	$(COMPOSE) ps -a

social-login: ## Configure GitHub/Google/Microsoft sign-in in local Keycloak from *_OAUTH_* values in .env
	@node --env-file=.env scripts/keycloak-social-login.mjs

migrate: ## Apply migrations (prisma migrate deploy) via the migrate container
	$(COMPOSE) run --rm migrate

migrate-dev: ## Create a new migration from schema changes: make migrate-dev name=<change>
	@test -n "$(name)" || (echo "usage: make migrate-dev name=<change>" && exit 1)
	set -a && source .env && set +a && \
	  DATABASE_URL="$$MIGRATION_DATABASE_URL" npm run migrate:dev -w @sep/database -- --name "$(name)"

migrate-status: ## Show migration status
	set -a && source .env && set +a && \
	  DATABASE_URL="$$MIGRATION_DATABASE_URL" npm run migrate:status -w @sep/database

smoke: ## Run integration tests against the running stack
	./scripts/smoke-test.sh

dev-api: ## Run the API on the host (needs `make up` for postgres/redis)
	set -a && source .env && set +a && PORT=$${API_PORT_DEV:-3100} npm run start:dev -w @sep/api

dev-worker: ## Run the worker on the host
	set -a && source .env && set +a && HEALTH_PORT=$${WORKER_HEALTH_PORT_DEV:-3101} npm run start:dev -w @sep/worker

dev-converter: ## Run the converter on the host with reload
	CONVERTER_DOCS_ENABLED=true $(PY)/uvicorn --factory sep_converter_service.main:create_app --reload --port 8100

TRIVY_IMAGE ?= aquasec/trivy:0.76.2
SCAN_IMAGES ?= sep/api:dev sep/worker:dev sep/connector-gateway:dev sep/converter:dev sep/connector-agent:dev
TRIVY = docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v trivy-cache:/root/.cache -v "$(CURDIR)":/repo:ro -v "$(CURDIR)/sbom":/out $(TRIVY_IMAGE)

scan: ## Scan built images and the repo for HIGH/CRITICAL vulnerabilities (Trivy)
	@mkdir -p sbom
	@set -e; for image in $(SCAN_IMAGES); do echo "== $$image"; $(TRIVY) image --quiet --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --scanners vuln $$image; done
	$(TRIVY) fs --quiet --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --scanners vuln,misconfig --skip-dirs node_modules --skip-dirs .venv /repo

sbom: ## CycloneDX SBOMs for every image and the repository (sbom/)
	@mkdir -p sbom
	@for image in $(SCAN_IMAGES); do name=$$(echo $$image | tr '/:' '__'); $(TRIVY) image --quiet --format cyclonedx --output /out/$$name.cdx.json $$image; done
	$(TRIVY) fs --quiet --format cyclonedx --output /out/repository.cdx.json --skip-dirs node_modules --skip-dirs .venv /repo
	@ls -1 sbom

backup: ## Encrypted backup (PostgreSQL, Forgejo DB + Git data) to S3/MinIO (profile backup)
	$(COMPOSE) --profile backup up -d --wait minio
	scripts/backup/backup.sh

restore: ## Restore a backup: make restore BACKUP_ID=<id>
	@test -n "$(BACKUP_ID)" || (echo "BACKUP_ID is required" && exit 2)
	scripts/backup/restore.sh $(BACKUP_ID)

dr-drill: ## Destroy local data volumes, restore from object storage, compare (needs DRILL_CONFIRM=destroy-local-data)
	$(COMPOSE) --profile backup up -d --wait minio
	scripts/backup/dr-drill.sh

ZAP_IMAGE ?= zaproxy/zap-stable:2.17.0
dast: ## OWASP ZAP API scan of the running API from its OpenAPI document (reports in tests/security/reports)
	@mkdir -p tests/security/reports && chmod 777 tests/security/reports
	docker run --rm --network sep_default -v "$(CURDIR)/tests/security/reports":/zap/wrk:rw $(ZAP_IMAGE) \
	  zap-api-scan.py -t http://api:3000/api/docs/openapi.json -f openapi -r zap-report.html -J zap-report.json -I -z "-Xmx2g" || true
	@python3 tests/security/zap-summary.py tests/security/reports/zap-report.json

K6_IMAGE ?= grafana/k6:1.8.2
perf: ## k6 load test against the running stack (USERS, DURATION, WRITE_RATE overridable)
	set -a && source .env && set +a && \
	  RATE_LIMIT_MAX_REQUESTS=100000 $(COMPOSE) up -d --wait api >/dev/null 2>&1 && \
	  docker run --rm --network sep_default -v "$(CURDIR)/tests/performance":/scripts:ro -v "$(CURDIR)/tests/performance":/results \
	    -e KEYCLOAK_ADMIN_PASSWORD -e USERS=$${USERS:-10} -e DURATION=$${DURATION:-2m} -e WRITE_RATE=$${WRITE_RATE:-5} \
	    $(K6_IMAGE) run --quiet --summary-export=/results/last-summary.json /scripts/api-load.js; \
	  status=$$?; $(COMPOSE) up -d --wait api >/dev/null 2>&1; exit $$status

ci: lint typecheck build test ## Everything CI runs before integration tests

clean: ## Remove build artefacts
	npm run clean
	find . -name __pycache__ -type d -prune -exec rm -rf {} +
