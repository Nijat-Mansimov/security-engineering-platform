import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type KeyLike,
} from 'jose';
import { InvalidTokenError } from './identity-provider.adapter';
import { OidcJwtIdentityProviderAdapter } from './oidc-jwt.adapter';

const ISSUER = 'https://idp.example.test/realms/sep';
const AUDIENCE = 'sep-api';

describe('OidcJwtIdentityProviderAdapter', () => {
  let privateKey: KeyLike;
  let otherPrivateKey: KeyLike;
  let adapter: OidcJwtIdentityProviderAdapter;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    const other = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    otherPrivateKey = other.privateKey;
    const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
    adapter = new OidcJwtIdentityProviderAdapter(
      { issuer: ISSUER, audience: AUDIENCE, algorithms: ['RS256'], clockToleranceSeconds: 5 },
      createLocalJWKSet({ keys: [jwk] }),
    );
  });

  function token(
    claims: Record<string, unknown> = {},
    options: {
      key?: KeyLike;
      issuer?: string;
      audience?: string;
      expiresIn?: string | number;
    } = {},
  ) {
    return new SignJWT({
      email: 'Alice@Example.com',
      email_verified: true,
      name: 'Alice',
      preferred_username: 'alice',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject('subject-123')
      .setIssuer(options.issuer ?? ISSUER)
      .setAudience(options.audience ?? AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(options.expiresIn ?? '5m')
      .sign(options.key ?? privateKey);
  }

  it('accepts a valid token and maps claims', async () => {
    await expect(adapter.verifyAccessToken(await token())).resolves.toEqual({
      session: expect.objectContaining({ amr: [], acr: null, identityProvider: null }),
      issuer: ISSUER,
      subject: 'subject-123',
      email: 'alice@example.com',
      emailVerified: true,
      displayName: 'Alice',
      preferredUsername: 'alice',
    });
  });

  it('treats non-boolean email_verified as unverified', async () => {
    const identity = await adapter.verifyAccessToken(await token({ email_verified: 'true' }));
    expect(identity.emailVerified).toBe(false);
  });

  it.each([
    ['wrong issuer', { issuer: 'https://evil.example/realms/sep' }],
    ['wrong audience', { audience: 'other-client' }],
    ['expired', { expiresIn: Math.floor(Date.now() / 1000) - 60 }],
  ])('rejects a token with %s', async (_label, options) => {
    await expect(adapter.verifyAccessToken(await token({}, options))).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rejects a token signed by an unknown key', async () => {
    await expect(
      adapter.verifyAccessToken(await token({}, { key: otherPrivateKey })),
    ).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it('rejects unsigned (alg=none) tokens', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ sub: 'x', iss: ISSUER, aud: AUDIENCE, iat: now, exp: now + 300 }),
    ).toString('base64url');
    await expect(adapter.verifyAccessToken(`${header}.${body}.`)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rejects HS256 tokens (algorithm confusion)', async () => {
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setSubject('x')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a'.repeat(32)));
    await expect(adapter.verifyAccessToken(forged)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it.each(['', 'garbage', 'a.b.c', 'x'.repeat(9000)])('rejects malformed token %#', async (raw) => {
    await expect(adapter.verifyAccessToken(raw)).rejects.toBeInstanceOf(InvalidTokenError);
  });
});
