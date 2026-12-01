import { describe, expect, it } from 'vitest';
import { bytesToBase64, findFiles, fuzzyMatch, joinRepoPath, patchBranchName, textToBase64 } from './files';

describe('fuzzyMatch / findFiles', () => {
  const paths = [
    'README.md',
    'rules/credential-access/lsass-memory-access.xql.yml',
    'rules/execution/encoded-powershell.sigma.yml',
    'rules/initial-access/office-spawns-shell.xql.yml',
  ];

  it('matches subsequences case-insensitively', () => {
    expect(fuzzyMatch('rules/execution/encoded-powershell.sigma.yml', 'PWSH')).not.toBeNull();
    expect(fuzzyMatch('README.md', 'xyz')).toBeNull();
  });

  it('ranks file-name matches first', () => {
    expect(findFiles(paths, 'lsass')[0]?.path).toBe('rules/credential-access/lsass-memory-access.xql.yml');
    expect(findFiles(paths, 'office')[0]?.path).toBe('rules/initial-access/office-spawns-shell.xql.yml');
  });

  it('returns every path for an empty query', () => {
    expect(findFiles(paths, '  ')).toHaveLength(4);
  });
});

describe('base64', () => {
  it('encodes UTF-8 text and large byte arrays', () => {
    expect(textToBase64('ə ü')).toBe(btoa(String.fromCharCode(...new TextEncoder().encode('ə ü'))));
    const big = new Uint8Array(100_000).fill(65);
    expect(atob(bytesToBase64(big))).toHaveLength(100_000);
  });
});

describe('joinRepoPath', () => {
  it('joins and validates', () => {
    expect(joinRepoPath('rules', 'windows/new.yml')).toBe('rules/windows/new.yml');
    expect(joinRepoPath('', 'a.yml')).toBe('a.yml');
    expect(joinRepoPath('rules', '../x')).toBeNull();
    expect(joinRepoPath('', '/etc/passwd')).toBeNull();
  });
});

describe('patchBranchName', () => {
  it('picks the first free name', () => {
    expect(patchBranchName('demo', ['demo-patch-1'])).toBe('demo-patch-2');
  });
});
