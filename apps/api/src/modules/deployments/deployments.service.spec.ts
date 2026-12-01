import type { EntitlementService } from '../entitlements/entitlement.service';
import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import type { DeploymentPolicy } from '@sep/database';
import { createDefaultProviderRegistry } from '@sep/integrations';
import type { Queue } from 'bullmq';
import type { DatabaseService } from '../../infrastructure/database/database.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthorizationService } from '../authorization/authorization.service';
import type { WebhookEventsService } from '../webhooks/webhook-events.service';
import {
  approvalGate,
  deploymentOperation,
  DeploymentsService,
  requiredCapability,
} from './deployments.service';

const policy = (p: Partial<DeploymentPolicy>): DeploymentPolicy =>
  ({
    productionApprovals: 1,
    nonProductionApprovals: 0,
    allowSelfApprovalNonProduction: true,
    ...p,
  }) as DeploymentPolicy;

describe('approvalGate', () => {
  it('production always needs at least one approval and never allows self-approval', () => {
    expect(approvalGate('PRODUCTION', policy({ productionApprovals: 2 }))).toEqual({
      requiredApprovals: 2,
      allowSelfApproval: false,
    });
    // Even a corrupted policy row cannot lower production below one approval.
    expect(approvalGate('PRODUCTION', policy({ productionApprovals: 0 }))).toEqual({
      requiredApprovals: 1,
      allowSelfApproval: false,
    });
  });

  it('non-production follows the policy', () => {
    expect(approvalGate('STAGING', policy({ nonProductionApprovals: 0 }))).toEqual({
      requiredApprovals: 0,
      allowSelfApproval: true,
    });
    expect(
      approvalGate(
        'DEVELOPMENT',
        policy({ nonProductionApprovals: 2, allowSelfApprovalNonProduction: false }),
      ),
    ).toEqual({
      requiredApprovals: 2,
      allowSelfApproval: false,
    });
  });
});

describe('deployment operations', () => {
  it('maps actions to operations and capabilities', () => {
    expect(deploymentOperation({ action: 'DEPLOY', queryText: 'q' })).toBe('deploy');
    expect(deploymentOperation({ action: 'UNDEPLOY', queryText: 'q' })).toBe('delete');
    expect(deploymentOperation({ action: 'ROLLBACK', queryText: '' })).toBe('delete');
    expect(requiredCapability('deploy')).toBe('rule.deploy');
    expect(requiredCapability('delete')).toBe('rule.delete');
  });
});

describe('DeploymentsService decisions', () => {
  const authz = {
    tenantId: '11111111-1111-4111-8111-111111111111',
    organizationId: '22222222-2222-4222-8222-222222222222',
    teamId: null,
    repositoryId: null,
    permissions: new Set<string>(),
  };
  const requester = { userId: '33333333-3333-4333-8333-333333333333', username: 'req' };
  const meta = { requestId: 'r', ipAddress: null };

  function service(deployment: Record<string, unknown>) {
    const created: unknown[] = [];
    const tx = {
      $queryRaw: jest.fn(async () => []),
      deployment: { findFirst: jest.fn(async () => deployment) },
      deploymentApproval: { create: jest.fn(async (a: unknown) => created.push(a)) },
    };
    const db = {
      tenant: jest.fn(async (_t: string, _u: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as DatabaseService;
    const svc = new DeploymentsService(
      db,
      { record: jest.fn() } as unknown as AuditService,
      {} as AuthorizationService,
      { emit: jest.fn() } as unknown as WebhookEventsService,
      createDefaultProviderRegistry(),
      {} as Queue,
      { assertFeatureInTx: jest.fn() } as unknown as EntitlementService,
    );
    return { svc, created };
  }

  const pending = {
    id: '44444444-4444-4444-8444-444444444444',
    tenantId: authz.tenantId,
    organizationId: authz.organizationId,
    status: 'PENDING_APPROVAL',
    requestedByUserId: requester.userId,
    allowSelfApproval: false,
    requiredApprovals: 1,
    approvals: [],
  };

  it('refuses self-approval and self-rejection before touching the database', async () => {
    const { svc, created } = service(pending);
    await expect(svc.approve(authz, requester, pending.id, {}, meta)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(svc.reject(authz, requester, pending.id, {}, meta)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(created).toHaveLength(0);
  });

  it('refuses decisions on deployments that are not awaiting approval', async () => {
    const { svc } = service({ ...pending, status: 'SUCCEEDED' });
    await expect(
      svc.approve(
        authz,
        { userId: '55555555-5555-4555-8555-555555555555', username: 'a' },
        pending.id,
        {},
        meta,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('reports a missing policy as DEPLOYMENT_POLICY_REQUIRED', async () => {
    const svcAny = service(pending).svc as unknown as {
      requirePolicy: (tx: unknown, a: unknown) => Promise<unknown>;
    };
    const tx = { deploymentPolicy: { findUnique: jest.fn(async () => null) } };
    await expect(svcAny.requirePolicy(tx, authz)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    await expect(svcAny.requirePolicy(tx, authz)).rejects.toMatchObject({
      response: { code: 'DEPLOYMENT_POLICY_REQUIRED' },
    });
  });
});
