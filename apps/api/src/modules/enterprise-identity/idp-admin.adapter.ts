import { Logger } from '@nestjs/common';

/**
 * Administration of the identity provider for enterprise identity features
 * (ADR-0018): brokered SAML providers, SCIM-provisioned users and sessions.
 * Provider-independent interface; Keycloak is the first implementation.
 */
export interface SamlProviderConfig {
  alias: string;
  displayName: string;
  idpEntityId: string;
  ssoUrl: string;
  signingCertificate: string;
  nameIdFormat: string;
  enabled: boolean;
}

export interface IdpUserInput {
  username: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
}

export interface IdpSession {
  id: string;
  ipAddress: string | null;
  startedAt: string | null;
  lastAccessAt: string | null;
}

export interface IdentityProviderAdmin {
  readonly enabled: boolean;
  upsertSamlProvider(config: SamlProviderConfig): Promise<void>;
  getSamlProvider(
    alias: string,
  ): Promise<{ alias: string; enabled: boolean; config: Record<string, string> } | null>;
  deleteProvider(alias: string): Promise<void>;
  /** Service-provider endpoints the customer configures in their SAML IdP. */
  serviceProviderEndpoints(alias: string): {
    acsUrl: string;
    spEntityId: string;
    metadataUrl: string;
  };
  findUser(
    username: string,
  ): Promise<{ id: string; enabled: boolean; federatedAliases: string[] } | null>;
  createUser(input: IdpUserInput): Promise<string>;
  updateUser(id: string, input: Partial<IdpUserInput>): Promise<void>;
  linkFederatedIdentity(
    id: string,
    alias: string,
    externalUserId: string,
    externalUserName: string,
  ): Promise<void>;
  logoutUser(id: string): Promise<void>;
  listSessions(id: string): Promise<IdpSession[]>;
}

export const IDENTITY_PROVIDER_ADMIN = Symbol('IDENTITY_PROVIDER_ADMIN');

export class IdpAdminUnavailableError extends Error {
  constructor(message = 'Identity provider administration is not configured') {
    super(message);
    this.name = 'IdpAdminUnavailableError';
  }
}

export class IdpAdminRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'IdpAdminRequestError';
  }
}

/** Used when IDP_ADMIN_URL is not configured: enterprise identity features answer 503. */
export class DisabledIdentityProviderAdmin implements IdentityProviderAdmin {
  readonly enabled = false;
  private fail(): never {
    throw new IdpAdminUnavailableError();
  }
  upsertSamlProvider = async () => this.fail();
  getSamlProvider = async () => this.fail();
  deleteProvider = async () => this.fail();
  serviceProviderEndpoints = () => this.fail();
  findUser = async () => this.fail();
  createUser = async () => this.fail();
  updateUser = async () => this.fail();
  linkFederatedIdentity = async () => this.fail();
  logoutUser = async () => this.fail();
  listSessions = async () => this.fail();
}

export interface KeycloakAdminOptions {
  baseUrl: string;
  realm: string;
  authRealm: string;
  clientId: string;
  clientSecret?: string;
  username?: string;
  password?: string;
  /** Public issuer of the realm (broker endpoints are derived from it). */
  publicIssuer: string;
  timeoutMs?: number;
}

const SEGMENT_RE = /^[A-Za-z0-9._@-]{1,255}$/;
function seg(value: string): string {
  if (!SEGMENT_RE.test(value)) throw new IdpAdminRequestError(400, 'invalid identifier');
  return encodeURIComponent(value);
}

