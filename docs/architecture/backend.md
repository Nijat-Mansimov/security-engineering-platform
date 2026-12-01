# Backend necə işləyir — diaqramlarla izah

Bu sənəd Security Engineering Platform-un (SEP) arxa planını başdan sona izah
edir: hansı komponentlər var, sorğu necə emal olunur, data harada saxlanılır,
fon işləri necə gedir və təhlükəsizlik hansı qatlarda təmin olunur. Hər qərarın
əsaslandırması [ADR-lərdədir](../adr/README.md), açıq qalan işlər isə
[gap register-dədir](../status/gap-register.md).

> Diaqramlar Mermaid formatındadır (GitHub, GitLab, VS Code və əksər
> Markdown görüntüləyiciləri birbaşa çəkir).

## Mündəricat

1. [Platforma nədir](#1-platforma-nədir)
2. [Komponentlər](#2-komponentlər)
3. [Bir API sorğusunun həyatı](#3-bir-api-sorğusunun-həyatı)
4. [Multi-tenancy və Row-Level Security](#4-multi-tenancy-və-row-level-security)
5. [Kimlik: OIDC, service account, SSO, SCIM](#5-kimlik-oidc-service-account-sso-scim)
6. [Səlahiyyətlər (RBAC)](#6-səlahiyyətlər-rbac)
7. [Git hosting (Forgejo)](#7-git-hosting-forgejo)
8. [Detection rule-ların indekslənməsi və axtarış](#8-detection-rule-ların-indekslənməsi-və-axtarış)
9. [Query converter](#9-query-converter)
10. [İnteqrasiyalar və deployment axını](#10-inteqrasiyalar-və-deployment-axını)
11. [Connector agent (müştəri şəbəkəsində)](#11-connector-agent-müştəri-şəbəkəsində)
12. [Çıxan webhook-lar](#12-çıxan-webhook-lar)
13. [Kommersiya qatı: planlar, limitlər, billing](#13-kommersiya-qatı-planlar-limitlər-billing)
14. [Fon işləri (BullMQ)](#14-fon-işləri-bullmq)
15. [Data modeli](#15-data-modeli)
16. [Müşahidə (observability)](#16-müşahidə-observability)
17. [Təhlükəsizlik qatları](#17-təhlükəsizlik-qatları)
18. [Production topologiyası, backup və DR](#18-production-topologiyası-backup-və-dr)
19. [API konvensiyaları (frontend üçün)](#19-api-konvensiyaları-frontend-üçün)

---

## 1. Platforma nədir

SEP — **detection engineering** üçün GitHub tipli, multi-tenant SaaS
platformasıdır. SOC və detection komandaları:

- detection rule-larını **Git repository-lərində** kod kimi saxlayır
  (`sep.detection/v1` YAML və ya Sigma formatında), pull request və code review ilə işləyir;
- rule-lar hər push-dan sonra avtomatik **indekslənir, validasiya olunur**,
  MITRE ATT&CK ilə əlaqələndirilir və axtarışa düşür;
- query-ləri SIEM dilləri arasında **çevirir** (XQL ↔ SPL ↔ KQL);
- rule-ları müştərinin SIEM/XDR sisteminə (Splunk, Cortex XSIAM) **təsdiq
  axını ilə deploy edir** — birbaşa və ya müştəri şəbəkəsindəki connector agent vasitəsilə;
- plan, kvota, SSO, SCIM, service account kimi enterprise imkanlardan istifadə edir.

```mermaid
flowchart LR
  U[İstifadəçi / brauzer<br/>frontend] -->|HTTPS + OIDC token| SEP
  CI[CI/CD, skriptlər] -->|API key sep_key_…| SEP
  GIT[git CLI] -->|HTTPS /git/* və ya SSH| SEP
  IDP[(Identity Provider<br/>Keycloak / Entra / Okta)] -. OIDC, SAML, SCIM .- SEP
  SEP[Security Engineering Platform] -->|REST, HTTPS| SIEM[(Müştərinin SIEM/XDR<br/>Splunk, Cortex XSIAM)]
  AG[Connector Agent<br/>müştəri şəbəkəsi] -->|çıxan mTLS| SEP
  AG --> LSIEM[(Daxili SIEM)]
  SEP -->|imzalı webhook| HOOK[Müştərinin webhook endpoint-i]
```

## 2. Komponentlər

Biznes məntiqi bir **modular monolith**-dədir (Core API). Runtime-ı, miqyas
profili və ya etibar sərhədi fərqli olan hissələr ayrıca servis kimi işləyir (ADR-0002).

```mermaid
flowchart TB
  subgraph Edge
    ALB[HTTPS Load Balancer]
    NLB[TCP Load Balancer<br/>mTLS passthrough]
  end

  subgraph App["Tətbiq servisləri (stateless)"]
    API["Core API<br/>NestJS 11 + Fastify<br/>/api/v1, /git/*"]
    WRK["Worker<br/>NestJS + BullMQ"]
    CNV["Query Converter<br/>Python FastAPI"]
    GW["Connector Gateway<br/>mTLS :8443"]
  end

  subgraph Data["Data qatı"]
    PG[("PostgreSQL 17<br/>FORCE RLS")]
    RD[("Redis<br/>queue, rate limit, sayğaclar")]
    OS[("OpenSearch<br/>rule axtarışı")]
    FJ["Forgejo<br/>Git hosting (daxili)"]
    S3[("S3 / MinIO<br/>şifrəli backup")]
  end

  ALB --> API
  NLB --> GW
  API --> PG & RD & OS
  API -->|admin / istifadəçi token| FJ
  API -->|HMAC| CNV
  RD -->|job| WRK
  WRK --> PG & OS & FJ
  WRK -->|HMAC| CNV
  WRK -->|SafeHttpClient| SIEM[(SIEM API-ləri)]
  GW --> PG & RD
  FJ -->|imzalı webhook| API
```

| Komponent                                                | Texnologiya                            | Vəzifə                                                                                      |
| -------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Core API** (`apps/api`)                                | NestJS 11, Fastify, Prisma 6           | Bütün sinxron REST API-lər, autentifikasiya, avtorizasiya, Git HTTPS gateway, audit         |
| **Worker** (`apps/worker`)                               | NestJS, BullMQ                         | Asinxron işlər: konversiya, indeksləmə, deployment, webhook, Git sinxronizasiyası, metering |
| **Converter** (`apps/converter`, `converter/`)           | Python 3.13, FastAPI                   | Query parse → IR → hədəf dil; deterministik + AI fallback                                   |
| **Connector Gateway** (`apps/api/.../connector-gateway`) | Eyni NestJS build, ayrıca proses       | Agent-lərlə mTLS əlaqə, job paylanması                                                      |
| **Connector Agent** (`apps/connector-agent`)             | Go                                     | Müştəri şəbəkəsində yalnız icazəli job-ları icra edir                                       |
| **PostgreSQL**                                           | 17, forced RLS                         | Sistemin əsas datası (rule məzmunu üçün həqiqət mənbəyi Git-dir)                            |
| **Redis**                                                | 7.4, AOF, `noeviction`                 | BullMQ queue-lar, rate limit, canlı istifadə sayğacları                                     |
| **OpenSearch**                                           | 2.19                                   | Rule axtarışı (törəmə data — PostgreSQL-dən yenidən qurula bilir)                           |
| **Forgejo**                                              | 14 (dəyişdirilməmiş, ayrıca konteyner) | Git saxlanması, PR, review; istifadəçilər birbaşa görmür                                    |

## 3. Bir API sorğusunun həyatı

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant F as Fastify (API)
  participant RL as RateLimitGuard
  participant AN as AuthenticationGuard
  participant TP as TenantPolicyGuard
  participant AZ as AuthorizationGuard
  participant V as ValidationPipe
  participant S as Service
  participant DB as PostgreSQL (RLS)

  C->>F: HTTP /api/v1/... (Bearer token)
  F->>F: x-request-id yarat/qəbul et, trace span aç
  F->>RL: IP üzrə limit (Redis)
  RL-->>C: 429 (limit aşılıbsa)
  F->>AN: OIDC JWT və ya sep_key_ API key yoxla
  AN->>AN: issuer, audience, alg, exp, JWKS; JIT user provisioning
  AN-->>C: 401 (etibarsızdırsa)
  F->>TP: tenant siyasəti: SSO məcburi? MFA? aylıq API kvotası?
  TP-->>C: 403 / 429
  F->>AZ: route qaydası → üzvlük + effektiv icazələr
  AZ-->>C: 404 (resurs görünmür) / 403 (görünür, icazə yoxdur)
  F->>V: DTO validasiyası (naməlum sahələr rədd)
  V-->>C: 400 VALIDATION_FAILED
  F->>S: controller → service
  S->>DB: BEGIN; SET app.tenant_id, app.user_id; ...; audit yaz; COMMIT
  S-->>C: 2xx JSON
```

Vacib xüsusiyyətlər:

- **404 və 403 fərqi:** başqa workspace-in resursu həmişə `404` qaytarır
  (mövcudluğu belə sızdırılmır). Resurs görünürsə, amma əməliyyata icazə yoxdursa `403` qaytarılır.
- **Audit** eyni tranzaksiyada yazılır: əməliyyat uğursuz olsa, audit də geri qaytarılır.
- Bütün xətalar eyni formatdadır: `{"error":{"code","message","requestId","details?"}}`.

## 4. Multi-tenancy və Row-Level Security

**Tenant = workspace.** Hər istifadəçinin avtomatik yaradılan şəxsi workspace-i
(INDIVIDUAL) olur, komanda workspace-ləri də (TEAM/ENTERPRISE) yaradıla bilər.
Workspace-in içində **organization** var: repository, teams, inteqrasiyalar və
deployment-lər ona bağlıdır.

```mermaid
flowchart TB
  T["Tenant (workspace)<br/>slug, kind, status, plan"] --> O["Organization<br/>(URL namespace: /owner/repo)"]
  T --> M["Members (tenant_memberships)"]
  T --> SA["Service accounts + API keys"]
  T --> SUB["Subscription, usage, policies"]
  O --> R["Repositories"]
  O --> TM["Teams"]
  O --> I["Integrations, connectors,<br/>deployments, webhooks"]
  R --> RU["Rules (indeks), versions"]
```

İzolyasiya iki qatda qurulub:

1. **Tətbiq qatı:** hər route-un access qaydası var, tenant üzvlüyü yoxlanılır.
2. **Verilənlər bazası qatı:** bütün tenant cədvəllərində `FORCE ROW LEVEL
SECURITY` aktivdir. Tətbiq `sep_app` rolu ilə qoşulur (superuser deyil, RLS-dən
   keçə bilmir). Hər tranzaksiya `app.tenant_id` təyin edir və siyasətlər yalnız
   həmin tenant-ın sətirlərini göstərir. Tətbiq kodunda yoxlama unudulsa belə,
   DB başqa tenant-ın datasını qaytarmır.

```mermaid
sequenceDiagram
  participant S as Service
  participant P as Prisma (sep_app)
  participant DB as PostgreSQL
  S->>P: db.tenant(tenantId, userId, tx => ...)
  P->>DB: BEGIN
  P->>DB: SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)
  P->>DB: SELECT * FROM rules WHERE ...
  DB-->>P: yalnız tenant_id = app.tenant_id olan sətirlər (RLS policy)
  P->>DB: COMMIT
```

Testlər: `tests/isolation` (SQL səviyyəsində, `sep_app` kimi) və
`tests/security/api-sweep.test.mjs`. Sonuncu OpenAPI-dəki 161 tenant
əməliyyatının hamısını yad istifadəçi token-i və yad API key ilə yoxlayır.

## 5. Kimlik: OIDC, service account, SSO, SCIM

Platformada şifrə saxlanmır. Login tamamilə Identity Provider-ə həvalə olunub
(ADR-0010). API **OIDC resource server** kimi yalnız access token-i yoxlayır.

```mermaid
sequenceDiagram
  autonumber
  participant B as Brauzer (frontend)
  participant IDP as Identity Provider
  participant API as SEP API
  B->>IDP: Authorization Code + PKCE ilə login
  IDP-->>B: access_token (JWT), refresh_token
  B->>API: GET /api/v1/users/me (Authorization: Bearer)
  API->>IDP: JWKS (cache-lənir)
  API->>API: imza, iss, aud, exp yoxlanışı
  API->>API: ilk dəfədirsə JIT: user + şəxsi workspace yaradılır
  API-->>B: profil, workspaces
```

| Mexanizm                | Necə işləyir                                                                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **İnsan istifadəçilər** | OIDC token; `sub` platforma user-inə bağlanır; deaktiv user-lər rədd olunur                                                                                                                         |
| **Service account**     | Workspace daxilində `kind=SERVICE_ACCOUNT` user; `sep_key_…` API key-lər (256-bit, DB-də SHA-256, bir dəfə göstərilir, expiry, grace ilə rotation, dərhal revoke). Yalnız öz workspace-ində işləyir |
| **Git token-ləri**      | `sep_git_…`, scope-lu (`git:read`, `git:write`), git CLI üçün                                                                                                                                       |
| **SSH key-lər**         | İstifadəçi əlavə edir, Forgejo-ya sinxronlaşdırılır                                                                                                                                                 |
| **SAML SSO**            | Tenant üçün IdP brokering (Keycloak), `idp` claim ilə məcburi SSO; owner üçün break-glass                                                                                                           |
| **SCIM 2.0**            | `/scim/v2/Users`, `/Groups` — tenant-a xas hash-lənmiş token ilə; deaktivasiya üzvlüyü dayandırır, sessiyaları ləğv edir                                                                            |
| **MFA siyasəti**        | Tenant tələb edə bilər; token-dəki `amr`/`acr` hər sorğuda yoxlanılır                                                                                                                               |
| **Sessiyalar**          | `/users/me/sessions` — siyahı və "hamısından çıx" (revocation cut-off hər sorğuda yoxlanılır)                                                                                                       |

## 6. Səlahiyyətlər (RBAC)

Rol → icazələr toplusu. Rol bir **scope**-a təyin olunur (tenant,
organization, team, repository). Principal user, team və ya service account ola bilər.

```mermaid
erDiagram
  ROLE ||--o{ ROLE_PERMISSION : contains
  ROLE ||--o{ ROLE_ASSIGNMENT : "assigned via"
  ROLE_ASSIGNMENT }o--|| PRINCIPAL : "user / team / service account"
  ROLE_ASSIGNMENT }o--|| SCOPE : "TENANT / ORGANIZATION / TEAM / REPOSITORY"
  ROLE { string key "tenant.owner, tenant.admin, tenant.member, organization.admin, ..." }
  ROLE_PERMISSION { string permission "repository.write, deployment.approve, ..." }
```

Əsas icazə qrupları (`packages/shared-types/src/rbac.ts`):

| Sahə                | İcazələr                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace           | `tenant.read`, `tenant.settings.manage`, `tenant.members.read/manage`, `tenant.audit.read`, `tenant.billing.manage`, `tenant.security.manage`, `tenant.sso.manage`, `tenant.scim.manage`, `role.assign`, `service_account.manage`, `subscription.read` |
| Organization / team | `organization.read/manage`, `team.read/create/manage`, `team.members.manage`                                                                                                                                                                           |
| Repository          | `repository.read/write/admin/create/delete`, `pull_request.create/approve`                                                                                                                                                                             |
| Detection           | `rule.create`, `rule.publish`, `rule.deploy`                                                                                                                                                                                                           |
| Konversiya          | `conversion.create/read`, `field_mapping.manage`                                                                                                                                                                                                       |
| İnteqrasiya         | `integration.read/manage`, `connector.read/manage`, `webhook.read/manage`                                                                                                                                                                              |
| Deployment          | `deployment.read`, `deployment.approve`, `deployment_policy.manage`                                                                                                                                                                                    |

`GET /api/v1/roles` rolların kataloqunu icazələri ilə birlikdə qaytarır.
Frontend düymələri bu siyahıya görə gizlədə bilər, amma son qərarı həmişə API verir.

## 7. Git hosting (Forgejo)

Forgejo platformanın **daxili** komponentidir: istifadəçilər onun UI-sini və
admin hesablarını heç vaxt görmür. Bütün Git əməliyyatları platformanın RBAC-ından keçir.

```mermaid
sequenceDiagram
  autonumber
  participant G as git CLI
  participant API as API /git/* gateway
  participant FJ as Forgejo
  participant W as Worker
  participant OS as OpenSearch

  G->>API: git clone https://host/git/acme/rules.git (sep_git_ token)
  API->>API: token → user; repository.read icazəsi? kvota?
  API->>FJ: proxy (istifadəçinin Forgejo hesabı ilə)
  FJ-->>G: pack data
  G->>API: git push
  API->>FJ: proxy (repository.write lazımdır; branch protection Forgejo-da)
  FJ->>API: imzalı push webhook (HMAC, tenant-a xas secret)
  API->>W: git.push-received job
  W->>W: default branch-dır? → detection.index-repository
  W->>FJ: dəyişmiş faylları oxu
  W->>OS: rule sənədlərini yenilə
```

API-nin üzərindən verilən Git funksiyaları: repository CRUD, archive,
fork, transfer, rename, branch-lər, commit-lər, branch protection, pull request
(açmaq, diff faylları, review, approve, merge), issue və şərhlər,
label-lər, milestone-lar, tag və release-lər, wiki, star və watch, bildirişlər.

> **Diqqət:** API-də repository-nin fayl ağacını və ya xam faylı oxuyan
> endpoint yoxdur. Kod Git (clone/push) ilə idarə olunur. UI-da rule-lar
> indeks API-si ilə, dəyişikliklər isə PR diff-i (`/pulls/{n}/files`) ilə göstərilir.

RBAC dəyişəndə (üzv silindi, rol dəyişdi) `git.sync-access` job-u Forgejo
collaborator-larını yeniləyir. HTTPS girişi hər sorğuda yenidən yoxlanılır.

## 8. Detection rule-ların indekslənməsi və axtarış

**Həqiqət mənbəyi Git-dir.** PostgreSQL rule-ların indeksini, OpenSearch isə
axtarış nüsxəsini saxlayır.

```mermaid
flowchart LR
  P[Push to default branch] --> J[detection.index-repository job]
  J --> L{repository başına<br/>advisory lock}
  L --> T[Forgejo-dan fayl ağacı<br/>≤ 5000 fayl, ≤ 256 KiB]
  T --> D{Dəyişib? blob SHA}
  D -- yox --> K[yalnız commit SHA yenilə]
  D -- bəli --> PR[Parse: sep.detection/v1 və ya Sigma]
  PR --> VA[Validasiya: sxem, MITRE ATT&CK,<br/>query sintaksisi (converter)]
  VA --> DB[(rules, rule_versions,<br/>rule_metadata)]
  DB --> OS[(OpenSearch sep-rules-v1)]
  DB --> IR[index-status, validation report]
```

- **Rule formatları:** `sep.detection/v1` (öz YAML sxemimiz: id, name, severity,
  status, query.language/dialect/text, mitre.techniques, platforms, telemetry, data_sources,
  false_positives, references) və **Sigma**.
- **Statuslar:** rule `EXPERIMENTAL | TEST | STABLE | DEPRECATED`; validasiya `VALID | WARNING | INVALID`;
  indeks `NEVER | INDEXING | INDEXED | PARTIAL | FAILED`.
- **Versiyalar:** hər məzmun dəyişikliyi `rule_versions`-a commit SHA ilə yazılır.
- **Axtarış:** `GET /tenants/{t}/rules/search` (workspace daxilində), `GET /rules/search`
  (public repository-lər arasında). Mətn, severity, status, tactic/technique, platform filtrləri var.
- **ATT&CK coverage:** `GET /tenants/{t}/rules/coverage` tactic × technique matrisini qaytarır.
  `/mitre/tactics` və `/mitre/techniques` kataloqu verir.
- **Əl ilə:** `POST .../rules/validate` (məzmunu saxlamadan validasiya), `POST .../rules/reindex`.

## 9. Query converter

```mermaid
sequenceDiagram
  autonumber
  participant UI as Client
  participant API as API
  participant Q as Redis (conversion queue)
  participant W as Worker
  participant C as Converter (Python)
  participant AI as AI provider (istəyə bağlı)

  UI->>API: POST /conversions {sourceDialect, targetDialect, query, mode}
  API->>API: aylıq konversiya kvotası (entitlement)
  API->>Q: conversion.run job
  API-->>UI: 202 {id, status: QUEUED}
  W->>C: HMAC imzalı sorğu
  C->>C: parse → AST → IR → field mapping → hədəf dil
  alt deterministik çevrilmə mümkün deyil və mode ASSISTED/BEST_EFFORT
    C->>AI: untrusted input kimi; nəticə yenidən parse/validasiya olunur
  end
  C-->>W: query, warnings, unsupported, confidence (yalnız ölçülə bilən metriklərdən)
  W->>API: DB-yə yaz (SUCCEEDED / SUCCEEDED_WITH_WARNINGS / FAILED)
  W-->>UI: conversion.completed webhook (abunə varsa)
  UI->>API: GET /conversions/{id} (polling)
```

- **Dillər:** Cortex XSIAM/XDR **XQL**, Splunk **SPL**, Microsoft Sentinel **KQL**.
  Siyahı `GET /conversions/dialects` ilə alınır.
- **Rejimlər:** `STRICT` (yalnız deterministik; dəstəklənməyən konstruksiya varsa
  failure qaytarır), `ASSISTED`, `BEST_EFFORT`.
- **Prinsip:** "Səhv çevirməkdənsə failure qaytarmaq daha doğrudur". Dəstəklənməyən
  hissələr `unsupported` siyahısında göstərilir. AI-ın yaratdığı query heç vaxt
  avtomatik icra olunmur.
- **Field mapping set-ləri:** organization səviyyəsində sahə adlarının uyğunlaşdırılması (CRUD).
- **Sintaksis yoxlaması:** `POST /conversions/validate-query`.

## 10. İnteqrasiyalar və deployment axını

**İnteqrasiya** müştərinin SIEM sistemidir (`splunk` və ya `cortex-xsiam`). Mühiti
`PRODUCTION | STAGING | DEVELOPMENT`, icra rejimi isə `DIRECT` (platforma birbaşa
çağırır) və ya `CONNECTOR` (müştəri şəbəkəsindəki agent çağırır) olur.

- Credential **yalnız yazıla bilir**: API onu heç vaxt geri qaytarmır. Envelope
  encryption ilə saxlanılır (hər secret-in öz DEK-i var, KEK lokal keyring və ya AWS KMS-dədir) və
  yalnız worker-də, bir çağırış üçün açılır.
- Çıxan bütün çağırışlar `SafeHttpClient`-dən keçir: DNS pinning tətbiq olunur, private/metadata IP-lər qadağandır, SSRF yoxlanılır.
- `health-check` endpoint-i bağlantını yoxlayır, `events` endpoint-i inteqrasiyanın tarixçəsini qaytarır.

Deployment, rule-un konkret commit snapshot-unu bir inteqrasiyaya göndərir.
Organization-ın **deployment policy**-si neçə təsdiq lazım olduğunu müəyyən
edir (production və non-production üçün ayrıca). Policy olmadan deployment
yaratmaq mümkün deyil.

```mermaid
stateDiagram-v2
  [*] --> PENDING_APPROVAL: POST /deployments (təsdiq lazımdırsa)
  [*] --> QUEUED: təsdiq tələb olunmursa
  PENDING_APPROVAL --> QUEUED: kifayət qədər approve
  PENDING_APPROVAL --> REJECTED: reject
  PENDING_APPROVAL --> CANCELLED: cancel
  QUEUED --> RUNNING: worker / connector götürür
  QUEUED --> CANCELLED: cancel
  RUNNING --> SUCCEEDED
  RUNNING --> FAILED
  SUCCEEDED --> [*]
  FAILED --> [*]
  REJECTED --> [*]
  CANCELLED --> [*]
```

- **Action:** `DEPLOY`, `UNDEPLOY`, `ROLLBACK` (`POST .../rollback` əvvəlki uğurlu versiyaya qaytarır).
- Status keçidlərini **DB trigger-ləri** məcbur edir (məsələn, təsdiqsiz `RUNNING` mümkün deyil).
  Müəllif öz deployment-ini təsdiq edə bilməz.
- Hər addım `GET .../deployments/{id}/logs`-da görünür.
- Rule-un `deploymentStatus` sahəsi son nəticəni əks etdirir.

## 11. Connector agent (müştəri şəbəkəsində)

Müştəri SIEM credential-larını platformaya vermək istəmirsə, öz şəbəkəsində Go
agent-i işlədir. Agent yalnız **çıxan** bağlantı açır.

```mermaid
sequenceDiagram
  autonumber
  participant A as Admin (UI)
  participant API as API
  participant AG as Agent (Go)
  participant GW as Connector Gateway (mTLS)
  participant S as Lokal SIEM

  A->>API: POST /connectors (CONNECTOR rejimli inteqrasiya üçün)
  A->>API: POST /connectors/{id}/enrollment-tokens
  API-->>A: birdəfəlik enrollment token (qısa ömürlü)
  A->>AG: token + gateway URL + CA ilə quraşdır
  AG->>GW: enroll (CSR) → platforma CA-sı ilə imzalanmış client sertifikatı
  loop polling
    AG->>GW: mTLS: job varmı? (heartbeat)
    GW-->>AG: icazəli job (deploy/undeploy/health)
    AG->>S: lokal credential ilə SIEM API çağırışı
    AG->>GW: nəticə
  end
  GW->>API: deployment nəticəsi, connector.online/offline webhook
```

- Agent **heç vaxt arbitrary shell command icra etmir**: yalnız allow-list-dəki job tipləri işlənir.
- Health statusları: `PENDING | ONLINE | DEGRADED | OFFLINE`. Ayrıca bir instance-ı
  revoke etmək olar (`.../instances/{id}/revoke`). Job tarixçəsi: `.../jobs`.
- Yeniləmə manifest-ləri Ed25519 ilə imzalanır, agent imzanı yoxlayır.

## 12. Çıxan webhook-lar

Organization webhook abunəsi yarada bilər: URL və event siyahısı göstərilir.

| Event                                                                                                             | Nə zaman               |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `deployment.requested`, `deployment.approved`, `deployment.rejected`, `deployment.succeeded`, `deployment.failed` | Deployment həyat dövrü |
| `connector.online`, `connector.offline`                                                                           | Agent bağlantısı       |
| `conversion.completed`                                                                                            | Konversiya bitdi       |
| `webhook.ping`                                                                                                    | `POST .../ping`        |

- Hər çatdırılma HMAC-SHA256 ilə imzalanır (timestamp + body). Secret (`whsec_…`)
  yaradılanda bir dəfə göstərilir, `rotate-secret` ilə yenilənir.
- Uğursuz çatdırılmalar backoff ilə təkrarlanır. `deliveries` endpoint-i tarixçəni (status, cavab kodu, müddət) göstərir.
- Hədəf URL-lər SSRF yoxlamasından keçir.

## 13. Kommersiya qatı: planlar, limitlər, billing

```mermaid
flowchart LR
  PL["Plan (data kimi)<br/>community / team / enterprise"] --> EN["Plan entitlements<br/>feature → value"]
  OV["Tenant override-ları<br/>(platform operator)"] --> RES
  EN --> RES["resolveEntitlements(tenant)"]
  SUB["Subscription<br/>TRIALING / ACTIVE / PAST_DUE / CANCELED / EXPIRED"] --> RES
  RES --> G1["Limitlər: seats.max, repositories.private.max,<br/>integrations.max, connectors.max, storage.bytes"]
  RES --> G2["Aylıq kvotalar: conversions.monthly,<br/>api.requests.monthly"]
  RES --> G3["Feature flag-lar: sso.enterprise, identity.scim,<br/>security.mfa_enforcement, git.dedicated_instance,<br/>deployments.advanced, api.service_accounts"]
  RES --> G4["audit.retention_days"]
  G2 --> M["Metering: Redis sayğacları<br/>→ hər 5 dəq. DB-yə"]
```

| Plan                 | Qiymət               | Nümunə limitlər                                                               |
| -------------------- | -------------------- | ----------------------------------------------------------------------------- |
| Community (fallback) | pulsuz               | 5 seat, 10 private repo, 200 konversiya/ay, 2 inteqrasiya, 1 connector, 1 GiB |
| Team                 | $49/ay, 14 gün trial | 50 seat, 200 private repo, 10 000 konversiya/ay, 20 inteqrasiya, 50 GiB       |
| Enterprise           | müqavilə             | SSO, SCIM, MFA məcburiyyəti, dedicated Git instance, service account-lar      |

- Limit aşıldıqda API `402`/`403`/`429` və aydın xəta kodu qaytarır (məsələn `ENTITLEMENT_LIMIT_REACHED`).
- `GET /tenants/{t}/usage` cari istifadəni limitlərlə birlikdə verir. `subscription`,
  `plan-change`, `cancel` və `resume` endpoint-ləri abunəni idarə edir.
- Billing provider-dən (signed webhook, `sep.billing/v1`) gələn hadisələr abunəni yeniləyir.
- **Platform operator-lar** (ayrıca giriş növü) planları, override-ları və dedicated Git instance-ları idarə edir (`/platform/*`).

## 14. Fon işləri (BullMQ)

Hər job standart **envelope**-dadır: `version`, `correlationId`, `tenantId`, `requestedAt`,
`payload` və istəyə bağlı `traceparent`. Consumer onu Zod ilə yoxlayır.

| Queue        | Job-lar                                                                         | Qeyd                       |
| ------------ | ------------------------------------------------------------------------------- | -------------------------- |
| `system`     | diagnostics ping                                                                | sağlamlıq yoxlaması        |
| `git`        | `push-received`, `sync-access`, `rename-organization`, repository əməliyyatları | Forgejo ilə sinxronizasiya |
| `detection`  | `index-repository`, `sync-repository-search`, `delete-repository-search`        | repository başına lock     |
| `conversion` | `conversion.run`                                                                | converter-ə HMAC çağırış   |
| `deployment` | deployment icrası (DIRECT)                                                      | 5 cəhd, idempotent         |
| `connector`  | agent job-larının hazırlanması                                                  | gateway ilə                |
| `webhook`    | `webhook.dispatch`                                                              | imzalı çatdırılma, backoff |
| metering     | istifadə flush-u, storage ölçümü                                                | dövri                      |

```mermaid
flowchart LR
  API -->|createJobEnvelope + traceparent| R[(Redis)]
  R --> W[InstrumentedWorkerHost]
  W -->|span: job name| H[Handler]
  H -->|uğur| M1[sep_jobs_total completed]
  H -->|xəta → retry| R
  H -->|son uğursuzluq| M2[sep_jobs_total failed + Sentry]
```

## 15. Data modeli

Sadələşdirilmiş ER diaqramı (tam sxem: `database/prisma/schema.prisma`, hər dəyişiklik migration ilə edilir):

```mermaid
erDiagram
  USERS ||--o{ TENANT_MEMBERSHIPS : "üzvdür"
  TENANTS ||--o{ TENANT_MEMBERSHIPS : ""
  TENANTS ||--o{ ORGANIZATIONS : ""
  ORGANIZATIONS ||--o{ TEAMS : ""
  ORGANIZATIONS ||--o{ REPOSITORIES : ""
  REPOSITORIES ||--o{ RULES : "indeks"
  RULES ||--o{ RULE_VERSIONS : ""
  RULES ||--o| RULE_METADATA : ""
  ORGANIZATIONS ||--o{ CONVERSIONS : ""
  ORGANIZATIONS ||--o{ FIELD_MAPPING_SETS : ""
  ORGANIZATIONS ||--o{ INTEGRATIONS : ""
  INTEGRATIONS ||--o| INTEGRATION_CREDENTIALS : "envelope"
  ORGANIZATIONS ||--o{ CONNECTORS : ""
  CONNECTORS ||--o{ CONNECTOR_INSTANCES : ""
  ORGANIZATIONS ||--o{ DEPLOYMENTS : ""
  DEPLOYMENTS ||--o{ DEPLOYMENT_APPROVALS : ""
  ORGANIZATIONS ||--o{ WEBHOOK_SUBSCRIPTIONS : ""
  WEBHOOK_SUBSCRIPTIONS ||--o{ WEBHOOK_DELIVERIES : ""
  TENANTS ||--o| SUBSCRIPTIONS : ""
  PLANS ||--o{ SUBSCRIPTIONS : ""
  TENANTS ||--o{ AUDIT_LOGS : ""
  TENANTS ||--o{ ROLE_ASSIGNMENTS : ""
```

## 16. Müşahidə (observability)

```mermaid
flowchart LR
  API & WRK & GW -->|OTLP traces, 10% sampling| COL[OTel Collector<br/>auth header, query string,<br/>db.statement silinir]
  CNV -->|OTLP| COL
  COL --> TEMPO[(Tempo)]
  API & WRK & GW & CNV -->|/metrics daxili port| PROM[(Prometheus)]
  PROM --> GRAF[Grafana dashboard<br/>+ 6 alert]
  TEMPO --> GRAF
  API & WRK & CNV -->|yalnız 5xx / son job xətası,<br/>təmizlənmiş| SEN[Sentry]
```

- Trace API sorğusundan worker job-una qədər davam edir (envelope-da `traceparent` ötürülür).
- Metriklər: `sep_http_request_duration_seconds{method,route,status_class}`, `sep_jobs_total`,
  `sep_job_duration_seconds`, `sep_queue_jobs{queue,state}`, `sep_business_events_total`.
- SLO-lar və alert-lər üzrə addımlar: [operations runbook](../runbooks/operations.md).

## 17. Təhlükəsizlik qatları

```mermaid
flowchart TB
  A[Şəbəkə: TLS 1.2+/1.3, mTLS agent-lər, data subnet-lərinin internetə çıxışı yoxdur] --> B
  B[Kimlik: OIDC JWT, hash-lənmiş API key və Git token-lər, SSO/MFA/SCIM] --> C
  C[Avtorizasiya: route qaydaları, scoped RBAC, 404 ilə gizlətmə] --> D
  D[Data: FORCE RLS, sep_app rolu, audit eyni tranzaksiyada] --> E
  E[Secret-lər: envelope encryption + KMS, write-only credential-lar, log-larda redaction] --> F
  F[Çıxan trafik: SafeHttpClient SSRF qoruması, imzalı webhook-lar] --> G
  G[Supply chain: Trivy scan, SBOM, gitleaks, npm/pip audit, govulncheck, ZAP DAST]
```

Əsas qaydalar:

- Secret-lər repository-yə commit olunmur və log-lara yazılmır.
- Forgejo admin credential-ları istifadəçilərə heç vaxt göstərilmir.
- Repository məzmunu və AI-a ötürülən query-lər untrusted input sayılır.
- Production deployment insan təsdiqi və tenant policy-si olmadan icra olunmur.

## 18. Production topologiyası, backup və DR

```mermaid
flowchart TB
  subgraph AWS["AWS (Terraform reference — validate olunub, apply olunmayıb)"]
    subgraph Public
      ALB[ALB HTTPS] ; NLB[NLB TCP 8443]
    end
    subgraph Private["Private subnet-lər (ECS Fargate)"]
      API2[api ×3] ; W2[worker ×2] ; C2[converter ×2] ; G2[gateway ×2] ; F2[forgejo ×1]
    end
    subgraph DataSN["Data subnet-lər (internetsiz)"]
      RDS[(RDS PostgreSQL<br/>Multi-AZ, TLS)] ; EC[(ElastiCache Redis<br/>TLS + AUTH)] ; OSD[(OpenSearch<br/>HTTPS)] ; EFS[(EFS: Git data)]
    end
    S3B[(S3 backup<br/>SSE-KMS + Object Lock)] ; KMS[KMS açarları] ; SM[Secrets Manager]
  end
  ALB --> API2 ; NLB --> G2
  API2 & W2 & G2 --> RDS & EC ; API2 & W2 --> OSD ; F2 --> EFS
  API2 & W2 -->|kms:Encrypt/Decrypt| KMS
```

Backup və bərpa (ADR-0021):

```mermaid
flowchart LR
  B1[pg_dump: sep + forgejo] --> E[AES-256-GCM<br/>chunk-lı şifrələmə]
  B2[tar: Forgejo Git data] --> E
  E --> M[manifest: SHA-256 + HMAC imza]
  M --> S[(S3 / MinIO)]
  S --> R[restore.sh: imza və checksum yoxla<br/>→ DB-lər → Git data → stack]
  R --> X[search-i PostgreSQL-dən yenidən qur]
```

DR drill (`make dr-drill`) lokal volume-ları silir, yalnız object storage-dən bərpa
edir və datanı müqayisə edir. Ölçülmüş nəticələr: backup 2–3 s, restore 33 s, search 3 s.
Bütün data eyni çıxdı.

## 19. API konvensiyaları (frontend üçün)

| Mövzu                          | Qayda                                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base path                      | `/api/v1` (URI versioning)                                                                                                                                                      |
| Autentifikasiya                | `Authorization: Bearer <OIDC access token>` və ya `<sep_key_…>`                                                                                                                 |
| Sənəd                          | OpenAPI: `GET /api/docs/openapi.json` (yalnız dev/staging-də açıqdır)                                                                                                           |
| Siyahılar                      | Cursor pagination: `?limit=&cursor=` → `{ items: [...], nextCursor }`                                                                                                           |
| Xətalar                        | `{ "error": { "code": "VALIDATION_FAILED", "message", "requestId", "details" } }`                                                                                               |
| Status kodları                 | 400 validasiya, 401 autentifikasiya, 403 icazə yoxdur, 404 tapılmadı / görünmür, 409 konflikt (unikallıq, köhnə `version`), 422 domen qaydası, 429 limit, 503 asılılıq əlçatmaz |
| Optimistic locking             | Dəyişən resurslarda `version` sahəsi var (məsələn deployment policy); köhnə versiya → 409                                                                                       |
| Asinxron əməliyyatlar          | Konversiya, indeksləmə və deployment `202`/status sahəsi qaytarır; frontend polling edir                                                                                        |
| Bir dəfə göstərilən secret-lər | API key, Git token, webhook secret, enrollment token, SCIM token: yalnız yaradılma cavabında qayıdır                                                                            |
| Request ID                     | Hər cavabda `x-request-id` var; xəta ekranında göstərmək dəstəyə kömək edir                                                                                                     |
