import { z } from 'zod';
import {
  ConfigValidationError,
  booleanFromString,
  databaseUrlWithPool,
  commonEnvShape,
  databaseEnvShape,
  parseEnv,
  redisEnvShape,
  requireInProduction,
  requireTransportSecurity,
  toRedisConnection,
} from './index';

const schema = z
  .object({ ...commonEnvShape, ...databaseEnvShape, ...redisEnvShape })
  .superRefine(requireInProduction(['REDIS_PASSWORD']));

const validEnv = {
  DATABASE_URL: 'postgresql://user:pw@localhost:5432/db',
  REDIS_HOST: 'localhost',
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const config = parseEnv(schema, validEnv);
    expect(config.NODE_ENV).toBe('development');
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.REDIS_PORT).toBe(6379);
    expect(config.REDIS_TLS).toBe(false);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('treats empty strings as unset', () => {
    const config = parseEnv(schema, { ...validEnv, LOG_LEVEL: '', REDIS_PORT: '' });
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.REDIS_PORT).toBe(6379);
  });

  it('reports invalid variables without echoing their values', () => {
    const secret = 'mysql://root:SuperSecretValue@host/db';
    let caught: unknown;
    try {
      parseEnv(schema, { ...validEnv, DATABASE_URL: secret });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigValidationError);
    const message = (caught as Error).message;
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('SuperSecretValue');
  });

  it('rejects out-of-range ports', () => {
    expect(() => parseEnv(schema, { ...validEnv, REDIS_PORT: '70000' })).toThrow(
      ConfigValidationError,
    );
  });

  it('enforces production-only requirements', () => {
    expect(() => parseEnv(schema, { ...validEnv, NODE_ENV: 'production' })).toThrow(
      /REDIS_PASSWORD: is required in production/,
    );
    expect(
      parseEnv(schema, { ...validEnv, NODE_ENV: 'production', REDIS_PASSWORD: 'x' }).NODE_ENV,
    ).toBe('production');
  });
});

describe('booleanFromString', () => {
  const flag = z.object({ FLAG: booleanFromString(false) });
  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
  ])('parses %s', (input, expected) => {
    expect(parseEnv(flag, { FLAG: input }).FLAG).toBe(expected);
  });

  it('rejects ambiguous values instead of coercing them to true', () => {
    expect(() => parseEnv(flag, { FLAG: 'yes' })).toThrow(ConfigValidationError);
  });
});

describe('toRedisConnection', () => {
  it('omits password and tls when not configured', () => {
    const config = parseEnv(schema, validEnv);
    expect(toRedisConnection(config)).toEqual({ host: 'localhost', port: 6379, db: 0 });
  });

  it('includes password and tls when configured', () => {
    const config = parseEnv(schema, { ...validEnv, REDIS_PASSWORD: 'pw', REDIS_TLS: 'true' });
    expect(toRedisConnection(config)).toEqual({
      host: 'localhost',
      port: 6379,
      db: 0,
      password: 'pw',
      tls: {},
    });
  });
});

describe('requireTransportSecurity', () => {
  const secured = z
    .object({ ...commonEnvShape, ...databaseEnvShape, ...redisEnvShape })
    .superRefine(requireTransportSecurity);
  const prod = { ...validEnv, NODE_ENV: 'production' };

  it('rejects plaintext PostgreSQL and Redis in production', () => {
    expect(() => parseEnv(secured, prod)).toThrow(
      /DATABASE_URL: must use sslmode[\s\S]*REDIS_TLS: must be true/,
    );
    expect(() =>
      parseEnv(secured, {
        ...prod,
        DATABASE_URL: `${validEnv.DATABASE_URL}?sslmode=prefer`,
        REDIS_TLS: 'true',
      }),
    ).toThrow(ConfigValidationError);
  });

  it('accepts encrypted transport, development, or an explicit opt-out', () => {
    expect(() =>
      parseEnv(secured, {
        ...prod,
        DATABASE_URL: `${validEnv.DATABASE_URL}?schema=public&sslmode=verify-full`,
        REDIS_TLS: 'true',
      }),
    ).not.toThrow();
    expect(() => parseEnv(secured, validEnv)).not.toThrow();
    expect(() =>
      parseEnv(secured, { ...prod, ALLOW_INSECURE_INTERNAL_TRANSPORT: 'true' }),
    ).not.toThrow();
  });
});

describe('databaseUrlWithPool', () => {
  it('appends connection_limit only when configured and not already present', () => {
    const url = validEnv.DATABASE_URL;
    expect(databaseUrlWithPool({ DATABASE_URL: url, DATABASE_POOL_SIZE: 0 })).toBe(url);
    expect(databaseUrlWithPool({ DATABASE_URL: url, DATABASE_POOL_SIZE: 20 })).toBe(
      `${url}?connection_limit=20`,
    );
    expect(
      databaseUrlWithPool({ DATABASE_URL: `${url}?sslmode=require`, DATABASE_POOL_SIZE: 5 }),
    ).toBe(`${url}?sslmode=require&connection_limit=5`);
    expect(
      databaseUrlWithPool({ DATABASE_URL: `${url}?connection_limit=3`, DATABASE_POOL_SIZE: 5 }),
    ).toBe(`${url}?connection_limit=3`);
  });
});
