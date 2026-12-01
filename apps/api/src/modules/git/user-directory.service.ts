import { Inject, Injectable } from '@nestjs/common';
import { userIdFromForgejoUsername, type FgUser } from '@sep/forgejo';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import type { UserRefDto } from './dto/git.dto';

/** Translates Forgejo account names (u-<uuid>) back to platform users. */
@Injectable()
export class UserDirectoryService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async resolver(
    users: ReadonlyArray<FgUser | null | undefined>,
  ): Promise<(user: FgUser | null | undefined) => UserRefDto> {
    const ids = [
      ...new Set(
        users
          .map((u) => (u ? userIdFromForgejoUsername(u.login) : null))
          .filter((id): id is string => id !== null),
      ),
    ];
    const rows = ids.length
      ? await this.db.global.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, username: true },
        })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return (user) => {
      if (!user) return { id: null, username: 'unknown' };
      if (user.login === this.config.FORGEJO_ADMIN_USERNAME)
        return { id: null, username: 'system' };
      const id = userIdFromForgejoUsername(user.login);
      const row = id ? byId.get(id) : undefined;
      return row ? { id: row.id, username: row.username } : { id: null, username: 'unknown' };
    };
  }
}
