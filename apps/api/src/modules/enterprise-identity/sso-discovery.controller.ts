import { Controller, Get, NotFoundException, Query } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { SsoConnectionStatus } from '@sep/database';
import { ErrorCode } from '@sep/shared-types';
import { Matches } from 'class-validator';
import { Public } from '../../common/auth/auth.decorators';
import { DatabaseService } from '../../infrastructure/database/database.service';

export class SsoDiscoveryQueryDto {
  @ApiProperty({ example: 'acme-soc', description: 'Workspace URL namespace' })
  @Matches(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/, { message: 'workspace is invalid' })
  workspace!: string;
}

export class SsoDiscoveryDto {
  @ApiProperty() workspace!: string;
  @ApiProperty({ description: 'Pass as kc_idp_hint on the authorization request' })
  identityProvider!: string;
  @ApiProperty() displayName!: string;
}

/**
 * "Sign in with SSO": resolves a workspace namespace to its identity-provider
 * hint. The shared login page does not list tenant SSO brokers, so users name
 * their workspace instead. Unknown workspaces and workspaces without active SSO
 * get the same 404. Rate limited per IP like every endpoint.
 */
@ApiTags('auth')
@Controller('auth/sso')
@Public()
export class SsoDiscoveryController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @ApiOkResponse({ type: SsoDiscoveryDto })
  async discover(@Query() query: SsoDiscoveryQueryDto): Promise<SsoDiscoveryDto> {
    const notFound = () =>
      new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: 'Single sign-on is not configured for this workspace',
      });
    // Cross-tenant slug lookup through the narrow SECURITY DEFINER function;
    // everything else runs inside the tenant's RLS context.
    const rows = await this.db.global.$queryRaw<{ id: string | null }[]>`
      SELECT app_tenant_id_by_slug(${query.workspace}) AS id`;
    const tenantId = rows[0]?.id;
    if (!tenantId) throw notFound();
    const found = await this.db.tenant(tenantId, null, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { slug: true, status: true },
      });
      const sso = await tx.tenantSsoConnection.findUnique({
        where: { tenantId },
        select: { alias: true, displayName: true, status: true },
      });
      return { tenant, sso };
    });
    const { tenant, sso } = found;
    if (!tenant || tenant.status !== 'ACTIVE') throw notFound();
    if (!sso || sso.status !== SsoConnectionStatus.ACTIVE) throw notFound();
    return { workspace: tenant.slug, identityProvider: sso.alias, displayName: sso.displayName };
  }
}
