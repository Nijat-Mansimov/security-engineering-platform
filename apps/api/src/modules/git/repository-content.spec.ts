import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ForgejoApiError } from '@sep/forgejo';
import type { AuthorizationContext } from '../../common/auth/principal';
import { REPO_PATH_PATTERN } from './dto/git.dto';
import {
  BLOB_DISPLAY_LIMIT,
  COMMIT_FILES_LIMIT,
  diffStats,
  isBinary,
  RepositoryContentService,
} from './repository-content.service';

const repository = {
  id: 'r1',
  forgejoOwner: 'acme',
  forgejoName: 'rules',
  defaultBranch: 'main',
  gitInstanceId: null,
};
const authz = { tenantId: 't1', repositoryId: 'r1' } as unknown as AuthorizationContext;

function service(client: Record<string, jest.Mock>) {
  const db = { tenant: jest.fn().mockResolvedValue(repository) };
  const git = { instance: jest.fn().mockResolvedValue({ client }) };
  const users = { resolver: jest.fn().mockResolvedValue(() => ({ id: 'u1', username: 'demo' })) };
  return new RepositoryContentService(db as never, git as never, users as never, {} as never);
}

const commit = (message: string) => ({
  sha: 'abc',
  commit: {
    message,
    author: { name: 'Demo', email: 'd@example.test', date: '2026-11-23T00:00:00Z' },
  },
  author: null,
  parents: [{ sha: 'p1' }],
});

describe('REPO_PATH_PATTERN', () => {
  it.each(['', 'README.md', 'rules/credential-access', 'a/b c/d.yml', '.github/x'])(
    'accepts %p',
    (path) => expect(REPO_PATH_PATTERN.test(path)).toBe(true),
  );
  it.each(['/etc/passwd', '../x', 'a/../b', 'a/..', 'a\\b', 'a\0b'])('rejects %p', (path) =>
    expect(REPO_PATH_PATTERN.test(path)).toBe(false),
  );
});

describe('isBinary', () => {
  it('detects NUL bytes', () => {
    expect(isBinary(Buffer.from('plain text\n'))).toBe(false);
    expect(isBinary(Buffer.from([0x89, 0x50, 0x00, 0x47]))).toBe(true);
  });
});

