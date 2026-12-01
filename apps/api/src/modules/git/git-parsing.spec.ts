import { UnprocessableEntityException } from '@nestjs/common';
import { parseSshPublicKey } from './git-credentials.service';
import { parseBasicToken, parseGitRequest } from './git-gateway.service';
import { BRANCH_NAME_PATTERN, REPOSITORY_NAME_PATTERN } from './dto/git.dto';

const ED25519 =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl user@host';

describe('parseGitRequest', () => {
  it.each([
    [
      'GET',
      '/git/acme/repo.git/info/refs?service=git-upload-pack',
      { owner: 'acme', repo: 'repo', write: false },
    ],
    [
      'GET',
      '/git/acme/repo/info/refs?service=git-receive-pack',
      { owner: 'acme', repo: 'repo', write: true },
    ],
    [
      'POST',
      '/git/acme/my.repo.git/git-upload-pack',
      { owner: 'acme', repo: 'my.repo', write: false },
    ],
    ['POST', '/git/acme/repo.git/git-receive-pack', { owner: 'acme', repo: 'repo', write: true }],
  ])('accepts %s %s', (method, url, expected) => {
    expect(parseGitRequest(method, url)).toMatchObject(expected);
  });

  it.each([
    ['POST', '/git/acme/repo.git/info/refs?service=git-upload-pack'],
    ['GET', '/git/acme/repo.git/git-receive-pack'],
    ['GET', '/git/acme/repo.git/info/refs'],
    ['GET', '/git/acme/.git/info/refs?service=git-upload-pack'],
    ['GET', '/git/acme/repo.git/info/refs/../../x?service=git-upload-pack'],
    ['GET', '/git/acme/repo.git/objects/pack/x.pack'],
    ['GET', '/git/Acme/repo.git/info/refs?service=git-upload-pack'],
    ['GET', '/api/v1/version'],
  ])('rejects %s %s', (method, url) => {
    expect(parseGitRequest(method, url)).toBeNull();
  });
});

describe('parseBasicToken', () => {
  const basic = (v: string) => `Basic ${Buffer.from(v).toString('base64')}`;
  it('takes the password, or the username when the password is empty', () => {
    expect(parseBasicToken(basic('alice:sep_git_x'))).toBe('sep_git_x');
    expect(parseBasicToken(basic('sep_git_y:'))).toBe('sep_git_y');
  });
  it('rejects other schemes and malformed values', () => {
    expect(parseBasicToken('Bearer abc')).toBeNull();
    expect(parseBasicToken(undefined)).toBeNull();
    expect(parseBasicToken(basic('nocolon'))).toBeNull();
  });
});

describe('parseSshPublicKey', () => {
  it('normalises and fingerprints a valid key', () => {
    const key = parseSshPublicKey(ED25519);
    expect(key.type).toBe('ssh-ed25519');
    expect(key.normalized).toBe(ED25519.split(' ').slice(0, 2).join(' '));
    expect(key.fingerprint).toBe('SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU');
  });

  it.each([
    'not a key',
    'ssh-dss AAAAB3NzaC1kc3MAAACBA',
    // declared type does not match the blob
    'ssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl',
    'ssh-ed25519 AAAA\nssh-ed25519 AAAA',
  ])('rejects %p', (raw) => {
    expect(() => parseSshPublicKey(raw)).toThrow(UnprocessableEntityException);
  });
});

describe('name patterns', () => {
  it.each(['rules', 'Windows.Detections', 'a-b_c.d', 'x'.repeat(100)])(
    'accepts repository name %p',
    (n) => {
      expect(REPOSITORY_NAME_PATTERN.test(n)).toBe(true);
    },
  );
  it.each(['', '.hidden', 'repo.git', 'a/b', 'x'.repeat(101), 'spa ce'])(
    'rejects repository name %p',
    (n) => {
      expect(REPOSITORY_NAME_PATTERN.test(n)).toBe(false);
    },
  );
  it.each(['main', 'feature/new-rule', 'release-1.2'])('accepts branch %p', (b) => {
    expect(BRANCH_NAME_PATTERN.test(b)).toBe(true);
  });
  it.each(['-x', '/x', 'a//b', 'a..b', 'x.lock', 'x/', 'a@{b', 'a/.b'])(
    'rejects branch %p',
    (b) => {
      expect(BRANCH_NAME_PATTERN.test(b)).toBe(false);
    },
  );
});
