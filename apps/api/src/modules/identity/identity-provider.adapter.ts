/**
 * Provider-independent identity abstraction (ADR-0010). The platform acts as an
 * OAuth 2.0 resource server: clients authenticate with the IdP (OIDC
 * authorization code + PKCE) and call the API with an access token. Swapping
 * the IdP (Keycloak, Auth0, Zitadel, Entra ID, ...) means providing another
 * implementation or reconfiguring the generic OIDC one.
 */
export interface VerifiedIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  preferredUsername: string | null;
  /** Session facts used by tenant policies (ADR-0018). */
  session: TokenSessionClaims;
}

export interface TokenSessionClaims {
  /** Issued-at (seconds since epoch). */
  issuedAt: number;
  /** Brokered identity provider alias (`idp` claim), if any. */
  identityProvider: string | null;
  /** Authentication methods (`amr`). */
  amr: string[];
  /** Authentication context class (`acr`). */
  acr: string | null;
}

export interface IdentityProviderAdapter {
  readonly providerName: string;
  /**
   * Verifies signature, issuer, audience, algorithm and validity window.
   * @throws InvalidTokenError when the token must be rejected (HTTP 401)
   * @throws any other error when the provider cannot be reached (HTTP 503)
   */
  verifyAccessToken(token: string): Promise<VerifiedIdentity>;
}

export const IDENTITY_PROVIDER_ADAPTER = Symbol('IDENTITY_PROVIDER_ADAPTER');

export class InvalidTokenError extends Error {
  constructor(public readonly reason: string) {
    super(`Invalid access token: ${reason}`);
    this.name = 'InvalidTokenError';
  }
}
