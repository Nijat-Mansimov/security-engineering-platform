variable "region" {
  type    = string
  default = "eu-central-1"
}

variable "environment" {
  type    = string
  default = "production"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.environment))
    error_message = "environment must be a short lowercase name."
  }
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "availability_zones" {
  type    = number
  default = 3
  validation {
    condition     = var.availability_zones >= 2 && var.availability_zones <= 3
    error_message = "Use 2 or 3 availability zones."
  }
}

variable "api_domain" {
  description = "Public host name of the API (certificate must exist in ACM)."
  type        = string
}

variable "acm_certificate_arn" {
  description = "ACM certificate for api_domain (TLS ends at the ALB)."
  type        = string
}

variable "image_registry" {
  description = "Registry prefix holding sep/api, sep/worker, sep/converter, sep/connector-gateway."
  type        = string
}

variable "image_tag" {
  description = "Immutable image tag (git SHA). Never 'latest'."
  type        = string
  validation {
    condition     = var.image_tag != "latest" && length(var.image_tag) > 0
    error_message = "Use an immutable image tag."
  }
}

variable "db_instance_class" {
  type    = string
  default = "db.r7g.large"
}

variable "redis_node_type" {
  type    = string
  default = "cache.r7g.large"
}

variable "opensearch_instance_type" {
  type    = string
  default = "r7g.large.search"
}

variable "api_desired_count" {
  type    = number
  default = 3
}

variable "worker_desired_count" {
  type    = number
  default = 2
}

variable "backup_retention_days" {
  description = "Retention of database snapshots and of the backup bucket objects."
  type        = number
  default     = 35
}

variable "allowed_admin_cidrs" {
  description = "CIDRs allowed to reach the connector gateway (agents). Empty = anywhere (mTLS still required)."
  type        = list(string)
  default     = []
}

variable "outbound_tcp_ports" {
  description = "Internet egress ports for services (443 HTTPS; 8089 Splunk management API)."
  type        = list(number)
  default     = [443, 8089]
}
