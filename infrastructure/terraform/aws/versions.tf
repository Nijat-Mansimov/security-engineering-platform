# Reference AWS deployment of the Security Engineering Platform (ADR-0021).
# NOT applied by CI: validated with `terraform validate` only. Review, adapt
# (account, region, sizing, DNS) and apply through your own change process.
terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.70.0" }
    random = { source = "hashicorp/random", version = "~> 3.7" }
  }
  # Configure remote state (S3 + DynamoDB lock or HCP Terraform) before use:
  # backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = {
      Project     = "security-engineering-platform"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}
