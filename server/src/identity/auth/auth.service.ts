import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import type { CurrentUserResponse, UserPreferences } from '@devdesigner/shared';
import { User } from './user.entity';
import { ApiToken } from './api-token.entity';
import {
  ACCOUNT_DELETED_EVENT,
  AUTH_COOKIE,
  type AccountDeletedEvent,
  type AuthUser,
  type JwtPayload,
} from './auth.types';
import { readCookie } from './cookies';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { AdminBootstrapService } from '../admin/admin-bootstrap.service';
import { LoginBackoff } from './login-backoff';
import { track } from '../../platform/analytics/track';
import { ipBucket } from '../../platform/http/ip-bucket';

/** What an OAuth sign-in resolved to: a user, or a password account that must confirm first. */
export type OAuthOutcome =
  | { user: User }
  | { linkUserId: string; provider: 'google' | 'github'; providerId: string };

const BCRYPT_ROUNDS = 12;
/**
 * A bcrypt hash (12 rounds) of a throwaway string. Unknown emails are compared
 * against it so a login for a missing account costs the same as a wrong password
 * (no timing oracle for which emails exist, security L-4).
 */
const DUMMY_HASH = '$2a$12$sMFOXe51rAMEJpImE.uN9uW6gZ1ta1/vzwEDEXKhzmJVdYXOvPOba';
/** Version recorded for a deleted account: no token can ever match it. */
const DELETED = -1;
/** Where verifyRequestSession keeps its result on the request object. */
const REQUEST_SESSION = Symbol('dd.session');

/**
 * Owner authentication: email/password registration and login, JWT issuance, and
 * current-user lookup (BUILD_INSTRUCTIONS.md sections 5 and 6). Passwords are
 * hashed with bcrypt; the raw password is never stored or returned. The signed
 * JWT is what the controller places in the httpOnly session cookie.
 */
