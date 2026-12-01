import { NotFoundException } from '@nestjs/common';
import { UsersController } from './users.controller';

function controller(rows: { username: string; displayName: string | null }[], total: number) {
  const user = {
    findMany: jest.fn().mockResolvedValue(rows),
    count: jest.fn().mockResolvedValue(total),
    findFirst: jest.fn(),
  };
  const tx = { repository: { count: jest.fn().mockResolvedValue(3) } };
  const db = {
    global: { user },
    user: jest.fn((_id: string, fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { ctrl: new UsersController(db as never, {} as never), user, tx };
}

describe('UsersController.search', () => {
  it('searches active people by username and display name, never selecting e-mail', async () => {
    const { ctrl, user } = controller([{ username: 'nijat', displayName: 'Nijat' }], 1);
    const page = await ctrl.search({ q: ' Nij ', limit: 20 });
    expect(page).toEqual({
      items: [{ username: 'nijat', displayName: 'Nijat' }],
      nextCursor: null,
    });
    const args = user.findMany.mock.calls[0][0];
    expect(args.select).toEqual({ username: true, displayName: true });
    expect(args.where).toMatchObject({
      status: 'ACTIVE',
      kind: 'HUMAN',
      OR: [
        { username: { contains: 'nij' } },
        { displayName: { contains: 'Nij', mode: 'insensitive' } },
      ],
    });
  });

  it('returns a profile with the public repository count', async () => {
    const { ctrl, user, tx } = controller([], 0);
    user.findFirst.mockResolvedValue({
      id: 'u2',
      username: 'nijat',
      displayName: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
    });
    await expect(ctrl.profile({ userId: 'u1' } as never, 'Nijat')).resolves.toEqual({
      username: 'nijat',
      displayName: null,
      joinedAt: '2026-11-01T00:00:00.000Z',
      publicRepositories: 3,
    });
    expect(tx.repository.count).toHaveBeenCalledWith({
      where: { ownerSlug: 'nijat', visibility: 'PUBLIC' },
    });
    user.findFirst.mockResolvedValue(null);
    await expect(ctrl.profile({ userId: 'u1' } as never, 'ghost')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
