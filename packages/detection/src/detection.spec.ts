import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildCatalog,
  isRuleFileCandidate,
  parseRuleFile,
  sepDetectionJsonSchema,
  type AttackCatalogData,
} from './index';

const catalog = buildCatalog(
  JSON.parse(
    readFileSync(join(__dirname, '../../../database/seeds/mitre/enterprise-attack.json'), 'utf8'),
  ) as AttackCatalogData,
);

const SEP_RULE = `schema: sep.detection/v1
id: 6c3a9a1e-0f5e-4a0e-9a57-5b2b6f0d2a11
name: LSASS memory access by unusual process
description: Detects handle requests to lsass.exe
author: SOC
severity: high
status: stable
query:
  language: xql
  dialect: cortex-xsiam:xql
  text: |
    dataset = xdr_data
    | filter event_type = ENUM.PROCESS and action_process_image_name = "lsass.exe"
platforms: [cortex-xsiam]
mitre:
  techniques: [T1003.001]
telemetry: [process_access]
data_sources: [Cortex XDR Agent]
false_positives: [EDR scanners]
references: [https://attack.mitre.org/techniques/T1003/001/]
tags: [credential-access]
`;

const SIGMA_RULE = `title: Suspicious Encoded PowerShell
id: 3b6ab547-8ec2-4991-b9d2-2b06702a48d7
status: test
description: Detects encoded PowerShell command lines
author: Sigma community
level: high
tags:
  - attack.execution
  - attack.t1059.001
  - attack.g0016
  - cve.2021-1234
logsource:
  product: windows
  category: process_creation
detection:
  selection:
    CommandLine|contains: ' -enc '
  condition: selection
falsepositives:
  - Admin scripts
`;

describe('parseRuleFile — sep.detection/v1', () => {
  it('parses, normalises and derives tactics from techniques', () => {
    const result = parseRuleFile(SEP_RULE, catalog);
    expect(result.kind).toBe('rule');
    if (result.kind !== 'rule') return;
    expect(result.validationStatus).toBe('VALID');
    expect(result.rule).toMatchObject({
      uid: '6c3a9a1e-0f5e-4a0e-9a57-5b2b6f0d2a11',
      format: 'sep.detection/v1',
      severity: 'high',
      query: { language: 'xql', dialect: 'cortex-xsiam:xql' },
      techniques: ['T1003.001'],
      tactics: ['TA0006'],
      telemetry: ['process_access'],
    });
    expect(result.rule.query.text).toContain('dataset = xdr_data');
  });

  it('reports schema errors with field paths', () => {
    const result = parseRuleFile(
      SEP_RULE.replace('severity: high', 'severity: extreme').replace(
        'language: xql',
        'language: cobol',
      ),
      catalog,
    );
    expect(result.kind).toBe('invalid');
    if (result.kind !== 'invalid') return;
    expect(result.issues.map((i) => i.field)).toEqual(
      expect.arrayContaining(['severity', 'query.language']),
    );
  });

  it('rejects unknown fields (strict schema)', () => {
    const result = parseRuleFile(`${SEP_RULE}evil: true\n`, catalog);
    expect(result.kind).toBe('invalid');
  });

  it('warns about unknown techniques and tactic mismatches', () => {
    const result = parseRuleFile(
      SEP_RULE.replace(
        'techniques: [T1003.001]',
        'techniques: [T1003.001, T9999]\n  tactics: [TA0002]',
      ),
      catalog,
    );
    expect(result.kind).toBe('rule');
    if (result.kind !== 'rule') return;
    expect(result.validationStatus).toBe('WARNING');
    expect(result.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['mitre.unknown_technique', 'mitre.tactic_mismatch']),
    );
    expect(result.rule.techniques).toEqual(['T1003.001']);
  });

  it('rejects unsupported schema versions', () => {
    const result = parseRuleFile(SEP_RULE.replace('sep.detection/v1', 'sep.detection/v9'), catalog);
    expect(result.kind).toBe('invalid');
  });
});

describe('parseRuleFile — Sigma', () => {
  it('maps Sigma metadata and ATT&CK tags', () => {
    const result = parseRuleFile(SIGMA_RULE, catalog);
    expect(result.kind).toBe('rule');
    if (result.kind !== 'rule') return;
    expect(result.rule).toMatchObject({
      uid: '3b6ab547-8ec2-4991-b9d2-2b06702a48d7',
      format: 'sigma',
      name: 'Suspicious Encoded PowerShell',
      severity: 'high',
      status: 'test',
      query: { language: 'sigma', dialect: 'sigma:sigma' },
      techniques: ['T1059.001'],
      tactics: ['TA0002'],
      telemetry: ['process_creation'],
      dataSources: ['windows'],
      falsePositives: ['Admin scripts'],
      tags: ['attack.g0016', 'cve.2021-1234'],
    });
    expect(result.rule.query.text).toBe(SIGMA_RULE);
  });

  it('requires an id and a detection condition', () => {
    expect(parseRuleFile(SIGMA_RULE.replace(/^id: .*\n/m, ''), catalog).kind).toBe('invalid');
    expect(parseRuleFile(SIGMA_RULE.replace('  condition: selection\n', ''), catalog).kind).toBe(
      'invalid',
    );
  });
});

