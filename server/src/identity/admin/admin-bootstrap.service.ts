import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { User } from '../auth/user.entity';
import { parseAdminEmails } from '../../platform/config/env.validation';

/**
 * Promotes users whose email is in ADMIN_EMAILS: every existing match on boot, and a
 * matching user on sign-in. Promotion only; `users.role` is authoritative, so
 * removing an email from the env never demotes (demote with an explicit SQL update).
 *
 * Only a VERIFIED email counts (security round 2, AZ-2): today that means one a
 * Google / GitHub sign-in vouched for. Otherwise anyone could register an
 * allowlisted address that has no account yet and become admin. An allowlisted
 * password account becomes admin the first time its owner signs in with Google or
 * GitHub on that email (they are asked for the password once, to link).
 *
 * A fresh self-hosted server with no admin and no allowlist prints a one-time setup
 * link; the account created through it becomes the admin (instead of "first
 * account wins", which anyone who found the server first could take).
 */
@Injectable()
export class AdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminBootstrapService.name);
  private readonly allowlist: ReadonlySet<string>;
  private readonly selfHosted: boolean;
  private readonly appUrl: string;
  /** Self-hosted setup: the one-time token that makes an account the first admin. */
  private setupToken: string | null = null;

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    config: ConfigService,
  ) {
    this.allowlist = new Set(parseAdminEmails(config.get<string>('ADMIN_EMAILS')));
    this.selfHosted = config.get<string>('SELF_HOSTED') === 'true';
    this.appUrl = String(config.get<string>('PUBLIC_APP_URL') ?? '');
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.selfHosted && this.allowlist.size === 0) {
      const admins = await this.users.count({ where: { role: 'admin' } });
      if (admins === 0) {
        this.setupToken = randomBytes(24).toString('base64url');
        const base = (this.appUrl || 'http://<this server>').replace(/\/$/, '');
        this.logger.log(
          [
            '',
            '======================================================================',
            ' DevDesigner is running. First-time setup:',
            `   1. Open ${base}/?setup=${this.setupToken}`,
            '      and create an account there: it becomes this server\'s admin.',
            '      (The link works once and only until the server restarts.)',
            '   2. Under Account > API tokens, create a token for each desktop app',
            '      (desktop: Settings > Sync servers > Add server).',
            ' (Set ADMIN_EMAILS to choose admins by email instead.)',
            '======================================================================',
          ].join('\n'),
        );
      }
    }
    if (this.allowlist.size === 0) {
      return;
    }
    const matches = await this.users.find({
      where: { email: In([...this.allowlist]), role: Not('admin') },
      select: { id: true, email: true, emailVerifiedAt: true },
    });
    const pending = matches.filter((u) => u.emailVerifiedAt);
    const unverified = matches.filter((u) => !u.emailVerifiedAt).map((u) => u.email);
    const known = new Set((await this.users.find({ where: { email: In([...this.allowlist]) }, select: { id: true, email: true } })).map((u) => u.email));
    const missing = [...this.allowlist].filter((email) => !known.has(email));
    if (unverified.length) {
      this.logger.warn(
        `ADMIN_EMAILS: ${unverified.map(maskEmail).join(', ')} not promoted yet: the email is not verified. Sign in once with Google or GitHub on that address.`,
      );
    }
    if (missing.length) {
      this.logger.warn(
        `ADMIN_EMAILS: no account for ${missing.map(maskEmail).join(', ')}. It becomes admin only after a Google or GitHub sign-in with that verified email.`,
      );
    }
    if (pending.length === 0) {
      return;
    }
    await this.users.update({ id: In(pending.map((user) => user.id)) }, { role: 'admin' });
    this.logger.log(`Promoted ${pending.length} allowlisted user(s) to admin: ${pending.map((u) => maskEmail(u.email ?? '')).join(', ')}`);
  }

  /** The unused self-host setup token (the one printed on boot), if any. */
  get pendingSetupToken(): string | null {
    return this.setupToken;
  }

  isAllowlisted(email: string | null): boolean {
    return email !== null && this.allowlist.has(email.trim().toLowerCase());
  }

  /**
   * Role for a new account: admin when its VERIFIED email is allowlisted, or when it
   * presents the self-host setup token (which is then used up).
   */
  async roleForNewAccount(
    email: string | null,
    opts: { emailVerified: boolean; setupToken?: string | null },
  ): Promise<'admin' | 'user'> {
    if (opts.emailVerified && this.isAllowlisted(email)) return 'admin';
    if (this.setupToken && opts.setupToken && safeEqual(opts.setupToken, this.setupToken)) {
      if ((await this.users.count({ where: { role: 'admin' } })) === 0) {
        this.setupToken = null;
        this.logger.log('Setup account created: it is this server\'s admin.');
        return 'admin';
      }
      this.setupToken = null;
    }
    return 'user';
  }

  /** Promote `user` in place (and in the DB) when its verified email is allowlisted. */
  async promoteIfAllowlisted(user: User): Promise<void> {
    if (user.role === 'admin' || !user.emailVerifiedAt || !this.isAllowlisted(user.email)) {
      return;
    }
    await this.users.update({ id: user.id }, { role: 'admin' });
    user.role = 'admin';
    this.logger.log(`Promoted allowlisted user ${maskEmail(user.email ?? '')} to admin`);
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `d***@example.com`: enough to recognise an allowlisted address in logs, not to harvest it (AU-14). */
export function maskEmail(email: string | null): string {
  if (!email) return '***';
  const at = email.indexOf('@');
  if (at < 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
}
