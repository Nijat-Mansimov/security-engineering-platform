import { randomBytes } from 'node:crypto';
import type { SecretCipher } from '@sep/crypto';
import { type PrismaClient } from '@sep/database';
import type { ForgejoClient } from './client';
import { ForgejoApiError } from './errors';
import { forgejoEmailFor, forgejoUsernameFor } from './naming';

/**
 * Scopes of the per-user Forgejo token held (encrypted) by the platform.
 * Bump FORGEJO_TOKEN_SCOPES_VERSION whenever the list changes: existing tokens
 * are then rotated transparently on next use (and the old token deleted).
 */
export const FORGEJO_USER_TOKEN_SCOPES = [
  'write:repository',
  'write:issue',
  'write:user',
  'write:notification',
];
export const FORGEJO_TOKEN_SCOPES_VERSION = 2;

export interface GitUserCredentials {
  forgejoUsername: string;
  /** Plaintext Forgejo token — keep in memory only, never log or return to clients. */
  token: string;
}

const aad = (instanceId: string, userId: string) => `git_user_accounts:${instanceId}:${userId}`;

/**
 * Returns the Forgejo credentials of a platform user on an instance,
 * provisioning the Forgejo account on first use:
 *   1. create the user (or reset the password if a previous attempt crashed),
 *   2. mint a scoped token with a random one-time password that is discarded,
 *   3. store the token encrypted (AAD binds it to instance + user).
 * Nobody — including the platform — can log into Forgejo's UI as the user.
 * An advisory lock serialises concurrent provisioning of the same user.
 */
export async function ensureGitUserCredentials(
  db: PrismaClient,
  client: ForgejoClient,
  cipher: SecretCipher,
  instanceId: string,
  userId: string,
): Promise<GitUserCredentials> {
  const existing = await db.gitUserAccount.findUnique({
    where: { userId_gitInstanceId: { userId, gitInstanceId: instanceId } },
  });
  if (existing && existing.tokenScopesVersion >= FORGEJO_TOKEN_SCOPES_VERSION) {
    return {
      forgejoUsername: existing.forgejoUsername,
      token: cipher.decrypt(existing.encryptedAccessToken, aad(instanceId, userId)),
    };
  }

  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`git-account:${instanceId}:${userId}`}, 0))`;
      const again = await tx.gitUserAccount.findUnique({
        where: { userId_gitInstanceId: { userId, gitInstanceId: instanceId } },
      });
      if (again && again.tokenScopesVersion >= FORGEJO_TOKEN_SCOPES_VERSION) {
        return {
          forgejoUsername: again.forgejoUsername,
          token: cipher.decrypt(again.encryptedAccessToken, aad(instanceId, userId)),
        };
      }

      const username = again?.forgejoUsername ?? forgejoUsernameFor(userId);
      const password = randomBytes(32).toString('base64url');
      let forgejoUserId = again?.forgejoUserId;
      if (!again) {
        try {
          forgejoUserId = (await client.createUser(username, forgejoEmailFor(username), password))
            .id;
        } catch (error) {
          // Account exists from an interrupted earlier attempt: take it over.
          if (!(error instanceof ForgejoApiError && error.status === 422)) throw error;
          await client.setUserPassword(username, password);
          const user = await client.getUser(username);
          if (!user) throw error;
          forgejoUserId = user.id;
        }
      } else {
        // Scope upgrade: a fresh one-time password lets us mint the new token
        // and delete the old one as the user.
        await client.setUserPassword(username, password);
      }
      const token = await client.createUserToken(
        username,
        password,
        `sep-platform-v${FORGEJO_TOKEN_SCOPES_VERSION}-${Date.now()}`,
        FORGEJO_USER_TOKEN_SCOPES,
      );
      if (again) {
        // Revoke every older platform token of this account (v1 rows did not
        // record the token id), so no superseded credential stays valid.
        const stale = (await client.listUserTokens(username, password)).filter(
          (t) => t.id !== token.id && t.name.startsWith('sep-platform'),
        );
        for (const old of stale) await client.deleteUserToken(username, password, old.id);
      }
      const data = {
        forgejoUserId: forgejoUserId!,
        forgejoUsername: username,
        encryptedAccessToken: cipher.encrypt(token.sha1, aad(instanceId, userId)),
        forgejoTokenId: token.id,
        tokenScopesVersion: FORGEJO_TOKEN_SCOPES_VERSION,
      };
      if (again) {
        await tx.gitUserAccount.update({ where: { id: again.id }, data });
      } else {
        await tx.gitUserAccount.create({ data: { userId, gitInstanceId: instanceId, ...data } });
      }
      return { forgejoUsername: username, token: token.sha1 };
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