export const DESKTOP_PROVIDER = 'desktop';
export const DESKTOP_PROVIDER_ID = 'local';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private readonly backoff = new LoginBackoff();
  /**
   * users.tokenVersion for every account, so session checks stay synchronous and
   * DB-free. Loaded on boot and kept current by this service, the only writer
   * (single replica, like the rest of the in-process state). Once loaded, a
   * session for an id that is not here belongs to a deleted account and is refused
   * (security round 2, AU-16: deletions used to be forgotten on restart).
   */
  private readonly versions = new Map<string, number>();
  private versionsLoaded = false;

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly jwt: JwtService,
    private readonly adminBootstrap: AdminBootstrapService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const rows = await this.users.find({ select: { id: true, tokenVersion: true } });
      // Sessions signed while this ran are already in the map; keep their version.
      for (const row of rows) if (!this.versions.has(row.id)) this.versions.set(row.id, row.tokenVersion ?? 0);
      this.versionsLoaded = true;
    } catch (err) {
      // Never block boot on this (e.g. the column is still being added); old sessions just stay valid.
      this.logger.warn({ err }, 'Could not load session versions');
    }
  }

  /** Register a new account and return the user plus a signed session token. */
  async register(dto: RegisterDto): Promise<{ user: CurrentUserResponse; token: string }> {
    const email = normalizeEmail(dto.email);
    const existing = await this.users.findOne({ where: { email } });
    if (existing) {
      // Same wording as any other refusal; the email itself is not echoed (security L-4).
      throw new ConflictException(
        'Could not create an account with these details. Try signing in instead.',
      );
    }
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const user = this.users.create({
      email,
      passwordHash,
      displayName: dto.displayName?.trim() || null,
      provider: null,
      providerId: null,
      // The email is not verified, so the allowlist cannot make this an admin (AZ-2);
      // only a self-host setup token can.
      role: await this.adminBootstrap.roleForNewAccount(email, { emailVerified: false, setupToken: dto.setupToken }),
      lastLoginAt: new Date(),
    });
    const saved = await this.users.save(user);
    track(this.events, 'auth.signup', { method: 'password' }, { principal: { userId: saved.id } });
    return { user: toResponse(saved), token: this.sign(saved) };
  }

  /**
   * Validate credentials and return the user plus a signed session token. Repeated
   * failures for one email lock it with a growing delay (429 + Retry-After).
   */
  async login(dto: LoginDto, clientIp?: string): Promise<{ user: CurrentUserResponse; token: string }> {
    const email = normalizeEmail(dto.email);
    const client = ipBucket(clientIp);
    const waitMs = this.backoff.retryAfterMs(email, client);
    if (waitMs > 0) {
      const seconds = Math.ceil(waitMs / 1000);
      track(this.events, 'auth.login_failed', { reason: 'locked' });
      throw new HttpException(
        {
          statusCode: 429,
          message: `Too many failed sign-in attempts. Try again in ${seconds} seconds.`,
          retryAfter: seconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const user = await this.users.findOne({ where: { email } });
    // Always run one bcrypt compare, against a dummy hash for unknown emails, and
    // answer with one uniform error, so neither timing nor wording reveals which
    // accounts exist.
    const ok = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) {
      this.backoff.recordFailure(email, client);
      track(this.events, 'auth.login_failed', { reason: 'credentials' });
      throw new UnauthorizedException('Invalid email or password.');
    }
    this.backoff.recordSuccess(email, client);
    await this.adminBootstrap.promoteIfAllowlisted(user);
    user.lastLoginAt = new Date();
    await this.users.update({ id: user.id }, { lastLoginAt: user.lastLoginAt });
    track(this.events, 'auth.login', { method: 'password' }, { principal: { userId: user.id } });
    return { user: toResponse(user), token: this.sign(user) };
  }

  /**
   * Desktop mode: the one local account (provider 'desktop'), created on first launch.
   * No password; the controller only offers this on a DESKTOP server over loopback.
   */
  async desktopSession(): Promise<{ user: CurrentUserResponse; token: string }> {
    let user = await this.users.findOne({
      where: { provider: DESKTOP_PROVIDER, providerId: DESKTOP_PROVIDER_ID },
    });
    if (!user) {
      user = await this.users.save(
        this.users.create({
          email: null,
          passwordHash: null,
          displayName: 'Local user',
          provider: DESKTOP_PROVIDER,
          providerId: DESKTOP_PROVIDER_ID,
          role: 'user',
          lastLoginAt: new Date(),
        }),
      );
    } else {
      user.lastLoginAt = new Date();
      await this.users.update({ id: user.id }, { lastLoginAt: user.lastLoginAt });
    }
    return { user: toResponse(user), token: this.sign(user) };
  }

  /** Resolve the current user for GET /auth/me, or null when anonymous/missing. */
  /** Merge editor view preferences into the account. */
  async updatePreferences(userId: string, patch: UserPreferences): Promise<UserPreferences> {
    const user = await this.users.findOneOrFail({ where: { id: userId } });
    const next: UserPreferences = { ...(user.preferences ?? {}) };
    for (const key of ['gridSnap', 'smartGuides', 'minimap', 'minimapCollapsed'] as const) {
      if (typeof patch[key] === 'boolean') next[key] = patch[key];
    }
    user.preferences = next;
    await this.users.save(user);
    return next;
  }

  async me(userId: string | null): Promise<CurrentUserResponse | null> {
    if (!userId) {
      return null;
    }
    const user = await this.users.findOne({ where: { id: userId } });
    return user ? toResponse(user) : null;
  }

  /**
   * Verify the session from a raw Cookie header and return the caller, or null
   * when anonymous / invalid. Shared by the HTTP guard and the realtime gateway
   * so both resolve the owner identically (no DB hit: straight from the token).
   */
  /**
   * verifySession for an HTTP request, verified once and remembered on the request:
   * the rate-limit guard and the auth guard both need it (perf round 2, PS-14).
   */
  verifyRequestSession(req: { headers: { cookie?: string | string[] } }): AuthUser | null {
    const holder = req as { [REQUEST_SESSION]?: AuthUser | null };
    if (REQUEST_SESSION in holder) return holder[REQUEST_SESSION] ?? null;
    const cookie = req.headers.cookie;
    const user = this.verifySession(typeof cookie === 'string' ? cookie : undefined);
    holder[REQUEST_SESSION] = user;
    return user;
  }

  verifySession(cookieHeader: string | undefined): AuthUser | null {
    const token = readCookie(cookieHeader, AUTH_COOKIE);
    if (!token) {
      return null;
    }
    try {
      const payload = this.jwt.verify<JwtPayload>(token);
      const current = this.versions.get(payload.sub);
      if (current === undefined && this.versionsLoaded) return null; // the account is gone
      if ((payload.tv ?? 0) !== (current ?? 0)) {
        return null; // signed out everywhere, or the account is gone
      }
      // The email is no longer in the token (AU-16); nothing reads it from the session.
      return { id: payload.sub, email: null };
    } catch {
      return null;
    }
  }

  /**
   * Invalidate every session of this account ("log out everywhere"): the stored
   * version moves on, so no previously signed cookie verifies any more.
   */
  async revokeSessions(userId: string): Promise<void> {
    await this.users.increment({ id: userId }, 'tokenVersion', 1);
    const row = await this.users.findOne({
      where: { id: userId },
      select: { id: true, tokenVersion: true },
    });
    if (row) this.versions.set(userId, row.tokenVersion);
  }

  /**
   * Delete the account and everything it owns. Password accounts must confirm
   * with their password. Listeners of ACCOUNT_DELETED_EVENT (projects, themes,
   * analytics) run, awaited, before the row goes; API tokens go with it.
   */
  async deleteAccount(userId: string, password: string | undefined): Promise<void> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedException('Sign in to delete your account.');
    }
    if (user.passwordHash && !(await bcrypt.compare(password ?? '', user.passwordHash))) {
      throw new UnauthorizedException('Password is incorrect.');
    }
    // Sessions die first, so nothing keeps acting as this account mid-delete.
    this.versions.set(userId, DELETED);
    const event: AccountDeletedEvent = { userId };
    await this.events?.emitAsync(ACCOUNT_DELETED_EVENT, event);
    await this.users.manager.transaction(async (tx) => {
      await tx.delete(ApiToken, { userId });
      await tx.delete(User, { id: userId });
    });
    // Recorded without an actor: the account's analytics rows were just erased.
    track(this.events, 'auth.account_deleted', {}, { principal: {} });
  }

  /**
   * Sign in with a verified third-party identity. Matches, in order:
   *  - the same provider account;
   *  - an account with the same provider-verified email. One with no password is
   *    linked; one WITH a password is not linked here: whoever registered it may not
   *    own the email, so the caller must first prove the password
   *    ({@link linkOAuthWithPassword}, security round 2 AZ-1);
   *  - otherwise a new password-less account.
   */
  async oauthSession(
    provider: 'google' | 'github',
    profile: { id: string; email: string | null; emailVerified: boolean; name: string | null },
  ): Promise<OAuthOutcome> {
    let user = await this.users.findOne({ where: { provider, providerId: profile.id } });
    const email = profile.email && profile.emailVerified ? normalizeEmail(profile.email) : null;
    if (!user && email) {
      const byEmail = await this.users.findOne({ where: { email } });
      if (byEmail && byEmail.passwordHash && !byEmail.provider && !byEmail.emailVerifiedAt) {
        return { linkUserId: byEmail.id, provider, providerId: profile.id };
      }
      if (byEmail && !byEmail.provider) {
        byEmail.provider = provider;
        byEmail.providerId = profile.id;
        await this.users.update({ id: byEmail.id }, { provider, providerId: profile.id });
      }
      user = byEmail;
    }
    if (!user) {
      user = await this.users.save(
        this.users.create({
          email,
          emailVerifiedAt: email ? new Date() : null,
          passwordHash: null,
          displayName: profile.name?.trim().slice(0, 100) || null,
          provider,
          providerId: profile.id,
          role: await this.adminBootstrap.roleForNewAccount(email, { emailVerified: email !== null }),
          lastLoginAt: new Date(),
        }),
      );
      track(this.events, 'auth.signup', { method: provider }, { principal: { userId: user.id } });
      return { user };
    }
    await this.markVerified(user, email);
    await this.adminBootstrap.promoteIfAllowlisted(user);
    user.lastLoginAt = new Date();
    await this.users.update({ id: user.id }, { lastLoginAt: user.lastLoginAt });
    track(this.events, 'auth.login', { method: provider }, { principal: { userId: user.id } });
    return { user };
  }

  /**
   * Finish an OAuth sign-in that matched a password account by email: the account's
   * password must be given, after which the provider is linked and the email counts
   * as verified. Wrong passwords go through the login backoff.
   */
  async linkOAuthWithPassword(
    link: { linkUserId: string; provider: 'google' | 'github'; providerId: string },
    password: string,
    clientIp?: string,
  ): Promise<{ user: CurrentUserResponse; token: string }> {
    const user = await this.users.findOne({ where: { id: link.linkUserId } });
    const key = user?.email ?? `id:${link.linkUserId}`;
    const client = ipBucket(clientIp);
    const waitMs = this.backoff.retryAfterMs(key, client);
    if (waitMs > 0) {
      throw new HttpException(
        { statusCode: 429, message: `Too many failed attempts. Try again in ${Math.ceil(waitMs / 1000)} seconds.` },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) {
      this.backoff.recordFailure(key, client);
      throw new UnauthorizedException('That password is not right for this account.');
    }
    this.backoff.recordSuccess(key, client);
    if (await this.users.exist({ where: { provider: link.provider, providerId: link.providerId } })) {
      throw new ConflictException('That sign-in is already connected to another account.');
    }
    user.provider = link.provider;
    user.providerId = link.providerId;
    user.emailVerifiedAt = user.emailVerifiedAt ?? new Date();
    user.lastLoginAt = new Date();
    await this.users.update(
      { id: user.id },
      { provider: user.provider, providerId: user.providerId, emailVerifiedAt: user.emailVerifiedAt, lastLoginAt: user.lastLoginAt },
    );
    await this.adminBootstrap.promoteIfAllowlisted(user);
    track(this.events, 'auth.login', { method: link.provider }, { principal: { userId: user.id } });
    return { user: toResponse(user), token: this.sign(user) };
  }

  /**
   * Set or change the account password. An existing password must be confirmed.
   * Every other session ends (the new cookie returned here keeps this one).
   */
  async changePassword(
    userId: string,
    currentPassword: string | undefined,
    newPassword: string,
  ): Promise<{ user: CurrentUserResponse; token: string }> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user || user.provider === DESKTOP_PROVIDER) throw new UnauthorizedException('Sign in to change your password.');
    if (user.passwordHash && !(await bcrypt.compare(currentPassword ?? '', user.passwordHash))) {
      throw new UnauthorizedException('Current password is incorrect.');
    }
    user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await this.users.update({ id: user.id }, { passwordHash: user.passwordHash });
    await this.revokeSessions(user.id);
    user.tokenVersion = this.versions.get(user.id) ?? user.tokenVersion;
    track(this.events, 'auth.password_changed', {}, { principal: { userId: user.id } });
    return { user: toResponse(user), token: this.sign(user) };
  }

  /**
   * A new password from a "forgot password" link. Following the link proved the email, and the
   * old password no longer counts for anything: every session ends and the failed attempts on
   * it are forgotten. Null when the account changed since `user` was read (the link was used
   * at the same moment somewhere else).
   */
  async resetPassword(
    user: User,
    newPassword: string,
    clientIp?: string,
  ): Promise<{ user: CurrentUserResponse; token: string } | null> {
    const next = {
      passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS),
      emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      tokenVersion: (user.tokenVersion ?? 0) + 1,
      lastLoginAt: new Date(),
    };
    const { affected } = await this.users.update({ id: user.id, tokenVersion: user.tokenVersion ?? 0 }, next);
    if (!affected) return null;
    Object.assign(user, next);
    await this.adminBootstrap.promoteIfAllowlisted(user);
    if (user.email) this.backoff.recordSuccess(user.email, ipBucket(clientIp));
    return { user: toResponse(user), token: this.sign(user) };
  }

  /** A provider just vouched for `email`: record it when it is this account's email. */
  private async markVerified(user: User, email: string | null): Promise<void> {
    if (!email || user.emailVerifiedAt || user.email !== email) return;
    user.emailVerifiedAt = new Date();
    await this.users.update({ id: user.id }, { emailVerifiedAt: user.emailVerifiedAt });
  }

  /** A session for an already-authenticated user id (OAuth code exchange). */
  async sessionFor(userId: string): Promise<{ user: CurrentUserResponse; token: string } | null> {
    const user = await this.users.findOne({ where: { id: userId } });
    return user ? { user: toResponse(user), token: this.sign(user) } : null;
  }

  private sign(user: User): string {
    // No email in the payload: the cookie is readable wherever it leaks (AU-16).
    const payload: JwtPayload = { sub: user.id, tv: user.tokenVersion ?? 0 };
    this.versions.set(user.id, user.tokenVersion ?? 0);
    return this.jwt.sign(payload);
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function toResponse(user: User): CurrentUserResponse {
  const response: CurrentUserResponse = {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
  };
  if (user.role === 'admin') {
    response.isAdmin = true;
  }
  if (user.preferences) {
    response.preferences = user.preferences;
  }
  if (!user.passwordHash) {
    response.hasPassword = false;
  }
  return response;
}
