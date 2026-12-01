# ECS on Fargate. Each service runs in private subnets; only the ALB (API) and
# the NLB (connector gateway mTLS passthrough, Git SSH) are internet-facing.
resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_cloudwatch_log_group" "services" {
  for_each          = toset(["api", "worker", "converter", "connector-gateway", "forgejo", "migrate", "backup"])
  name              = "/sep/${var.environment}/${each.key}"
  retention_in_days = 90
  kms_key_id        = aws_kms_key.data.arn
}

resource "aws_service_discovery_private_dns_namespace" "internal" {
  name = "sep.internal"
  vpc  = aws_vpc.main.id
}

resource "aws_service_discovery_service" "internal" {
  for_each = toset(["api", "converter", "forgejo"])
  name     = each.key
  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.internal.id
    dns_records {
      type = "A"
      ttl  = 10
    }
    routing_policy = "MULTIVALUE"
  }
}

locals {
  secret_arn = merge(
    { for k, s in aws_secretsmanager_secret.generated : k => s.arn },
    { for k, s in aws_secretsmanager_secret.external : k => s.arn },
    {
      redis-auth-token      = aws_secretsmanager_secret.redis.arn
      database-url-app      = aws_secretsmanager_secret.database_url["app"].arn
      database-url-migrator = aws_secretsmanager_secret.database_url["migrator"].arn
    },
  )

  node_environment = {
    NODE_ENV                 = "production"
    LOG_LEVEL                = "info"
    REDIS_HOST               = aws_elasticache_replication_group.redis.primary_endpoint_address
    REDIS_PORT               = "6379"
    REDIS_TLS                = "true"
    FORGEJO_URL              = "http://forgejo.sep.internal:3000"
    FORGEJO_ADMIN_USERNAME   = "sep-admin"
    OPENSEARCH_URL           = "https://${aws_opensearch_domain.search.endpoint}"
    OPENSEARCH_USERNAME      = "sep_app"
    CONVERTER_URL            = "http://converter.sep.internal:8000"
    KEK_PROVIDER             = "aws-kms"
    AWS_KMS_KEYS             = "kms1=${aws_kms_key.credentials.arn}"
    AWS_REGION               = var.region
    DATABASE_POOL_SIZE       = "20"
    OTEL_TRACES_SAMPLE_RATIO = "0.1"
    OUTBOUND_ALLOW_HTTP      = "false"
  }

  node_secrets = {
    DATABASE_URL             = "database-url-app"
    REDIS_PASSWORD           = "redis-auth-token" # gitleaks:allow (Secrets Manager secret name, not a value)
    FORGEJO_ADMIN_PASSWORD   = "forgejo-admin-password"
    SECRETS_ENCRYPTION_KEY   = "secrets-encryption-key"
    OPENSEARCH_PASSWORD      = "opensearch-app-password"
    CONVERTER_SERVICE_SECRET = "converter-service-secret"
    SENTRY_DSN               = "sentry-dsn"
  }

  services = {
    api = {
      image = "api", port = 3000, cpu = 1024, memory = 2048, count = var.api_desired_count, role = aws_iam_role.app.arn
      environment = merge(local.node_environment, {
        PORT                         = "3000"
        METRICS_PORT                 = "9464"
        OTEL_SERVICE_NAME            = "sep-api"
        TRUST_PROXY                  = "true"
        SWAGGER_ENABLED              = "false"
        PLATFORM_PUBLIC_URL          = "https://${var.api_domain}"
        PLATFORM_INTERNAL_URL        = "http://api.sep.internal:3000"
        GIT_HTTP_PUBLIC_URL          = "https://${var.api_domain}/git"
        CONNECTOR_GATEWAY_PUBLIC_URL = "https://${aws_lb.edge.dns_name}:8443"
      })
      secrets = merge(local.node_secrets, {
        DIAGNOSTICS_TOKEN      = "diagnostics-token"
        FORGEJO_WEBHOOK_SECRET = "forgejo-webhook-secret"
        BILLING_WEBHOOK_SECRET = "billing-webhook-secret"
        IDP_ADMIN_PASSWORD     = "idp-admin-password" # gitleaks:allow (Secrets Manager secret name, not a value)
      })
    }
    worker = {
      image       = "worker", port = 3001, cpu = 1024, memory = 2048, count = var.worker_desired_count, role = aws_iam_role.app.arn
      environment = merge(local.node_environment, { METRICS_PORT = "9465", OTEL_SERVICE_NAME = "sep-worker" })
      secrets     = local.node_secrets
    }
    connector-gateway = {
      image = "connector-gateway", port = 8443, cpu = 512, memory = 1024, count = 2, role = aws_iam_role.plain.arn
      environment = merge(local.node_environment, {
        METRICS_PORT                = "9464"
        OTEL_SERVICE_NAME           = "sep-connector-gateway"
        CONNECTOR_GATEWAY_HOSTNAMES = aws_lb.edge.dns_name
      })
      secrets = merge(local.node_secrets, { CONNECTOR_CA_CERT = "connector-ca-cert", CONNECTOR_CA_KEY = "connector-ca-key" })
    }
    converter = {
      image       = "converter", port = 8000, cpu = 1024, memory = 2048, count = 2, role = aws_iam_role.plain.arn
      environment = { CONVERTER_METRICS_PORT = "9466", CONVERTER_DOCS_ENABLED = "false" }
      secrets = {
        CONVERTER_SERVICE_SECRET = "converter-service-secret"
        CONVERTER_AI_API_KEY     = "converter-ai-api-key"
        CONVERTER_SENTRY_DSN     = "sentry-dsn"
      }
    }
  }
}

