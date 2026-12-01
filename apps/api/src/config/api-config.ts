import { z } from 'zod';
import {
  booleanFromString,
  commonEnvShape,
  databaseEnvShape,
  portNumber,
  redisEnvShape,
  credentialKeyEnvShape,
  requireCredentialKeys,
  requireTransportSecurity,
  requireInProduction,
} from '@sep/configuration';

export const apiConfigSchema = z
  .object({
    ...commonEnvShape,
    ...databaseEnvShape,
    ...redisEnvShape,
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: portNumber(3000),
    /** Only enable behind a trusted reverse proxy that sets X-Forwarded-*. */
    TRUST_PROXY: booleanFromString(false),
    /** Serve HTTPS directly (PEM files). Usually TLS ends at the load balancer instead. */
    TLS_CERT_FILE: z.string().min(1).optional(),
    TLS_KEY_FILE: z.string().min(1).optional(),
    BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(10 * 1024 * 1024)
      .default(1024 * 1024),
    SWAGGER_ENABLED: booleanFromString(false),
    /** Operational diagnostics endpoints (queue round-trip). Off by default. */
    DIAGNOSTICS_ENABLED: booleanFromString(false),
    DIAGNOSTICS_TOKEN: z.string().min(32, 'must be at least 32 characters').optional(),

    // --- Identity (OIDC resource server, ADR-0010) ---
    /** Exact `iss` value of accepted access tokens. */
    OIDC_ISSUER: z.url({ protocol: /^https?$/ }),
    /** Required `aud` value of accepted access tokens (the API's audience). */
    OIDC_AUDIENCE: z.string().min(1).max(255),
    /** Optional explicit JWKS URL; otherwise discovered from the issuer. */
    OIDC_JWKS_URI: z.url({ protocol: /^https?$/ }).optional(),
    OIDC_ALGORITHMS: z
      .string()
      .default('RS256,PS256,ES256')
      .transform((value) => value.split(',').map((alg) => alg.trim()))
      .pipe(
        z
          .array(
            z.enum([
              'RS256',
              'RS384',
              'RS512',
              'PS256',
              'PS384',
              'PS512',
              'ES256',
              'ES384',
              'EdDSA',
            ]),
          )
          .min(1),
      ),
    OIDC_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(300).default(30),

    // --- Abuse protection ---
    RATE_LIMIT_ENABLED: booleanFromString(true),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).max(100_000).default(300),
    RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
    // --- Git hosting (Forgejo, ADR-0012) ---
    /** Internal base URL of the shared Forgejo instance (never exposed to users). */
    FORGEJO_URL: z.url({ protocol: /^https?$/ }),
    FORGEJO_ADMIN_USERNAME: z.string().min(1).max(40).default('sep-platform'),
    FORGEJO_ADMIN_TOKEN: z.string().min(20).optional(),
    FORGEJO_ADMIN_PASSWORD: z.string().min(16).optional(),
    /** Master secret from which per-tenant webhook secrets are derived. */
    FORGEJO_WEBHOOK_SECRET: z.string().min(32),
    /** URL Forgejo uses to reach this API (webhook target). */
    PLATFORM_INTERNAL_URL: z.url({ protocol: /^https?$/ }).default('http://api:3000'),
    /** Public base URL of the API (SCIM base URL shown to customers). */
    PLATFORM_PUBLIC_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:13000'),
    /** Public base URL of the git gateway, used in clone URLs. */
    GIT_HTTP_PUBLIC_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:13000/git'),
    GIT_SSH_HOST: z.string().min(1).default('localhost'),
    GIT_SSH_PORT: portNumber(12222),
    /** 32-byte hex key encrypting platform-held secrets (Forgejo user tokens). */
    SECRETS_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'must be 64 hex characters'),

    // --- Search (OpenSearch, ADR-0013) ---
    OPENSEARCH_URL: z.url({ protocol: /^https?$/ }),
    OPENSEARCH_USERNAME: z.string().min(1),
    OPENSEARCH_PASSWORD: z.string().min(8),
    /** Max rule files validated synchronously per ref (PR review endpoint). */
    DETECTION_VALIDATE_MAX_FILES: z.coerce.number().int().min(1).max(5000).default(500),

    // --- Query converter (ADR-0014) ---
    CONVERTER_URL: z.url({ protocol: /^https?$/ }).default('http://converter:8000'),
    /** HMAC secret shared with the converter service. */
    CONVERTER_SERVICE_SECRET: z.string().min(32, 'must be at least 32 characters'),
    CONVERTER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),

    // --- Integrations, connectors, webhooks (ADR-0015, ADR-0016) ---
    ...credentialKeyEnvShape,
    /** Allow plain-HTTP integration and webhook URLs (local development only). */
    OUTBOUND_ALLOW_HTTP: booleanFromString(false),
    /** Host names that may resolve to private addresses (local development/tests only). */
    OUTBOUND_ALLOWED_PRIVATE_HOSTS: z.string().max(2000).default(''),
    CONNECTOR_ENROLLMENT_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .max(24 * 60)
      .default(60),
    /** Public URL of the connector gateway, shown in enrollment instructions. */
    CONNECTOR_GATEWAY_PUBLIC_URL: z.url({ protocol: /^https$/ }).default('https://localhost:18443'),

    // --- Commercial layer (ADR-0017) ---
    /** Plan keys new workspaces start on (plan data decides trial length). */
    DEFAULT_PLAN_INDIVIDUAL: z
      .string()
      .regex(/^[a-z][a-z0-9-]{1,63}$/)
      .default('community'),
    DEFAULT_PLAN_TEAM: z
      .string()
      .regex(/^[a-z][a-z0-9-]{1,63}$/)
      .default('team'),
    /** Payment provider module: manual (contract/invoice) or signed-webhook (billing bridge). */
    BILLING_PROVIDER: z.enum(['manual', 'signed-webhook']).default('manual'),
    BILLING_WEBHOOK_SECRET: z.string().min(32).optional(),
    BILLING_CHECKOUT_URL_TEMPLATE: z.url({ protocol: /^https$/ }).optional(),

    // --- Identity provider administration (SSO, SCIM, sessions; ADR-0018) ---
    /** Admin API base URL of the IdP (Keycloak: http://keycloak:8080). Unset = enterprise identity features off. */
    IDP_ADMIN_URL: z.url({ protocol: /^https?$/ }).optional(),
    IDP_ADMIN_REALM: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .default('sep'),
    IDP_ADMIN_AUTH_REALM: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .default('master'),
    IDP_ADMIN_CLIENT_ID: z.string().min(1).max(100).default('admin-cli'),
    IDP_ADMIN_CLIENT_SECRET: z.string().min(16).optional(),
    /** Local development only: admin user password grant instead of client credentials. */
    IDP_ADMIN_USERNAME: z.string().min(1).max(100).optional(),
    IDP_ADMIN_PASSWORD: z.string().min(8).optional(),

    // --- Observability (ADR-0020) ---
    /** Internal Prometheus listener (0 = off). Never expose it publicly. */
    METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(0),
    METRICS_SERVICE_NAME: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .default('sep-api'),

    /** Upper bound of team workspaces one user may create (until entitlements, Phase 6). */
    TENANT_CREATION_LIMIT_PER_USER: z.coerce.number().int().min(0).max(1000).default(10),
  })
  .superRefine(requireInProduction(['REDIS_PASSWORD']))
  .superRefine(requireTransportSecurity)
  .superRefine(requireCredentialKeys)
  .superRefine((config, ctx) => {
    if (!!config.TLS_CERT_FILE !== !!config.TLS_KEY_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['TLS_KEY_FILE'],
        message: 'TLS_CERT_FILE and TLS_KEY_FILE go together',
      });
    }
  })
  .superRefine((config, ctx) => {
    if (!config.FORGEJO_ADMIN_TOKEN && !config.FORGEJO_ADMIN_PASSWORD) {
      ctx.addIssue({
        code: 'custom',
        path: ['FORGEJO_ADMIN_TOKEN'],
        message: 'FORGEJO_ADMIN_TOKEN or FORGEJO_ADMIN_PASSWORD is required',
      });
    }
  })
  .superRefine((config, ctx) => {
    if (config.NODE_ENV !== 'production') return;
    for (const key of ['OIDC_ISSUER', 'OIDC_JWKS_URI'] as const) {
      const value = config[key];
      if (value && !value.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'must use https in production' });
      }
    }
  })
  .superRefine((config, ctx) => {
    if (config.NODE_ENV !== 'production') return;
    if (config.OUTBOUND_ALLOW_HTTP) {
      ctx.addIssue({
        code: 'custom',
        path: ['OUTBOUND_ALLOW_HTTP'],
        message: 'must be false in production',
      });
    }
    if (config.OUTBOUND_ALLOWED_PRIVATE_HOSTS.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['OUTBOUND_ALLOWED_PRIVATE_HOSTS'],
        message: 'must be empty in production',
      });
    }
  })
  .superRefine((config, ctx) => {
    if (config.BILLING_PROVIDER === 'signed-webhook') {
      if (!config.BILLING_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['BILLING_WEBHOOK_SECRET'],
          message: 'is required for signed-webhook billing',
        });
      }
      if (!config.BILLING_CHECKOUT_URL_TEMPLATE) {
        ctx.addIssue({
          code: 'custom',
          path: ['BILLING_CHECKOUT_URL_TEMPLATE'],
          message: 'is required for signed-webhook billing',
        });
      }
    }
    if (
      config.IDP_ADMIN_URL &&
      !config.IDP_ADMIN_CLIENT_SECRET &&
      !(config.IDP_ADMIN_USERNAME && config.IDP_ADMIN_PASSWORD)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['IDP_ADMIN_CLIENT_SECRET'],
        message:
          'IDP_ADMIN_CLIENT_SECRET or IDP_ADMIN_USERNAME/IDP_ADMIN_PASSWORD is required with IDP_ADMIN_URL',
      });
    }
    if (config.NODE_ENV === 'production' && config.IDP_ADMIN_PASSWORD) {
      ctx.addIssue({
        code: 'custom',
        path: ['IDP_ADMIN_PASSWORD'],
        message: 'use client credentials in production',
      });
    }
  })
  .superRefine((config, ctx) => {
    if (config.DIAGNOSTICS_ENABLED && !config.DIAGNOSTICS_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['DIAGNOSTICS_TOKEN'],
        message: 'is required when DIAGNOSTICS_ENABLED=true',
      });
    }
  });

export type ApiConfig = z.output<typeof apiConfigSchema>;

export const API_CONFIG = Symbol('API_CONFIG');
