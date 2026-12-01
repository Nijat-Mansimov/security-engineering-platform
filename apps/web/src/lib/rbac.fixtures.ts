import type { MeDto, RoleDto } from '@/lib/api/types';
export { createCan } from './rbac';

const catalogue: RoleDto[] = [
  {
    key: 'tenant.member',
    name: 'Member',
    description: '',
    scope: 'TENANT',
    permissions: ['repository.read', 'tenant.read'],
  },
  { key: 'tenant.owner', name: 'Owner', description: '', scope: 'TENANT', permissions: [] },
];

export function safeRoles(role: string | null): [MeDto, RoleDto[], string] {
  const tenant = {
    id: 't1',
    slug: 'acme',
    name: 'Acme',
    kind: 'TEAM' as const,
    status: 'ACTIVE' as const,
    createdAt: '',
  };
  const me: MeDto = {
    id: 'u1',
    username: 'alice',
    email: null,
    displayName: null,
    memberships: role ? [{ tenant, roles: [role] }] : [],
  };
  return [me, catalogue, 't1'];
}
