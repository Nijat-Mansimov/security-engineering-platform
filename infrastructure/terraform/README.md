# Terraform

`aws/` — reference AWS environment for the platform (ADR-0021): three-tier VPC,
RDS PostgreSQL 17 (Multi-AZ, TLS enforced), ElastiCache Redis (TLS + AUTH),
OpenSearch (VPC, HTTPS), EFS for Forgejo, S3 backup bucket (SSE-KMS, Object
Lock), per-purpose KMS keys, Secrets Manager, ECS Fargate services behind an
HTTPS ALB and an NLB (TCP passthrough) for the connector gateway.

**Validated, never applied** in this repository (`terraform fmt -check`,
`terraform validate`, Trivy misconfiguration scan — all in CI). Read
[production readiness](../../docs/runbooks/production-readiness.md) before use.

```bash
docker run --rm -v "$PWD/aws":/tf -w /tf hashicorp/terraform:1.16.7 init -backend=false
docker run --rm -v "$PWD/aws":/tf -w /tf hashicorp/terraform:1.16.7 validate
```
