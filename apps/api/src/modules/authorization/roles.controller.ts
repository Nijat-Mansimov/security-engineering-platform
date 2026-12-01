import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Authenticated } from '../../common/auth/auth.decorators';
import { DatabaseService } from '../../infrastructure/database/database.service';

export class RoleDto {
  @ApiProperty() key!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: ['TENANT', 'ORGANIZATION', 'TEAM', 'REPOSITORY'] }) scope!: string;
  @ApiProperty({ type: [String] }) permissions!: string[];
}

@ApiTags('roles')
@Controller('roles')
export class RolesController {
  constructor(private readonly db: DatabaseService) {}

  /** Role catalogue (global, migration-managed). */
  @Get()
  @Authenticated()
  @ApiOkResponse({ type: [RoleDto] })
  async list(): Promise<RoleDto[]> {
    const roles = await this.db.global.role.findMany({
      orderBy: { key: 'asc' },
      include: {
        permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
      },
    });
    return roles.map((r) => ({
      key: r.key,
      name: r.name,
      description: r.description,
      scope: r.scope,
      permissions: r.permissions.map((p) => p.permissionKey),
    }));
  }
}
