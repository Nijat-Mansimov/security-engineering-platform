output "api_load_balancer_dns" {
  value = aws_lb.api.dns_name
}

output "connector_gateway_endpoint" {
  value = "${aws_lb.edge.dns_name}:8443"
}

output "database_endpoint" {
  value = aws_db_instance.postgres.endpoint
}

output "backup_bucket" {
  value = aws_s3_bucket.backups.bucket
}

output "credentials_kms_key_arn" {
  value = aws_kms_key.credentials.arn
}

output "migrate_task_definition" {
  value = aws_ecs_task_definition.migrate.arn
}