describe('RepositoryContentService', () => {
  it('lists a directory with directories first and last-commit messages', async () => {
    const client = {
      getContents: jest.fn().mockResolvedValue([
        {
          name: 'README.md',
          path: 'README.md',
          type: 'file',
          size: 10,
          sha: 's1',
          last_commit_sha: 'c1',
          last_commit_when: 'w1',
        },
        {
          name: 'rules',
          path: 'rules',
          type: 'dir',
          size: 0,
          sha: 's2',
          last_commit_sha: 'c2',
          last_commit_when: 'w2',
        },
      ]),
      getCommit: jest
        .fn()
        .mockImplementation((_o, _r, sha: string) =>
          Promise.resolve(commit(sha === 'c1' ? 'docs: readme\n\nbody' : 'feat: rules')),
        ),
    };
    const tree = await service(client).getTree(authz, 'u1', { path: 'x/' });
    expect(client.getContents).toHaveBeenCalledWith('acme', 'rules', 'x', 'main');
    expect(tree.entries.map((e) => e.name)).toEqual(['rules', 'README.md']);
    expect(tree.entries[1]?.lastCommit).toEqual({
      sha: 'c1',
      message: 'docs: readme',
      committedAt: 'w1',
    });
    // Commit metadata is fetched without file lists.
    expect(client.getCommit).toHaveBeenCalledWith('acme', 'rules', 'c1', false);
  });

  it('rejects a file path on the tree endpoint', async () => {
    const client = {
      getContents: jest.fn().mockResolvedValue({ type: 'file' }),
      getCommit: jest.fn(),
    };
    await expect(service(client).getTree(authz, 'u1', { path: 'a.yml' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns text content and withholds binary or oversized files', async () => {
    const file = (content: Buffer, size = content.length) => ({
      name: 'f',
      path: 'f',
      type: 'file',
      size,
      sha: 's',
      last_commit_sha: null,
      content: content.toString('base64'),
    });
    const client = { getContents: jest.fn(), getCommit: jest.fn() };
    const svc = service(client);

    client.getContents.mockResolvedValueOnce(file(Buffer.from('schema: x\n')));
    expect(await svc.getBlob(authz, 'u1', { path: 'f' })).toMatchObject({
      content: 'schema: x\n',
      binary: false,
      tooLarge: false,
    });

    client.getContents.mockResolvedValueOnce(file(Buffer.from([1, 0, 2])));
    expect(await svc.getBlob(authz, 'u1', { path: 'f' })).toMatchObject({
      content: null,
      binary: true,
    });

    client.getContents.mockResolvedValueOnce(file(Buffer.from('x'), BLOB_DISPLAY_LIMIT + 1));
    expect(await svc.getBlob(authz, 'u1', { path: 'f' })).toMatchObject({
      content: null,
      tooLarge: true,
    });

    await expect(svc.getBlob(authz, 'u1', {})).rejects.toBeInstanceOf(NotFoundException);
  });

  it('combines commit metadata, file stats and the diff', async () => {
    const client = {
      getCommit: jest.fn().mockResolvedValue({
        ...commit('fix: rule'),
        stats: { total: 3, additions: 2, deletions: 1 },
        files: [{ filename: 'a.yml', status: 'modified', additions: 2, deletions: 1 }],
      }),
      getCommitDiff: jest.fn().mockResolvedValue({
        text: 'diff --git a/a.yml b/a.yml\n@@ -1 +1,2 @@\n-x\n+y\n+z',
        truncated: false,
      }),
    };
    const detail = await service(client).getCommit(authz, 'u1', 'abc');
    expect(detail).toMatchObject({
      sha: 'abc',
      additions: 2,
      deletions: 1,
      files: [{ path: 'a.yml', status: 'modified', additions: 2, deletions: 1 }],
      diff: 'diff --git a/a.yml b/a.yml\n@@ -1 +1,2 @@\n-x\n+y\n+z',
      diffTruncated: false,
    });
  });
});

describe('diffStats', () => {
  it('counts added and removed lines per file, ignoring headers', () => {
    const diff = [
      'diff --git a/a.yml b/a.yml',
      'index 1..2 100644',
      '--- a/a.yml',
      '+++ b/a.yml',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-old',
      '+new',
      '+more',
      'diff --git a/b.md b/b.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/b.md',
      '@@ -0,0 +1 @@',
      '+hello',
    ].join('\n');
    expect(Object.fromEntries(diffStats(diff))).toEqual({
      'a.yml': { additions: 2, deletions: 1 },
      'b.md': { additions: 1, deletions: 0 },
    });
  });
});

describe('RepositoryContentService.commitFiles', () => {
  const actor = { userId: 'u1' } as never;
  const meta = {} as never;
  const b64 = (text: string) => Buffer.from(text).toString('base64');

  function setup(existing: Record<string, string>, changeFiles: jest.Mock) {
    const client = {
      getContents: jest.fn((_o: string, _r: string, path: string) =>
        path in existing
          ? Promise.resolve({ type: 'file', sha: existing[path] })
          : Promise.reject(new ForgejoApiError(404, 'GET', '/contents', null)),
      ),
      changeFiles,
    };
    const db = { tenant: jest.fn().mockResolvedValue(repository) };
    const git = {
      instance: jest.fn().mockResolvedValue({ client }),
      userAuth: jest.fn().mockResolvedValue({ kind: 'user', token: 't' }),
    };
    const svc = new RepositoryContentService(db as never, git as never, {} as never, {} as never);
    const record = jest.spyOn(svc as never, 'record').mockResolvedValue(undefined as never);
    return { svc, record };
  }

  it('creates new files and updates existing ones in one commit', async () => {
    const changeFiles = jest.fn().mockResolvedValue({ commit: { sha: 'c9' } });
    const { svc, record } = setup({ 'README.md': 'old' }, changeFiles);
    const result = await svc.commitFiles(
      authz,
      actor,
      {
        branch: 'main',
        newBranch: 'add-rule',
        message: 'Add rule',
        files: [
          { path: 'rules/a.yml', content: b64('a') },
          { path: 'README.md', content: b64('b') },
        ],
      },
      meta,
    );
    expect(result).toEqual({
      commitSha: 'c9',
      branch: 'add-rule',
      paths: ['rules/a.yml', 'README.md'],
    });
    expect(changeFiles.mock.calls[0][3]).toEqual({
      branch: 'main',
      new_branch: 'add-rule',
      message: 'Add rule',
      files: [
        { operation: 'create', path: 'rules/a.yml', content: b64('a') },
        { operation: 'update', path: 'README.md', content: b64('b'), sha: 'old' },
      ],
    });
    expect(record).toHaveBeenCalledWith(
      authz,
      actor,
      'repository.files_committed',
      'r1',
      { branch: 'add-rule', files: 2, commit: 'c9' },
      meta,
    );
  });

  it('rejects duplicate paths and oversized commits before calling Forgejo', async () => {
    const changeFiles = jest.fn();
    const { svc } = setup({}, changeFiles);
    const dto = (files: { path: string; content: string }[]) => ({
      branch: 'main',
      message: 'm',
      files,
    });
    await expect(
      svc.commitFiles(
        authz,
        actor,
        dto([
          { path: 'a', content: b64('1') },
          { path: 'a', content: b64('2') },
        ]),
        meta,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const big = Buffer.alloc(COMMIT_FILES_LIMIT + 1).toString('base64');
    await expect(
      svc.commitFiles(authz, actor, dto([{ path: 'big.bin', content: big }]), meta),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(changeFiles).not.toHaveBeenCalled();
  });

  it('explains branch protection when a direct commit is refused', async () => {
    const changeFiles = jest
      .fn()
      .mockRejectedValue(new ForgejoApiError(403, 'POST', '/contents', null));
    const { svc } = setup({}, changeFiles);
    await expect(
      svc.commitFiles(
        authz,
        actor,
        { branch: 'main', message: 'm', files: [{ path: 'a', content: b64('1') }] },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { message: 'main is protected: commit to a new branch and open a pull request' },
    });
  });
});

describe('RepositoryContentService.commitFiles (edit, rename, delete)', () => {
  const actor = { userId: 'u1' } as never;
  const meta = {} as never;
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  const SHA = 'a'.repeat(40);

  function setup(existing: Record<string, string>) {
    const changeFiles = jest.fn().mockResolvedValue({ commit: { sha: 'c1' } });
    const client = {
      getContents: jest.fn((_o: string, _r: string, path: string) =>
        path in existing
          ? Promise.resolve({ type: 'file', sha: existing[path] })
          : Promise.reject(new ForgejoApiError(404, 'GET', '/contents', null)),
      ),
      changeFiles,
    };
    const db = { tenant: jest.fn().mockResolvedValue(repository) };
    const git = {
      instance: jest.fn().mockResolvedValue({ client }),
      userAuth: jest.fn().mockResolvedValue({ kind: 'user', token: 't' }),
    };
    const svc = new RepositoryContentService(db as never, git as never, {} as never, {} as never);
    jest.spyOn(svc as never, 'record').mockResolvedValue(undefined as never);
    return { svc, changeFiles };
  }
  const commit = (svc: RepositoryContentService, files: object[]) =>
    svc.commitFiles(authz, actor, { branch: 'main', message: 'm', files } as never, meta);

  it('edits a file when the sha still matches', async () => {
    const { svc, changeFiles } = setup({ 'a.yml': SHA });
    await commit(svc, [{ path: 'a.yml', content: b64('new'), sha: SHA }]);
    expect(changeFiles.mock.calls[0][3].files).toEqual([
      { operation: 'update', path: 'a.yml', content: b64('new'), sha: SHA },
    ]);
  });

  it('refuses an edit based on an outdated version', async () => {
    const { svc, changeFiles } = setup({ 'a.yml': 'b'.repeat(40) });
    await expect(
      commit(svc, [{ path: 'a.yml', content: b64('x'), sha: SHA }]),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(changeFiles).not.toHaveBeenCalled();
  });

  it('renames with from_path and refuses to overwrite another file', async () => {
    const { svc, changeFiles } = setup({ 'old.yml': SHA });
    await commit(svc, [{ path: 'new.yml', fromPath: 'old.yml', content: b64('x'), sha: SHA }]);
    expect(changeFiles.mock.calls[0][3].files).toEqual([
      { operation: 'update', path: 'new.yml', content: b64('x'), sha: SHA, from_path: 'old.yml' },
    ]);
    const taken = setup({ 'old.yml': SHA, 'new.yml': 'c'.repeat(40) });
    await expect(
      commit(taken.svc, [{ path: 'new.yml', fromPath: 'old.yml', content: b64('x'), sha: SHA }]),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('deletes a file and validates delete requests', async () => {
    const { svc, changeFiles } = setup({ 'a.yml': SHA });
    await commit(svc, [{ path: 'a.yml', delete: true, sha: SHA }]);
    expect(changeFiles.mock.calls[0][3].files).toEqual([
      { operation: 'delete', path: 'a.yml', sha: SHA },
    ]);
    await expect(commit(svc, [{ path: 'a.yml', delete: true }])).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(commit(svc, [{ path: 'a.yml' }])).rejects.toBeInstanceOf(BadRequestException);
  });
});
