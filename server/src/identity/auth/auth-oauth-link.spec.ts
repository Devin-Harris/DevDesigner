import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import type { Repository } from 'typeorm';
import { AuthService } from './auth.service';
import { AUTH_COOKIE } from './auth.types';
import type { User } from './user.entity';
import type { AdminBootstrapService } from '../admin/admin-bootstrap.service';

/** Security round 2, AZ-1: a Google / GitHub sign-in never takes over a password account. */
describe('AuthService OAuth linking and password change', () => {
  const jwt = new JwtService({ secret: 'test-secret-test-secret-test-secret', signOptions: { expiresIn: '1h' } });
  let rows: Map<string, User>;
  let service: AuthService;

  const matches = (u: User, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => (u as unknown as Record<string, unknown>)[k] === v);

  beforeEach(async () => {
    rows = new Map();
    const users = {
      findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const hit = [...rows.values()].find((u) => matches(u, where));
        return hit ? { ...hit } : null;
      }),
      exist: jest.fn(async ({ where }: { where: Record<string, unknown> }) => [...rows.values()].some((u) => matches(u, where))),
      find: jest.fn(async () => []),
      create: jest.fn((v: Partial<User>) => ({ tokenVersion: 0, ...v })),
      save: jest.fn(async (u: User) => {
        const saved = { ...u, id: u.id ?? `u${rows.size + 1}` } as User;
        rows.set(saved.id, saved);
        return saved;
      }),
      update: jest.fn(async ({ id }: { id: string }, patch: Partial<User>) => {
        const u = rows.get(id);
        if (u) Object.assign(u, patch);
        return { affected: u ? 1 : 0 };
      }),
      increment: jest.fn(async ({ id }: { id: string }, _c: string, by: number) => {
        const u = rows.get(id);
        if (u) u.tokenVersion += by;
      }),
    };
    const admin = { roleForNewAccount: async () => 'user', promoteIfAllowlisted: async () => undefined };
    service = new AuthService(users as unknown as Repository<User>, jwt, admin as unknown as AdminBootstrapService);
    await service.onModuleInit();
  });

  const profile = { id: 'g-1', email: 'Victim@Gmail.com', emailVerified: true, name: 'Victim' };

  it('does not sign a Google user into a password account someone registered with their email', async () => {
    const squatter = await service.register({ email: 'victim@gmail.com', password: 'attacker-knows-this' });
    const outcome = await service.oauthSession('google', profile);
    expect(outcome).toEqual({ linkUserId: squatter.user.id, provider: 'google', providerId: 'g-1' });
    // Nothing was linked.
    expect(rows.get(squatter.user.id)?.provider).toBeNull();
  });

  it('links only with the account password, then marks the email verified', async () => {
    const owner = await service.register({ email: 'victim@gmail.com', password: 'the real password' });
    const link = { linkUserId: owner.user.id, provider: 'google' as const, providerId: 'g-1' };
    await expect(service.linkOAuthWithPassword(link, 'wrong password!!')).rejects.toBeInstanceOf(UnauthorizedException);
    const { user } = await service.linkOAuthWithPassword(link, 'the real password');
    expect(user.id).toBe(owner.user.id);
    const row = rows.get(owner.user.id)!;
    expect(row.provider).toBe('google');
    expect(row.emailVerifiedAt).toBeInstanceOf(Date);
    // From now on the Google sign-in is a plain sign-in.
    expect(await service.oauthSession('google', profile)).toEqual({ user: expect.objectContaining({ id: owner.user.id }) });
  });

  it('creates new OAuth accounts with a verified email', async () => {
    const outcome = await service.oauthSession('github', { ...profile, id: 'gh-9', email: 'new@x.dev' });
    expect('user' in outcome && outcome.user.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('changing the password needs the current one and ends other sessions', async () => {
    const { user, token } = await service.register({ email: 'a@x.dev', password: 'first password' });
    rows.get(user.id)!.passwordHash = await bcrypt.hash('first password', 4);
    await expect(service.changePassword(user.id, 'nope', 'second password')).rejects.toBeInstanceOf(UnauthorizedException);
    const fresh = await service.changePassword(user.id, 'first password', 'second password');
    expect(service.verifySession(`${AUTH_COOKIE}=${token}`)).toBeNull();
    expect(service.verifySession(`${AUTH_COOKIE}=${fresh.token}`)?.id).toBe(user.id);
    await expect(service.login({ email: 'a@x.dev', password: 'second password' })).resolves.toBeDefined();
  });

  it('an OAuth-only account can set a first password without a current one', async () => {
    const outcome = await service.oauthSession('github', { ...profile, id: 'gh-2', email: 'o@x.dev' });
    const id = 'user' in outcome ? outcome.user.id : '';
    await expect(service.changePassword(id, undefined, 'a new password')).resolves.toBeDefined();
  });
});
