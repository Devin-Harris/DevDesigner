import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import type { Repository } from 'typeorm';
import type { AdminBootstrapService } from '../admin/admin-bootstrap.service';
import type { Mail, MailService } from '../../platform/mail/mail.service';
import type { ApiTokenService } from './api-token.service';
import { AuthService } from './auth.service';
import { AUTH_COOKIE } from './auth.types';
import { PasswordResetService, RESET_TTL_MS } from './password-reset.service';
import type { User } from './user.entity';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe('PasswordResetService', () => {
  let rows: User[];
  let mails: Mail[];
  let revoked: string[];
  let auth: AuthService;
  let resets: PasswordResetService;

  beforeEach(async () => {
    rows = [
      { id: 'u1', email: 'ada@example.com', passwordHash: bcrypt.hashSync('old password', 4), tokenVersion: 0 },
      { id: 'u2', email: 'oauth@example.com', passwordHash: null, tokenVersion: 3 },
    ] as User[];
    mails = [];
    revoked = [];
    const users = {
      findOne: async ({ where }: { where: { id?: string; email?: string } }) => {
        const found = rows.find((u) => (where.id ? u.id === where.id : u.email === where.email));
        return found ? { ...found } : null;
      },
      find: async () => rows,
      update: async (where: { id: string; tokenVersion?: number }, next: Partial<User>) => {
        const row = rows.find((u) => u.id === where.id && (where.tokenVersion ?? u.tokenVersion) === u.tokenVersion);
        if (row) Object.assign(row, next);
        return { affected: row ? 1 : 0 };
      },
    } as unknown as Repository<User>;
    const admin = { promoteIfAllowlisted: async () => undefined } as unknown as AdminBootstrapService;
    auth = new AuthService(users, new JwtService({ secret: 'x'.repeat(32) }), admin);
    await auth.onModuleInit();
    const tokens = { list: async () => [{}, {}], revokeAll: async (id: string) => void revoked.push(id) };
    resets = new PasswordResetService(
      users,
      auth,
      tokens as unknown as ApiTokenService,
      { available: true, send: async (m: Mail) => void mails.push(m) } as unknown as MailService,
      new ConfigService({ JWT_SECRET: 'y'.repeat(32), PUBLIC_APP_URL: 'https://app.example.com/' }),
    );
  });

  const mailed = async (email: string): Promise<string> => {
    resets.request(email);
    await settle();
    return /#token=(\S+)/.exec(mails[mails.length - 1]?.text ?? '')?.[1] ?? '';
  };

  it('mails a link whose secret stays out of server logs, and says who it is for', async () => {
    const token = await mailed(' Ada@Example.com ');
    expect(mails[0].to).toBe('ada@example.com');
    expect(mails[0].text).toContain('https://app.example.com/reset-password#token=');
    expect(await resets.check(token)).toEqual({ email: 'ada@example.com', apiTokens: 2 });
  });

  it('says nothing about unknown addresses', async () => {
    expect(resets.request('nobody@example.com')).toBeUndefined();
    await settle();
    expect(mails).toHaveLength(0);
  });

  it('sets the password once, ends every session and signs in', async () => {
    const before = await auth.login({ email: 'ada@example.com', password: 'old password' });
    const token = await mailed('ada@example.com');
    const session = await resets.reset(token, 'a new password', { revokeTokens: false });
    expect(session.user.email).toBe('ada@example.com');
    expect(auth.verifySession(`${AUTH_COOKIE}=${before.token}`)).toBeNull();
    expect(auth.verifySession(`${AUTH_COOKIE}=${session.token}`)?.id).toBe('u1');
    await expect(auth.login({ email: 'ada@example.com', password: 'a new password' })).resolves.toBeDefined();
    await expect(resets.reset(token, 'again again', { revokeTokens: false })).rejects.toThrow('expired');
    expect(rows[0].emailVerifiedAt).toBeInstanceOf(Date);
    expect(revoked).toEqual([]);
  });

  it('lets only one of two simultaneous uses through', async () => {
    const token = await mailed('ada@example.com');
    const results = await Promise.allSettled([
      resets.reset(token, 'first password', { revokeTokens: false }),
      resets.reset(token, 'second password', { revokeTokens: false }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('gives an account without a password one, and revokes API tokens when asked', async () => {
    const token = await mailed('oauth@example.com');
    await resets.reset(token, 'my first password', { revokeTokens: true });
    expect(rows[1].passwordHash).toBeTruthy();
    expect(revoked).toEqual(['u2']);
  });

  it('refuses links that are old, altered or for something else', async () => {
    const user = rows[0];
    await expect(resets.check(resets.sign(user, Date.now() - 1))).rejects.toThrow('expired');
    const [, until, mac] = resets.sign(user, Date.now() + RESET_TTL_MS).split('.');
    await expect(resets.check(`u2.${until}.${mac}`)).rejects.toThrow('expired');
    await expect(resets.check(`u1.${(Date.now() + 9e9).toString(36)}.${mac}`)).rejects.toThrow('expired');
    for (const junk of ['', 'a.b', 'u1..x', '...']) await expect(resets.check(junk)).rejects.toThrow('expired');
  });

  it('does not let an address be flooded', async () => {
    for (let i = 0; i < 5; i++) resets.request('ada@example.com');
    await settle();
    expect(mails).toHaveLength(1);
  });
});