resource "aws_ecs_task_definition" "service" {
  for_each                 = local.services
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = each.value.role
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }
  container_definitions = jsonencode([{
    name                   = each.key
    image                  = "${var.image_registry}/sep/${each.value.image}:${var.image_tag}"
    essential              = true
    readonlyRootFilesystem = true
    user                   = each.key == "converter" ? "10001" : "1000"
    portMappings           = [{ containerPort = each.value.port, protocol = "tcp" }]
    environment            = [for k, v in each.value.environment : { name = k, value = v }]
    secrets                = [for k, v in each.value.secrets : { name = k, valueFrom = local.secret_arn[v] }]
    linuxParameters        = { capabilities = { drop = ["ALL"] }, initProcessEnabled = true }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.services[each.key].name
        awslogs-region        = var.region
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

resource "aws_ecs_service" "service" {
  for_each               = local.services
  name                   = each.key
  cluster                = aws_ecs_cluster.main.id
  task_definition        = aws_ecs_task_definition.service[each.key].arn
  desired_count          = each.value.count
  launch_type            = "FARGATE"
  enable_execute_command = false
  propagate_tags         = "SERVICE"

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.services.id]
    assign_public_ip = false
  }

  dynamic "load_balancer" {
    for_each = each.key == "api" ? [aws_lb_target_group.api.arn] : each.key == "connector-gateway" ? [aws_lb_target_group.gateway.arn] : []
    content {
      target_group_arn = load_balancer.value
      container_name   = each.key
      container_port   = each.value.port
    }
  }

  dynamic "service_registries" {
    for_each = contains(["api", "converter"], each.key) ? [aws_service_discovery_service.internal[each.key].arn] : []
    content {
      registry_arn = service_registries.value
    }
  }
}

# One-off migration task (run before every deployment: `aws ecs run-task`).
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.plain.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }
  container_definitions = jsonencode([{
    name      = "migrate"
    image     = "${var.image_registry}/sep/migrate:${var.image_tag}"
    essential = true
    secrets   = [{ name = "DATABASE_URL", valueFrom = local.secret_arn["database-url-migrator"] }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.services["migrate"].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "migrate"
      }
    }
  }])
}

# ---- Forgejo (internal only; repositories on EFS) -----------------------------
resource "aws_ecs_task_definition" "forgejo" {
  family                   = "${local.name}-forgejo"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = 2048
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.plain.arn
  volume {
    name = "data"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.forgejo.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.forgejo.id
        iam             = "ENABLED"
      }
    }
  }
  container_definitions = jsonencode([{
    name         = "forgejo"
    image        = "codeberg.org/forgejo/forgejo:14.0.5-rootless"
    essential    = true
    portMappings = [{ containerPort = 3000 }, { containerPort = 2222 }]
    mountPoints  = [{ sourceVolume = "data", containerPath = "/var/lib/gitea" }]
    environment = [
      { name = "FORGEJO__database__DB_TYPE", value = "postgres" },
      { name = "FORGEJO__database__HOST", value = aws_db_instance.postgres.endpoint },
      { name = "FORGEJO__database__NAME", value = "forgejo" },
      { name = "FORGEJO__database__USER", value = "forgejo" },
      { name = "FORGEJO__database__SSL_MODE", value = "require" },
      { name = "FORGEJO__security__INSTALL_LOCK", value = "true" },
      { name = "FORGEJO__service__DISABLE_REGISTRATION", value = "true" },
      { name = "FORGEJO__repository__DEFAULT_PRIVATE", value = "private" },
      { name = "FORGEJO__webhook__ALLOWED_HOST_LIST", value = "api.sep.internal" },
      { name = "FORGEJO__api__ENABLE_SWAGGER", value = "false" },
    ]
    secrets = [{ name = "FORGEJO__database__PASSWD", valueFrom = local.secret_arn["forgejo-db-password"] }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.services["forgejo"].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "forgejo"
      }
    }
  }])
}

resource "aws_ecs_service" "forgejo" {
  name            = "forgejo"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.forgejo.arn
  desired_count   = 1 # single writer on EFS; scale-out needs Forgejo HA design
  launch_type     = "FARGATE"
  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.services.id]
    assign_public_ip = false
  }
  service_registries {
    registry_arn = aws_service_discovery_service.internal["forgejo"].arn
  }
}

# ---- Load balancers -----------------------------------------------------------
# Internet-facing by design: the public API (TLS 1.2+/1.3 at the listener).
#trivy:ignore:AWS-0053
resource "aws_lb" "api" {
  name                       = "${local.name}-api"
  load_balancer_type         = "application"
  subnets                    = aws_subnet.public[*].id
  security_groups            = [aws_security_group.alb.id]
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}

resource "aws_lb_target_group" "api" {
  name        = "${local.name}-api"
  port        = 3000
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.main.id
  health_check {
    path    = "/api/v1/health/ready"
    matcher = "200"
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.acm_certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# Network LB: TCP passthrough so the gateway itself verifies agent client
# certificates (mTLS must not end at the load balancer).
# Internet-facing by design: connector agents connect from customer networks.
#trivy:ignore:AWS-0053
resource "aws_lb" "edge" {
  name                             = "${local.name}-edge"
  load_balancer_type               = "network"
  subnets                          = aws_subnet.public[*].id
  enable_cross_zone_load_balancing = true
  enable_deletion_protection       = true
}

resource "aws_lb_target_group" "gateway" {
  name        = "${local.name}-gw"
  port        = 8443
  protocol    = "TCP"
  target_type = "ip"
  vpc_id      = aws_vpc.main.id
  health_check {
    protocol = "TCP"
  }
}

resource "aws_lb_listener" "gateway" {
  load_balancer_arn = aws_lb.edge.arn
  port              = 8443
  protocol          = "TCP"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.gateway.arn
  }
}
