import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { HealthController } from '../../modules/health/health.controller';
import { SystemDiagnosticsController } from '../../modules/system-diagnostics/system-diagnostics.controller';
import { AuditController } from '../../modules/audit/audit.controller';
import { RolesController } from '../../modules/authorization/roles.controller';
import {
  MembersController,
  OrganizationRenameController,
  OrganizationsController,
  RoleAssignmentsController,
  TeamsController,
  TenantsController,
} from '../../modules/tenancy/tenancy.controllers';
import { UsersController } from '../../modules/users/users.controller';
import { ForgejoWebhookController } from '../../modules/git/forgejo-webhook.controller';
import {
  MitreController,
  PublicRulesController,
  RepositoryRulesController,
  TenantRulesController,
} from '../../modules/detection/detection.controllers';
import {
  LabelsMilestonesController,
  NotificationsController,
  RepositoryTransferController,
  StarsWatchController,
  TagsReleasesController,
  WikiController,
} from '../../modules/git/git-extras.controllers';
import {
  GitCredentialsController,
  IssuesController,
  PullRequestsController,
  RepositoriesController,
  RepositoryContentController,
} from '../../modules/git/git.controllers';
import {
  ConversionsController,
  ConverterCatalogController,
  FieldMappingsController,
} from '../../modules/conversions/conversions.controllers';
import { ConnectorsController } from '../../modules/connectors/connectors.controller';
import {
  DeploymentPolicyController,
  DeploymentsController,
} from '../../modules/deployments/deployments.controller';
import {
  IntegrationProvidersController,
  IntegrationsController,
} from '../../modules/integrations/integrations.controller';
import { WebhooksController } from '../../modules/webhooks/webhooks.controller';
import {
  BillingWebhookController,
  PlansController,
  SubscriptionController,
} from '../../modules/billing/billing.controllers';
import { PlatformController } from '../../modules/platform/platform.controller';
import { ServiceAccountsController } from '../../modules/service-accounts/service-accounts.controller';
import {
  EnterpriseIdentityController,
  ScimController,
  SessionsController,
} from '../../modules/enterprise-identity/enterprise-identity.controllers';
import { ACCESS_METADATA, type AccessRule } from './auth.decorators';

/**
 * Deny-by-default guardrail: every route handler must declare an access rule,
 * and every tenant-scoped path must be protected by a tenant-aware rule.
 * Add new controllers to this list.
 */
const CONTROLLERS = [
  HealthController,
  SystemDiagnosticsController,
  AuditController,
  RolesController,
  TenantsController,
  OrganizationsController,
  OrganizationRenameController,
  MembersController,
  TeamsController,
  RoleAssignmentsController,
  UsersController,
  RepositoriesController,
  RepositoryContentController,
  PullRequestsController,
  IssuesController,
  GitCredentialsController,
  ForgejoWebhookController,
  RepositoryTransferController,
  LabelsMilestonesController,
  TagsReleasesController,
  WikiController,
  StarsWatchController,
  NotificationsController,
  RepositoryRulesController,
  TenantRulesController,
  PublicRulesController,
  MitreController,
  ConversionsController,
  FieldMappingsController,
  ConverterCatalogController,
  IntegrationProvidersController,
  IntegrationsController,
  ConnectorsController,
  DeploymentPolicyController,
  DeploymentsController,
  WebhooksController,
  PlansController,
  SubscriptionController,
  BillingWebhookController,
  PlatformController,
  ServiceAccountsController,
  EnterpriseIdentityController,
  SessionsController,
  ScimController,
];

type Ctor = (typeof CONTROLLERS)[number];

function routes(controller: Ctor) {
  const proto = controller.prototype as unknown as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && typeof proto[name] === 'function')
    .filter((name) => Reflect.getMetadata(PATH_METADATA, proto[name] as object) !== undefined)
    .map((name) => {
      const handler = proto[name] as object;
      const rule =
        (Reflect.getMetadata(ACCESS_METADATA, handler) as AccessRule | undefined) ??
        (Reflect.getMetadata(ACCESS_METADATA, controller) as AccessRule | undefined);
      const path = `${Reflect.getMetadata(PATH_METADATA, controller) as string}/${Reflect.getMetadata(PATH_METADATA, handler) as string}`;
      return { name: `${controller.name}.${name}`, rule, path };
    });
}