/** Keycloak admin REST API implementation. */
export class KeycloakIdentityProviderAdmin implements IdentityProviderAdmin {
  readonly enabled = true;
  private readonly logger = new Logger(KeycloakIdentityProviderAdmin.name);
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly options: KeycloakAdminOptions,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private get base() {
    return `${this.options.baseUrl.replace(/\/$/, '')}/admin/realms/${seg(this.options.realm)}`;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 10_000) return this.token.value;
    const form = new URLSearchParams({ client_id: this.options.clientId });
    if (this.options.clientSecret) {
      form.set('grant_type', 'client_credentials');
      form.set('client_secret', this.options.clientSecret);
    } else {
      form.set('grant_type', 'password');
      form.set('username', this.options.username ?? '');
      form.set('password', this.options.password ?? '');
    }
    const res = await this.fetchImpl(
      `${this.options.baseUrl.replace(/\/$/, '')}/realms/${seg(this.options.authRealm)}/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      },
    );
    if (!res.ok)
      throw new IdpAdminRequestError(res.status, 'identity provider admin authentication failed');
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
    });
    if (res.status === 401) this.token = null;
    return res;
  }

  private async expect(res: Response, ok: number[], what: string): Promise<void> {
    if (!ok.includes(res.status)) {
      this.logger.warn(
        { status: res.status, operation: what },
        'identity provider admin call failed',
      );
      throw new IdpAdminRequestError(res.status, `${what} failed (${res.status})`);
    }
  }

  async upsertSamlProvider(config: SamlProviderConfig): Promise<void> {
    const sp = this.serviceProviderEndpoints(config.alias);
    const representation = {
      alias: config.alias,
      displayName: config.displayName,
      providerId: 'saml',
      enabled: config.enabled,
      trustEmail: false,
      storeToken: false,
      linkOnly: false,
      firstBrokerLoginFlowAlias: 'first broker login',
      config: {
        idpEntityId: config.idpEntityId,
        entityId: sp.spEntityId,
        singleSignOnServiceUrl: config.ssoUrl,
        signingCertificate: config.signingCertificate
          .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
          .replace(/\s+/g, ''),
        validateSignature: 'true',
        wantAssertionsSigned: 'true',
        wantAuthnRequestsSigned: 'false',
        nameIDPolicyFormat: config.nameIdFormat,
        principalType: 'SUBJECT',
        postBindingResponse: 'true',
        postBindingAuthnRequest: 'true',
        syncMode: 'IMPORT',
      },
    };
    const existing = await this.call('GET', `/identity-provider/instances/${seg(config.alias)}`);
    if (existing.status === 200) {
      await this.expect(
        await this.call('PUT', `/identity-provider/instances/${seg(config.alias)}`, representation),
        [204],
        'update identity provider',
      );
      return;
    }
    await this.expect(
      await this.call('POST', '/identity-provider/instances', representation),
      [201],
      'create identity provider',
    );
  }

  async getSamlProvider(alias: string) {
    const res = await this.call('GET', `/identity-provider/instances/${seg(alias)}`);
    if (res.status === 404) return null;
    await this.expect(res, [200], 'read identity provider');
    const body = (await res.json()) as {
      alias: string;
      enabled: boolean;
      config: Record<string, string>;
    };
    return { alias: body.alias, enabled: body.enabled, config: body.config };
  }

  async deleteProvider(alias: string): Promise<void> {
    const res = await this.call('DELETE', `/identity-provider/instances/${seg(alias)}`);
    await this.expect(res, [204, 404], 'delete identity provider');
  }

  serviceProviderEndpoints(alias: string) {
    const issuer = this.options.publicIssuer.replace(/\/$/, '');
    return {
      acsUrl: `${issuer}/broker/${seg(alias)}/endpoint`,
      spEntityId: issuer,
      metadataUrl: `${issuer}/broker/${seg(alias)}/endpoint/descriptor`,
    };
  }

  async findUser(username: string) {
    const res = await this.call(
      'GET',
      `/users?exact=true&username=${encodeURIComponent(username)}`,
    );
    await this.expect(res, [200], 'find user');
    const users = (await res.json()) as Array<{ id: string; username: string; enabled: boolean }>;
    const user = users.find((u) => u.username === username.toLowerCase());
    if (!user) return null;
    const links = await this.call('GET', `/users/${seg(user.id)}/federated-identity`);
    await this.expect(links, [200], 'read federated identities');
    const aliases = ((await links.json()) as Array<{ identityProvider: string }>).map(
      (l) => l.identityProvider,
    );
    return { id: user.id, enabled: user.enabled, federatedAliases: aliases };
  }

  async createUser(input: IdpUserInput): Promise<string> {
    const res = await this.call('POST', '/users', {
      username: input.username,
      email: input.email ?? undefined,
      emailVerified: false,
      firstName: input.firstName ?? undefined,
      lastName: input.lastName ?? undefined,
      enabled: input.enabled,
    });
    if (res.status === 409)
      throw new IdpAdminRequestError(409, 'user exists in the identity provider');
    await this.expect(res, [201], 'create user');
    const id = res.headers.get('location')?.split('/').pop();
    if (!id) throw new IdpAdminRequestError(502, 'identity provider returned no user id');
    return id;
  }

  async updateUser(id: string, input: Partial<IdpUserInput>): Promise<void> {
    const body: Record<string, unknown> = {};
    if (input.email !== undefined) body.email = input.email ?? '';
    if (input.firstName !== undefined) body.firstName = input.firstName ?? '';
    if (input.lastName !== undefined) body.lastName = input.lastName ?? '';
    if (input.enabled !== undefined) body.enabled = input.enabled;
    await this.expect(await this.call('PUT', `/users/${seg(id)}`, body), [204], 'update user');
  }

  async linkFederatedIdentity(
    id: string,
    alias: string,
    externalUserId: string,
    externalUserName: string,
  ): Promise<void> {
    const res = await this.call('POST', `/users/${seg(id)}/federated-identity/${seg(alias)}`, {
      identityProvider: alias,
      userId: externalUserId,
      userName: externalUserName,
    });
    await this.expect(res, [204, 409], 'link federated identity');
  }

  async logoutUser(id: string): Promise<void> {
    await this.expect(await this.call('POST', `/users/${seg(id)}/logout`), [204], 'log out user');
  }

  async listSessions(id: string): Promise<IdpSession[]> {
    const res = await this.call('GET', `/users/${seg(id)}/sessions`);
    await this.expect(res, [200], 'list sessions');
    const sessions = (await res.json()) as Array<{
      id: string;
      ipAddress?: string;
      start?: number;
      lastAccess?: number;
    }>;
    return sessions.slice(0, 100).map((s) => ({
      id: s.id,
      ipAddress: s.ipAddress ?? null,
      startedAt: s.start ? new Date(s.start).toISOString() : null,
      lastAccessAt: s.lastAccess ? new Date(s.lastAccess).toISOString() : null,
    }));
  }
}
