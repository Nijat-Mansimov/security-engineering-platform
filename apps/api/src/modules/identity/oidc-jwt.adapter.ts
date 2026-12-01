import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import {
  InvalidTokenError,
  type IdentityProviderAdapter,
  type VerifiedIdentity,
} from './identity-provider.adapter';

export interface OidcJwtAdapterOptions {
  issuer: string;
  audience: string;
  jwksUri?: string;
  algorithms: string[];
  clockToleranceSeconds: number;
}

const MAX_TOKEN_LENGTH = 8192;

function optionalString(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;
}

/**
 * Generic OIDC access-token verifier (JWT + JWKS). Works with any compliant
 * provider. Keys are cached and refreshed on unknown `kid` (key rotation).
 */
export class OidcJwtIdentityProviderAdapter implements IdentityProviderAdapter {
  readonly providerName = 'oidc';
  private keySet: Promise<JWTVerifyGetKey> | undefined;

  constructor(
    private readonly options: OidcJwtAdapterOptions,
    keySet?: JWTVerifyGetKey,
  ) {
    if (keySet) this.keySet = Promise.resolve(keySet);
  }

  async verifyAccessToken(token: string): Promise<VerifiedIdentity> {
    if (!token || token.length > MAX_TOKEN_LENGTH) {
      throw new InvalidTokenError('malformed');
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, await this.getKeySet(), {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: this.options.algorithms,
        clockTolerance: this.options.clockToleranceSeconds,
        requiredClaims: ['sub', 'exp', 'iat'],
      }));
    } catch (error) {
      // Key-set fetch failures/timeouts mean the IdP is unavailable, not that the token is bad.
      if (error instanceof errors.JWKSTimeout) throw error;
      if (error instanceof errors.JOSEError) throw new InvalidTokenError(error.code);
      throw error;
    }

    const subject = optionalString(payload.sub, 255);
    if (!subject) throw new InvalidTokenError('invalid_subject');

    return {
      issuer: this.options.issuer,
      subject,
      email: optionalString(payload.email, 320)?.toLowerCase() ?? null,
      emailVerified: payload.email_verified === true,
      displayName: optionalString(payload.name, 200),
      preferredUsername: optionalString(payload.preferred_username, 255),
      session: {
        issuedAt: typeof payload.iat === 'number' ? payload.iat : 0,
        identityProvider: optionalString(payload.idp, 64),
        amr: Array.isArray(payload.amr)
          ? payload.amr
              .filter((v): v is string => typeof v === 'string' && v.length <= 32)
              .slice(0, 10)
          : [],
        acr: optionalString(payload.acr, 64),
      },
    };
  }

  private getKeySet(): Promise<JWTVerifyGetKey> {
    if (!this.keySet) {
      this.keySet = this.resolveJwksUri()
        .then((uri) =>
          createRemoteJWKSet(new URL(uri), {
            timeoutDuration: 5_000,
            cooldownDuration: 30_000,
            cacheMaxAge: 10 * 60_000,
          }),
        )
        .catch((error: unknown) => {
          this.keySet = undefined; // retry discovery on the next request
          throw error;
        });
    }
    return this.keySet;
  }

  private async resolveJwksUri(): Promise<string> {
    if (this.options.jwksUri) return this.options.jwksUri;
    const discoveryUrl = `${this.options.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const response = await fetch(discoveryUrl, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`OIDC discovery failed with HTTP ${response.status}`);
    const document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
    if (document.issuer !== this.options.issuer || typeof document.jwks_uri !== 'string') {
      throw new Error('OIDC discovery document does not match the configured issuer');
    }
    const jwksUrl = new URL(document.jwks_uri);
    if (new URL(this.options.issuer).protocol === 'https:' && jwksUrl.protocol !== 'https:') {
      throw new Error('OIDC discovery returned a non-https jwks_uri');
    }
    return jwksUrl.toString();
  }
}
