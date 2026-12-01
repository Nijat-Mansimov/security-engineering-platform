import { ConflictException } from '@nestjs/common';
import { ForgejoApiError } from '@sep/forgejo';
import type { AuthenticatedPrincipal, AuthorizationContext } from '../../common/auth/principal';
import { CollaborationService } from './collaboration.service';

const authz = { tenantId: 't1', repositoryId: 'r1' } as unknown as AuthorizationContext;
const actor = { userId: 'u1' } as unknown as AuthenticatedPrincipal;
const meta = {} as never;
const notReady = () => new ForgejoApiError(405, 'POST', '/merge', 'Please try again later');

function setup(mergePull: jest.Mock, mergeable: boolean) {
  const client = { mergePull, getPull: jest.fn().mockResolvedValue({ mergeable }) };
  const content = {
    target: jest.fn().mockResolvedValue({
      repository: { id: 'r1', forgejoOwner: 'acme', forgejoName: 'rules' },
      instance: { client },
    }),
  };
  const git = { userAuth: jest.fn().mockResolvedValue({ kind: 'user', token: 'x' }) };
  const svc = new CollaborationService(
    {} as never,
    git as never,
    content as never,
    {} as never,
    {} as never,
  );
  const recorded = jest.spyOn(svc as never, 'record').mockResolvedValue(undefined as never);
  jest.spyOn(svc, 'getPull').mockResolvedValue({ number: 1, state: 'merged' } as never);
  return { svc, recorded };
}

describe('CollaborationService.mergePull', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('retries while Forgejo is still checking mergeability', async () => {
    const mergePull = jest.fn().mockRejectedValueOnce(notReady()).mockResolvedValueOnce(undefined);
    const { svc, recorded } = setup(mergePull, true);
    const result = svc.mergePull(authz, actor, 1, {}, meta);
    await jest.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toMatchObject({ state: 'merged' });
    expect(mergePull).toHaveBeenCalledTimes(2);
    expect(recorded).toHaveBeenCalledTimes(1);
  });

  it('reports conflicts when the branch stays unmergeable', async () => {
    const mergePull = jest.fn().mockRejectedValue(notReady());
    const { svc } = setup(mergePull, false);
    const result = svc.mergePull(authz, actor, 1, {}, meta);
    const assertion = expect(result).rejects.toMatchObject({
      response: { message: 'The branch has conflicts with the base branch' },
    });
    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(mergePull).toHaveBeenCalledTimes(4);
  });

  it('reports branch protection when the branch is mergeable but blocked', async () => {
    const mergePull = jest
      .fn()
      .mockRejectedValue(new ForgejoApiError(405, 'POST', '/merge', 'Not enough approvals'));
    const { svc } = setup(mergePull, true);
    const result = svc.mergePull(authz, actor, 1, {}, meta);
    const assertion = expect(result).rejects.toBeInstanceOf(ConflictException);
    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    await expect(result).rejects.toMatchObject({
      response: { message: 'Merge blocked by branch protection: Not enough approvals' },
    });
  });
});
