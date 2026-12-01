import { ssoAlias } from './enterprise-identity.service';
import { KeycloakIdentityProviderAdmin } from './idp-admin.adapter';
import { ScimError, parseUser } from './scim.service';

describe('SCIM user parsing', () => {
  it('normalises userName and picks the primary e-mail', () => {
    expect(
      parseUser({
        userName: 'Jane.Doe@Acme.test',
        name: { givenName: 'Jane', familyName: 'Doe' },
        emails: [{ value: 'other@acme.test' }, { value: 'JANE@acme.test', primary: true }],
      }),
    ).toEqual({
      userName: 'jane.doe@acme.test',
      externalId: null,
      givenName: 'Jane',
      familyName: 'Doe',
      email: 'jane@acme.test',
      active: true,
    });
  });

  it('rejects missing or unsafe userNames and bad e-mails', () => {
    for (const body of [
      {},
      { userName: 'a b' },
      { userName: '../x/y' },
      { userName: 'ok', emails: [{ value: 'nope' }] },
    ]) {
      expect(() => parseUser(body)).toThrow(ScimError);
    }
  });
});

describe('SSO aliases', () => {
  it('are stable per tenant and match the DB format', () => {
    const alias = ssoAlias('11111111-2222-4333-8444-555555555555');
    expect(alias).toBe('sso-1111111122224333');
    expect(alias).toMatch(/^sso-[a-z0-9-]{4,60}$/);
  });
});

describe('KeycloakIdentityProviderAdmin', () => {
  it('creates a signature-validating SAML broker and derives SP endpoints', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        method: String(init.method),
        body: init.body ? String(init.body) : undefined,
      });
      if (url.endsWith('/token'))
        return new Response(JSON.stringify({ access_token: 't', expires_in: 60 }), { status: 200 });
      if (init.method === 'GET') return new Response('', { status: 404 });
      return new Response('', { status: 201 });
    }) as unknown as typeof fetch;
    const admin = new KeycloakIdentityProviderAdmin(
      {
        baseUrl: 'http://kc:8080',
        realm: 'sep',
        authRealm: 'master',
        clientId: 'svc',
        clientSecret: 's'.repeat(20),
        publicIssuer: 'https://id.example/realms/sep',
      },
      fetchImpl,
    );
    await admin.upsertSamlProvider({
      alias: 'sso-abcd1234',
      displayName: 'Acme',
      idpEntityId: 'https://idp',
      ssoUrl: 'https://idp/sso',
      signingCertificate: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
      nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      enabled: true,
    });
    expect(calls[0]!.body).toContain('grant_type=client_credentials');
    const created = JSON.parse(
      calls.find((c) => c.method === 'POST' && c.url.endsWith('/identity-provider/instances'))!
        .body!,
    );
    expect(created.config).toMatchObject({
      validateSignature: 'true',
      wantAssertionsSigned: 'true',
      signingCertificate: 'MIIB',
    });
    expect(admin.serviceProviderEndpoints('sso-abcd1234').acsUrl).toBe(
      'https://id.example/realms/sep/broker/sso-abcd1234/endpoint',
    );
    await expect(admin.logoutUser('../../admin')).rejects.toThrow('invalid identifier');
  });
});