describe('route access rules', () => {
  const all = CONTROLLERS.flatMap(routes);

  it('discovers routes', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it.each(all.map((r) => [r.name, r] as const))('%s declares an access rule', (_name, route) => {
    expect(route.rule).toBeDefined();
  });

  // The Forgejo webhook receiver carries a tenant id but authenticates with a
  // per-tenant HMAC signature instead of a user (ForgejoWebhookController).
  const SIGNED_WEBHOOKS = new Set(['ForgejoWebhookController.receive']);

  it.each(
    all
      .filter(
        (r) =>
          r.path.includes(':tenantId') &&
          !SIGNED_WEBHOOKS.has(r.name) &&
          !r.path.startsWith('platform/'),
      )
      .map((r) => [r.name, r] as const),
  )('%s (tenant path) uses a tenant-aware rule', (_name, route) => {
    expect(['permission', 'tenant-member']).toContain(route.rule?.kind);
  });

  it('only health, diagnostics and signature/token-authenticated receivers are public', () => {
    const publicRoutes = all
      .filter((r) => r.rule?.kind === 'public')
      .map((r) => r.name.split('.')[0]);
    expect(new Set(publicRoutes)).toEqual(
      new Set([
        'HealthController',
        'SystemDiagnosticsController',
        'ForgejoWebhookController',
        // provider signature over the raw body (ADR-0017)
        'BillingWebhookController',
        // per-tenant SCIM bearer tokens checked in the service (ADR-0018)
        'ScimController',
      ]),
    );
  });

  it('every platform route requires a platform operator', () => {
    const platform = all.filter((r) => r.path.startsWith('platform/'));
    expect(platform.length).toBe(10);
    for (const route of platform) expect(route.rule?.kind).toBe('platform-operator');
    expect(
      all
        .filter((r) => r.rule?.kind === 'platform-operator')
        .every((r) => r.path.startsWith('platform/')),
    ).toBe(true);
  });

  it('billing and enterprise identity routes use dedicated tenant permissions', () => {
    const byName = new Map(all.map((r) => [r.name, r.rule]));
    expect(byName.get('SubscriptionController.change')).toMatchObject({
      permission: 'tenant.billing.manage',
    });
    expect(byName.get('SubscriptionController.overview')).toMatchObject({
      permission: 'subscription.read',
    });
    expect(byName.get('EnterpriseIdentityController.putSso')).toMatchObject({
      permission: 'tenant.sso.manage',
    });
    expect(byName.get('EnterpriseIdentityController.createScimToken')).toMatchObject({
      permission: 'tenant.scim.manage',
    });
    expect(byName.get('EnterpriseIdentityController.putPolicy')).toMatchObject({
      permission: 'tenant.security.manage',
    });
    expect(byName.get('ServiceAccountsController.createKey')).toMatchObject({
      permission: 'service_account.manage',
    });
  });

  it('every organization conversion route checks an organization-scoped conversion permission', () => {
    const routesInOrg = all.filter(
      (r) => /\/(conversions|field-mappings)/.test(r.path) && r.path.includes(':organizationId'),
    );
    expect(routesInOrg.length).toBe(9);
    for (const route of routesInOrg) {
      expect(route.rule?.kind).toBe('permission');
      if (route.rule?.kind !== 'permission') continue;
      expect(route.rule.params.organization).toBe('organizationId');
      expect(['conversion.read', 'conversion.create', 'field_mapping.manage']).toContain(
        route.rule.permission,
      );
    }
  });

  it('Phase 5 organization routes check organization-scoped permissions', () => {
    const phase5 = all.filter(
      (r) =>
        /\/(integrations|connectors|deployments|deployment-policy|webhooks)/.test(r.path) &&
        r.path.includes(':organizationId'),
    );
    expect(phase5.length).toBe(35);
    const allowed = new Set([
      'integration.read',
      'integration.manage',
      'connector.read',
      'connector.manage',
      'deployment.read',
      'deployment.approve',
      'deployment_policy.manage',
      'webhook.read',
      'webhook.manage',
    ]);
    for (const route of phase5) {
      // Deployment requests check rule.deploy on the rule's repository in the service.
      if (route.name === 'DeploymentsController.create') {
        expect(route.rule?.kind).toBe('tenant-member');
        continue;
      }
      expect(route.rule?.kind).toBe('permission');
      if (route.rule?.kind !== 'permission') continue;
      expect(route.rule.params.organization).toBe('organizationId');
      expect(allowed.has(route.rule.permission)).toBe(true);
    }
  });

  it('approvals and policy changes require dedicated permissions', () => {
    const byName = new Map(all.map((r) => [r.name, r.rule]));
    for (const name of ['DeploymentsController.approve', 'DeploymentsController.reject']) {
      expect(byName.get(name)).toMatchObject({
        kind: 'permission',
        permission: 'deployment.approve',
      });
    }
    expect(byName.get('DeploymentPolicyController.upsert')).toMatchObject({
      permission: 'deployment_policy.manage',
    });
    expect(byName.get('IntegrationsController.setCredential')).toMatchObject({
      permission: 'integration.manage',
    });
  });

  it('every repository route checks a repository-scoped permission', () => {
    const repoRoutes = all.filter((r) => r.path.includes(':repositoryId'));
    expect(repoRoutes.length).toBeGreaterThan(20);
    for (const route of repoRoutes) {
      expect(route.rule?.kind).toBe('permission');
      expect(route.rule && 'params' in route.rule ? route.rule.params.repository : undefined).toBe(
        'repositoryId',
      );
    }
  });
});
