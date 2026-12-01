import { Injectable } from '@nestjs/common';
import type { DbTransaction, Prisma } from '@sep/database';
import type { RequestMeta } from '../../common/auth/principal';

export const AuditAction = {
  USER_PROVISIONED: 'user.provisioned',
  TENANT_CREATED: 'tenant.created',
  TENANT_UPDATED: 'tenant.updated',
  ORGANIZATION_CREATED: 'organization.created',
  ORGANIZATION_UPDATED: 'organization.updated',
  ORGANIZATION_RENAMED: 'organization.renamed',
  MEMBER_ADDED: 'member.added',
  MEMBER_REMOVED: 'member.removed',
  TEAM_CREATED: 'team.created',
  TEAM_DELETED: 'team.deleted',
  TEAM_MEMBER_ADDED: 'team.member.added',
  TEAM_MEMBER_REMOVED: 'team.member.removed',
  ROLE_ASSIGNED: 'role.assigned',
  ROLE_REVOKED: 'role.revoked',
  CONVERSION_REQUESTED: 'conversion.requested',
  FIELD_MAPPING_CREATED: 'field_mapping.created',
  FIELD_MAPPING_UPDATED: 'field_mapping.updated',
  FIELD_MAPPING_DELETED: 'field_mapping.deleted',
  INTEGRATION_CREATED: 'integration.created',
  INTEGRATION_UPDATED: 'integration.updated',
  INTEGRATION_DELETED: 'integration.deleted',
  INTEGRATION_CREDENTIAL_SET: 'integration.credential.set',
  INTEGRATION_CREDENTIAL_DELETED: 'integration.credential.deleted',
  INTEGRATION_HEALTH_CHECK_REQUESTED: 'integration.health_check.requested',
  CONNECTOR_CREATED: 'connector.created',
  CONNECTOR_UPDATED: 'connector.updated',
  CONNECTOR_DELETED: 'connector.deleted',
  CONNECTOR_ENROLLMENT_TOKEN_CREATED: 'connector.enrollment_token.created',
  CONNECTOR_INSTANCE_REVOKED: 'connector.instance.revoked',
  CONNECTOR_INSTANCE_ENROLLED: 'connector.instance.enrolled',
  CONNECTOR_CERTIFICATE_RENEWED: 'connector.instance.certificate_renewed',
  DEPLOYMENT_POLICY_UPDATED: 'deployment_policy.updated',
  DEPLOYMENT_REQUESTED: 'deployment.requested',
  DEPLOYMENT_APPROVED: 'deployment.approved',
  DEPLOYMENT_REJECTED: 'deployment.rejected',
  DEPLOYMENT_CANCELLED: 'deployment.cancelled',
  DEPLOYMENT_QUEUED: 'deployment.queued',
  WEBHOOK_CREATED: 'webhook.created',
  WEBHOOK_UPDATED: 'webhook.updated',
  WEBHOOK_DELETED: 'webhook.deleted',
  WEBHOOK_SECRET_ROTATED: 'webhook.secret_rotated',
  SERVICE_ACCOUNT_CREATED: 'service_account.created',
  SERVICE_ACCOUNT_UPDATED: 'service_account.updated',
  SERVICE_ACCOUNT_DELETED: 'service_account.deleted',
  API_KEY_CREATED: 'api_key.created',
  API_KEY_ROTATED: 'api_key.rotated',
  API_KEY_REVOKED: 'api_key.revoked',
  SUBSCRIPTION_CHANGE_REQUESTED: 'subscription.change_requested',
  SUBSCRIPTION_CHANGED: 'subscription.changed',
  SUBSCRIPTION_CANCEL_SCHEDULED: 'subscription.cancel_scheduled',
  SUBSCRIPTION_RESUMED: 'subscription.resumed',
  ENTITLEMENT_OVERRIDE_SET: 'entitlement_override.set',
  ENTITLEMENT_OVERRIDE_DELETED: 'entitlement_override.deleted',
  GIT_INSTANCE_ASSIGNED: 'git_instance.assigned',
  SSO_CONNECTION_CREATED: 'sso_connection.created',
  SSO_CONNECTION_UPDATED: 'sso_connection.updated',
  SSO_CONNECTION_DELETED: 'sso_connection.deleted',
  SCIM_TOKEN_CREATED: 'scim_token.created',
  SCIM_TOKEN_REVOKED: 'scim_token.revoked',
  SCIM_USER_PROVISIONED: 'scim.user_provisioned',
  SCIM_USER_UPDATED: 'scim.user_updated',
  SCIM_USER_DEPROVISIONED: 'scim.user_deprovisioned',
  SCIM_GROUP_CHANGED: 'scim.group_changed',
  SECURITY_POLICY_UPDATED: 'security_policy.updated',
  SESSIONS_REVOKED: 'user.sessions_revoked',
} as const;
export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];

export interface AuditEvent {
  tenantId: string | null;
  actorUserId: string | null;
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  metadata?: Prisma.InputJsonObject;
}

/**
 * Writes audit records inside the caller's transaction, so an audited change
 * and its audit record commit or roll back together. Metadata must never
 * contain secrets or tenant content.
 */
@Injectable()
export class AuditService {
  async record(tx: DbTransaction, event: AuditEvent, meta: RequestMeta | null): Promise<void> {
    // createMany issues a plain INSERT (no RETURNING): the runtime role may
    // write platform-level records (tenant_id NULL) that it is not allowed to read.
    await tx.auditLog.createMany({
      data: {
        tenantId: event.tenantId,
        actorUserId: event.actorUserId,
        action: event.action,
        targetType: event.targetType ?? null,
        targetId: event.targetId ?? null,
        requestId: meta?.requestId ?? null,
        ipAddress: meta?.ipAddress ?? null,
        metadata: event.metadata ?? {},
      },
    });
  }
}
