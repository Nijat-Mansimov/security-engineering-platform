import {
  MemberStatus,
  RepositoryVisibility,
  ServiceAccountStatus,
  UserKind,
  type DbTransaction,
} from '@sep/database';

/** Seats = active human members (service accounts are not seats). */
export function countSeats(tx: DbTransaction, tenantId: string): Promise<number> {
  return tx.tenantMember.count({
    where: { tenantId, status: MemberStatus.ACTIVE, user: { kind: UserKind.HUMAN } },
  });
}

/** Private and internal repositories (public ones are unlimited). */
export function countPrivateRepositories(tx: DbTransaction, tenantId: string): Promise<number> {
  return tx.repository.count({
    where: { tenantId, visibility: { not: RepositoryVisibility.PUBLIC } },
  });
}

export function countActiveServiceAccounts(tx: DbTransaction, tenantId: string): Promise<number> {
  return tx.serviceAccount.count({ where: { tenantId, status: ServiceAccountStatus.ACTIVE } });
}
