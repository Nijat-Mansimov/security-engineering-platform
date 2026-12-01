import { extractSchemaFields, toConfigObject, validateSchemaConfig } from './schema-form';
import type { ProviderConfigSchema } from '@/lib/api/types';

const schema: ProviderConfigSchema = {
  type: 'object',
  required: ['baseUrl'],
  properties: {
    baseUrl: { type: 'string', format: 'uri', maxLength: 2048 },
    app: { type: 'string', default: 'search', pattern: '^[A-Za-z0-9_-]+$' },
    verifyTls: { type: 'boolean', default: true },
    timeoutSeconds: { type: 'integer' },
  },
};

describe('schema form', () => {
  it('derives typed fields', () => {
    const fields = extractSchemaFields(schema);
    expect(fields.map((f) => [f.key, f.type, f.required])).toEqual([
      ['baseUrl', 'string', true],
      ['app', 'string', false],
      ['verifyTls', 'boolean', false],
      ['timeoutSeconds', 'number', false],
    ]);
  });
  it('validates required, URL and pattern', () => {
    expect(validateSchemaConfig(schema, { baseUrl: '' }).baseUrl).toMatch(/required/);
    expect(validateSchemaConfig(schema, { baseUrl: 'ftp://x' }).baseUrl).toMatch(/http/);
    expect(validateSchemaConfig(schema, { baseUrl: 'https://splunk:8089', app: '../etc' }).app).toMatch(
      /format/,
    );
    expect(validateSchemaConfig(schema, { baseUrl: 'https://splunk:8089', app: 'search' })).toEqual({});
  });
  it('builds a typed config without empty optionals', () => {
    expect(
      toConfigObject(schema, { baseUrl: 'https://s', app: '', verifyTls: 'false', timeoutSeconds: '30' }),
    ).toEqual({
      baseUrl: 'https://s',
      verifyTls: false,
      timeoutSeconds: 30,
    });
  });
});