describe('parseRuleFile — safety and non-rules', () => {
  it('ignores YAML that is not a rule', () => {
    expect(parseRuleFile('name: ci\non: [push]\n', catalog).kind).toBe('not-a-rule');
    expect(parseRuleFile('- a\n- b\n', catalog).kind).toBe('not-a-rule');
    expect(parseRuleFile('', catalog).kind).toBe('not-a-rule');
  });

  it('rejects YAML syntax errors, duplicate keys and multi-document files', () => {
    expect(parseRuleFile('title: [unclosed', catalog).kind).toBe('invalid');
    expect(parseRuleFile('title: a\ntitle: b\n', catalog).kind).toBe('invalid');
    expect(parseRuleFile(`${SIGMA_RULE}---\n${SIGMA_RULE}`, catalog).kind).toBe('invalid');
  });

  it('caps alias expansion (billion laughs)', () => {
    const bomb = ['a: &a ["x","x","x","x","x","x","x","x","x","x"]']
      .concat(
        Array.from(
          { length: 9 },
          (_, i) =>
            `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(10)
              .fill(`*${String.fromCharCode(97 + i)}`)
              .join(',')}]`,
        ),
      )
      .join('\n');
    expect(parseRuleFile(bomb, catalog).kind).toBe('invalid');
  });

  it('does not execute custom tags', () => {
    expect(parseRuleFile('title: !!js/function "return 1"\n', catalog).kind).toBe('invalid');
  });

  it('rejects oversized files', () => {
    expect(parseRuleFile(`title: x\nd: "${'a'.repeat(300 * 1024)}"\n`, catalog).kind).toBe(
      'invalid',
    );
  });
});

describe('isRuleFileCandidate', () => {
  it.each([
    ['rules/windows/lsass.yml', 100, true],
    ['sigma/proc.yaml', 100, true],
    ['README.md', 100, false],
    ['.github/workflows/ci.yml', 100, false],
    ['rules/.hidden/x.yml', 100, false],
    ['rules/big.yml', 300 * 1024, false],
  ])('%s (%d bytes) -> %s', (path, size, expected) => {
    expect(isRuleFileCandidate(path, size)).toBe(expected);
  });
});

describe('JSON Schema', () => {
  it('the published schema file is in sync with the code', () => {
    const published = JSON.parse(
      readFileSync(join(__dirname, '../../../docs/detection/sep-detection-v1.schema.json'), 'utf8'),
    );
    const { $id: _id, title: _title, ...rest } = published;
    expect(rest).toEqual(JSON.parse(JSON.stringify(sepDetectionJsonSchema())));
  });

  it('is generated for editors and CI', () => {
    const schema = sepDetectionJsonSchema() as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(schema.required).toEqual(
      expect.arrayContaining(['schema', 'id', 'name', 'severity', 'query']),
    );
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining(['mitre', 'telemetry', 'data_sources']),
    );
  });
});

describe('querySyntaxIssues', () => {
  const { querySyntaxIssues, mergeIssues } = jest.requireActual(
    './query-syntax',
  ) as typeof import('./query-syntax');
  it('maps syntax errors to an invalid rule and unsupported constructs to a warning', () => {
    expect(querySyntaxIssues({ valid: true, diagnostics: [] })).toEqual([]);
    const syntax = querySyntaxIssues({
      valid: false,
      diagnostics: [
        {
          code: 'syntax.invalid',
          severity: 'error',
          message: 'Expected x',
          span: { start: 3, end: 4 },
        },
      ],
    });
    expect(syntax[0]).toMatchObject({ severity: 'error', code: 'query.syntax_invalid' });
    expect(mergeIssues([], syntax).status).toBe('INVALID');
    const unsupported = querySyntaxIssues({
      valid: false,
      diagnostics: [{ code: 'unsupported.kql.operator', severity: 'error', message: 'join' }],
    });
    expect(unsupported[0]).toMatchObject({
      severity: 'warning',
      code: 'query.unsupported_construct',
    });
    expect(mergeIssues([], unsupported).status).toBe('WARNING');
    const dialect = querySyntaxIssues({
      valid: false,
      diagnostics: [{ code: 'dialect.unsupported', severity: 'error', message: 'x' }],
    });
    expect(dialect[0]?.code).toBe('query.syntax_unchecked');
  });
});
