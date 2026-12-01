data "aws_caller_identity" "current" {}

# Separate keys per purpose so access can be granted narrowly and audited
# separately in CloudTrail.
resource "aws_kms_key" "credentials" {
  description             = "${local.name}: credential envelope KEK (KEK_PROVIDER=aws-kms)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "credentials" {
  name          = "alias/${local.name}-credentials"
  target_key_id = aws_kms_key.credentials.key_id
}

resource "aws_kms_key" "data" {
  description             = "${local.name}: storage encryption (RDS, ElastiCache, OpenSearch, EFS, logs, secrets)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountAdministration"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "CloudWatchLogs"
        Effect    = "Allow"
        Principal = { Service = "logs.${var.region}.amazonaws.com" }
        Action    = ["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
        Resource  = "*"
      }
    ]
  })
}

resource "aws_kms_key" "backups" {
  description             = "${local.name}: backup bucket"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}
