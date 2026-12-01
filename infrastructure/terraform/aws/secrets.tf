# Runtime secrets live in Secrets Manager and reach containers through the ECS
# `secrets` mechanism (never plain environment, never images).
#
# Generated values: Terraform state then contains them — keep state in an
# encrypted, access-restricted backend. Externally issued values (AI provider
# key, IdP admin credential, connector CA, Sentry DSN) are created EMPTY here
# and populated out of band: `aws secretsmanager put-secret-value`.
locals {
  generated_secrets = {
    sep-app-password         = 40
    sep-migrator-password    = 40
    forgejo-db-password      = 40
    forgejo-admin-password   = 40
    forgejo-webhook-secret   = 48
    secrets-encryption-key   = 64
    converter-service-secret = 48
    diagnostics-token        = 48
    billing-webhook-secret   = 48
    opensearch-app-password  = 32
    backup-encryption-key    = 64
  }
  external_secrets = toset([
    "converter-ai-api-key",
    "idp-admin-password",
    "connector-ca-cert",
    "connector-ca-key",
    "sentry-dsn",
  ])
}

resource "random_password" "generated" {
  for_each         = local.generated_secrets
  length           = each.value
  special          = each.key == "opensearch-app-password"
  override_special = "!#%*-_"
  min_special      = each.key == "opensearch-app-password" ? 2 : 0
}

resource "aws_secretsmanager_secret" "generated" {
  for_each                = local.generated_secrets
  name                    = "sep/${var.environment}/${each.key}"
  kms_key_id              = aws_kms_key.data.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_version" "generated" {
  for_each  = local.generated_secrets
  secret_id = aws_secretsmanager_secret.generated[each.key].id
  # Keys that are hex keyrings get their required shape.
  secret_string = (
    each.key == "backup-encryption-key" ? "b1:${sha256(random_password.generated[each.key].result)}" :
    each.key == "secrets-encryption-key" ? sha256(random_password.generated[each.key].result) :
    random_password.generated[each.key].result
  )
}

resource "aws_secretsmanager_secret" "external" {
  for_each                = local.external_secrets
  name                    = "sep/${var.environment}/${each.key}"
  kms_key_id              = aws_kms_key.data.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret" "redis" {
  name                    = "sep/${var.environment}/redis-auth-token"
  kms_key_id              = aws_kms_key.data.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_version" "redis" {
  secret_id     = aws_secretsmanager_secret.redis.id
  secret_string = random_password.redis.result
}

# Connection URLs (contain the generated passwords) as their own secrets.
resource "aws_secretsmanager_secret" "database_url" {
  for_each                = toset(["app", "migrator"])
  name                    = "sep/${var.environment}/database-url-${each.key}"
  kms_key_id              = aws_kms_key.data.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_version" "database_url" {
  for_each  = toset(["app", "migrator"])
  secret_id = aws_secretsmanager_secret.database_url[each.key].id
  secret_string = format(
    "postgresql://sep_%s:%s@%s/sep?schema=public&sslmode=require&sslaccept=strict&sslcert=/etc/ssl/rds/global-bundle.pem",
    each.key,
    urlencode(random_password.generated["sep-${each.key}-password"].result),
    aws_db_instance.postgres.endpoint,
  )
}
