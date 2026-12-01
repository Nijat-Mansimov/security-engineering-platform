# ---- PostgreSQL 17 (RDS, Multi-AZ, TLS enforced) ------------------------------
resource "aws_db_subnet_group" "main" {
  name       = local.name
  subnet_ids = aws_subnet.data[*].id
}

resource "aws_db_parameter_group" "postgres" {
  name   = "${local.name}-pg17"
  family = "postgres17"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "ssl_min_protocol_version"
    value = "TLSv1.2"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
}

resource "aws_db_instance" "postgres" {
  identifier                      = local.name
  engine                          = "postgres"
  engine_version                  = "17"
  instance_class                  = var.db_instance_class
  allocated_storage               = 100
  max_allocated_storage           = 1000
  storage_type                    = "gp3"
  storage_encrypted               = true
  kms_key_id                      = aws_kms_key.data.arn
  db_name                         = "sep"
  username                        = "sep_admin"
  manage_master_user_password     = true # rotated by Secrets Manager; never in state
  master_user_secret_kms_key_id   = aws_kms_key.data.arn
  multi_az                        = true
  db_subnet_group_name            = aws_db_subnet_group.main.name
  vpc_security_group_ids          = [aws_security_group.data.id]
  parameter_group_name            = aws_db_parameter_group.postgres.name
  backup_retention_period         = var.backup_retention_days
  backup_window                   = "02:00-03:00"
  copy_tags_to_snapshot           = true
  deletion_protection             = true
  skip_final_snapshot             = false
  final_snapshot_identifier       = "${local.name}-final"
  performance_insights_enabled    = true
  performance_insights_kms_key_id = aws_kms_key.data.arn
  enabled_cloudwatch_logs_exports = ["postgresql"]
  auto_minor_version_upgrade      = true
  publicly_accessible             = false
}

# ---- Redis (ElastiCache, TLS + AUTH, Multi-AZ) --------------------------------
resource "aws_elasticache_subnet_group" "main" {
  name       = local.name
  subnet_ids = aws_subnet.data[*].id
}

resource "aws_elasticache_parameter_group" "redis" {
  name   = "${local.name}-redis7"
  family = "redis7"
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction" # BullMQ: jobs must never be evicted
  }
}

resource "random_password" "redis" {
  length  = 48
  special = false
}

resource "aws_elasticache_replication_group" "redis" {
  replication_group_id       = local.name
  description                = "SEP queues, rate limits, caches"
  engine                     = "redis"
  engine_version             = "7.1"
  node_type                  = var.redis_node_type
  num_cache_clusters         = 2
  automatic_failover_enabled = true
  multi_az_enabled           = true
  port                       = 6379
  parameter_group_name       = aws_elasticache_parameter_group.redis.name
  subnet_group_name          = aws_elasticache_subnet_group.main.name
  security_group_ids         = [aws_security_group.data.id]
  at_rest_encryption_enabled = true
  kms_key_id                 = aws_kms_key.data.arn
  transit_encryption_enabled = true
  auth_token                 = random_password.redis.result
  snapshot_retention_limit   = 7
}

# ---- OpenSearch (VPC, HTTPS only, fine-grained access) ------------------------
resource "random_password" "opensearch_master" {
  length           = 32
  special          = true
  override_special = "!#%*-_"
  min_special      = 2
  min_upper        = 2
  min_lower        = 2
  min_numeric      = 2
}

resource "aws_opensearch_domain" "search" {
  domain_name    = local.name
  engine_version = "OpenSearch_2.19"
  cluster_config {
    instance_type          = var.opensearch_instance_type
    instance_count         = length(local.azs)
    zone_awareness_enabled = true
    zone_awareness_config {
      availability_zone_count = length(local.azs)
    }
  }
  ebs_options {
    ebs_enabled = true
    volume_type = "gp3"
    volume_size = 100
  }
  vpc_options {
    subnet_ids         = aws_subnet.data[*].id
    security_group_ids = [aws_security_group.data.id]
  }
  encrypt_at_rest {
    enabled    = true
    kms_key_id = aws_kms_key.data.arn
  }
  node_to_node_encryption {
    enabled = true
  }
  domain_endpoint_options {
    enforce_https       = true
    tls_security_policy = "Policy-Min-TLS-1-2-PFS-2023-10"
  }
  advanced_security_options {
    enabled                        = true
    internal_user_database_enabled = true
    master_user_options {
      master_user_name     = "sep_admin"
      master_user_password = random_password.opensearch_master.result
    }
  }
  access_policies = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = "*" } # network-restricted (VPC + SG); identity via fine-grained access
      Action    = "es:ESHttp*"
      Resource  = "arn:aws:es:${var.region}:${data.aws_caller_identity.current.account_id}:domain/${local.name}/*"
    }]
  })
}

# ---- Forgejo repositories (EFS, encrypted, backed up) -------------------------
resource "aws_efs_file_system" "forgejo" {
  encrypted        = true
  kms_key_id       = aws_kms_key.data.arn
  performance_mode = "generalPurpose"
  throughput_mode  = "elastic"
  tags             = { Name = "${local.name}-forgejo" }
}

resource "aws_efs_mount_target" "forgejo" {
  count           = length(local.azs)
  file_system_id  = aws_efs_file_system.forgejo.id
  subnet_id       = aws_subnet.data[count.index].id
  security_groups = [aws_security_group.data.id]
}

resource "aws_efs_access_point" "forgejo" {
  file_system_id = aws_efs_file_system.forgejo.id
  posix_user {
    uid = 1000
    gid = 1000
  }
  root_directory {
    path = "/forgejo"
    creation_info {
      owner_uid   = 1000
      owner_gid   = 1000
      permissions = "0750"
    }
  }
}

resource "aws_efs_backup_policy" "forgejo" {
  file_system_id = aws_efs_file_system.forgejo.id
  backup_policy {
    status = "ENABLED"
  }
}
