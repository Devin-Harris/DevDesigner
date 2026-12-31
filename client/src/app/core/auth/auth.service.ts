import { computed, Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
   ChangePasswordDto,
   CurrentUserResponse,
   LoginDto,
   OAuthProviderId,
   OAuthProviderInfo,
   PasswordResetInfo,
   RegisterDto,
   ResetPasswordDto,
} from '@devdesigner/shared';
import { ApiClientService } from '../http/api-client.service';
import { runtimeConfig, type DesktopBridge } from '../config/runtime-config';
import { forgetUserState } from './forget-user-state';
import { offerToSaveCredentials } from './save-credentials';

/**
 * Client-side auth state and actions. The session lives in an httpOnly cookie the
 * browser sends automatically (see the withCredentials interceptor), so this
 * service never touches a token: it only tracks who is signed in. `currentUser`
 * is the single source of truth for auth-aware UI.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
   private readonly api = inject(ApiClientService);

   private readonly _currentUser = signal<CurrentUserResponse | null>(null);
   /** True once the initial /auth/me hydration has completed. */
   private readonly _ready = signal(false);

   private loading: Promise<void> | null = null;

   readonly currentUser$ = this._currentUser.asReadonly();
   readonly ready = this._ready.asReadonly();
   readonly isAuthenticated = computed(() => this._currentUser() !== null);
   readonly isAdmin$ = computed(() => this._currentUser()?.isAdmin === true);

   /** A friendly label for the signed-in user (display name, else email). */
   readonly displayLabel = computed(() => {
      const user = this._currentUser();
      if (!user) {
         return '';
      }
      return user.displayName?.trim() || user.email || 'Account';
   });

   /** Hydrate the session from the cookie on app start. Safe to call repeatedly. */
   loadMe(): Promise<void> {
      this.loading = this.fetchMe();
      return this.loading;
   }

   /** Resolves once the first /auth/me hydration has finished, starting it if nobody has. */
   whenReady(): Promise<void> {
      if (this._ready()) {
         return Promise.resolve();
      }
      return this.loading ?? this.loadMe();
   }

   /** Set when an OAuth round trip came back with an error (read once by the UI). */
   readonly oauthError$ = signal<string | null>(null);

   /**
    * Set when a Google / GitHub sign-in matched an existing password account: the
    * sign-in dialog asks for that password once to connect them (security round 2, AZ-1).
    */
   readonly oauthLink$ = signal<{ code: string; provider: string } | null>(null);

   /** Self-hosted first run: the setup token from `/?setup=` (makes the new account the admin). */
   readonly setupToken$ = signal<string | null>(takeSetupToken());

   private async fetchMe(): Promise<void> {
      try {
         if (!runtimeConfig.desktop && (await this.finishOAuthRedirect())) {
            return;
         }
         let user = await firstValueFrom(this.api.get<CurrentUserResponse | null>('/auth/me'));
         // Desktop: the main process put the local account's session in the cookie jar
         // before loading the page; if it expired since, it mints a new one.
         if (!user && runtimeConfig.desktop && (await desktopBridge()?.refreshSession?.())) {
            user = await firstValueFrom(this.api.get<CurrentUserResponse | null>('/auth/me'));
         }
         this._currentUser.set(user);
      } catch {
         this._currentUser.set(null);
      } finally {
         this._ready.set(true);
      }
   }

   /** Third-party sign-in providers this server is configured for (empty on errors and in desktop). */
   async oauthProviders(): Promise<OAuthProviderInfo[]> {
      if (runtimeConfig.desktop) return [];
      try {
         return await firstValueFrom(this.api.get<OAuthProviderInfo[]>('/auth/oauth/providers'));
      } catch {
         return [];
      }
   }

   /**
    * Leave the app for the provider; it comes back to `/?oauth_code=` (see
    * finishOAuthRedirect). A random nonce stays in this tab's sessionStorage and only
    * its SHA-256 goes out, so the code that comes back can only be redeemed here
    * (login CSRF, security round 2 AZ-6).
    */
   async startOAuth(provider: OAuthProviderId): Promise<void> {
      const nonce = randomNonce();
      try {
         sessionStorage.setItem(OAUTH_NONCE_KEY, nonce);
      } catch {
         // Storage blocked: the exchange will fail and say so.
      }
      const hash = await sha256Hex(nonce);
      globalThis.location.assign(
         `${runtimeConfig.apiBaseUrl}/auth/oauth/${provider}?nonce=${encodeURIComponent(hash)}`
      );
   }

   /** Finish a pending link (oauthLink$) with the existing account's password. */
   async linkOAuth(password: string): Promise<void> {
      const pending = this.oauthLink$();
      if (!pending) throw new Error('No sign-in to connect.');
      const user = await firstValueFrom(
         this.api.post<CurrentUserResponse>('/auth/oauth/link', { code: pending.code, nonce: oauthNonce(), password })
      );
      this.oauthLink$.set(null);
      clearOAuthNonce();
      this._currentUser.set(user);
   }

   /** Set or change the account password; other devices are signed out. */
   async changePassword(dto: ChangePasswordDto): Promise<void> {
      const user = await firstValueFrom(this.api.post<CurrentUserResponse>('/auth/password', dto));
      this._currentUser.set(user);
      if (user.email) void offerToSaveCredentials(user.email, dto.newPassword, user.displayName);
   }

   /** Whether this server can mail a "forgot password" link. */
   async canResetPassword(): Promise<boolean> {
      if (runtimeConfig.desktop) return false;
      try {
         return (await firstValueFrom(this.api.get<{ available: boolean }>('/auth/password-reset'))).available;
      } catch {
         return false;
      }
   }

   /** Mail a reset link to this address, if it has an account (the server never says). */
   async requestPasswordReset(email: string): Promise<void> {
      await firstValueFrom(this.api.post<void>('/auth/password-reset', { email }));
   }

   /** Whose password a mailed link sets; throws when the link no longer works. */
   checkPasswordReset(token: string): Promise<PasswordResetInfo> {
      return firstValueFrom(this.api.post<PasswordResetInfo>('/auth/password-reset/check', { token }));
   }

   /** Set a new password with a mailed link. Signs in here and out everywhere else. */
   async resetPassword(dto: ResetPasswordDto): Promise<void> {
      const user = await firstValueFrom(this.api.post<CurrentUserResponse>('/auth/password-reset/confirm', dto));
      this._currentUser.set(user);
      if (user.email) void offerToSaveCredentials(user.email, dto.password, user.displayName);
   }

   /**
    * The OAuth callback sends the browser to `/?oauth_code=…` (or `oauth_error=…`).
    * Trade the one-time code for the session cookie and strip the params from the URL.
    * Returns true when it signed the user in.
    */
   private async finishOAuthRedirect(): Promise<boolean> {
      const loc = globalThis.location;
      if (!loc) return false;
      const url = new URL(loc.href);
      const code = url.searchParams.get('oauth_code');
      const error = url.searchParams.get('oauth_error');
      const link = url.searchParams.get('oauth_link');
      const provider = url.searchParams.get('oauth_provider');
      if (!code && !error && !link) return false;
      for (const key of ['oauth_code', 'oauth_error', 'oauth_link', 'oauth_provider']) url.searchParams.delete(key);
      globalThis.history?.replaceState(globalThis.history.state, '', url.pathname + url.search + url.hash);
      if (link) {
         this.oauthLink$.set({ code: link, provider: provider === 'github' ? 'GitHub' : 'Google' });
         return false;
      }
      if (error) {
         this.oauthError$.set(error === 'cancelled' ? 'Sign-in was cancelled.' : 'Sign-in failed. Please try again.');
         return false;
      }
      try {
         const user = await firstValueFrom(
            this.api.post<CurrentUserResponse>('/auth/oauth/exchange', { code, nonce: oauthNonce() })
         );
         clearOAuthNonce();
         this._currentUser.set(user);
         return true;
      } catch {
         this.oauthError$.set('Sign-in link expired. Please try again.');
         return false;
      }
   }

   async login(dto: LoginDto): Promise<void> {
      const user = await firstValueFrom(this.api.post<CurrentUserResponse>('/auth/login', dto));
      this._currentUser.set(user);
      void offerToSaveCredentials(dto.email, dto.password, user.displayName);
   }

   async register(dto: RegisterDto): Promise<void> {
      const setupToken = this.setupToken$() ?? undefined;
      const user = await firstValueFrom(
         this.api.post<CurrentUserResponse>('/auth/register', setupToken ? { ...dto, setupToken } : dto)
      );
      if (setupToken) {
         this.setupToken$.set(null);
         try {
            sessionStorage.removeItem(SETUP_TOKEN_KEY);
         } catch {
            // ignore
         }
      }
      this._currentUser.set(user);
      void offerToSaveCredentials(dto.email, dto.password, user.displayName);
   }

   async logout(): Promise<void> {
      try {
         await firstValueFrom(this.api.post<void>('/auth/logout', {}));
      } finally {
         this._currentUser.set(null);
         this.forgetUser();
      }
   }

   /** Sign out on every device (revokes all sessions server-side), including this one. */
   /** Sign out everywhere; `revokeTokens` also revokes every API token (for a suspected leak). */
   async logoutAll(revokeTokens = false): Promise<void> {
      await firstValueFrom(this.api.post<void>(`/auth/logout-all${revokeTokens ? '?tokens=true' : ''}`, {}));
      this._currentUser.set(null);
      this.forgetUser();
   }

   /** Permanently delete the signed-in account. Throws (and stays signed in) on a wrong password. */
   async deleteAccount(password: string): Promise<void> {
      await firstValueFrom(this.api.delete<void>('/auth/me', { body: { password } }));
      this._currentUser.set(null);
      this.forgetUser();
   }

   /** Overridable in tests: wipe the person's state and load the app fresh (CL-9). */
   protected forgetUser(): void {
      forgetUserState();
   }
}

const OAUTH_NONCE_KEY = 'dd.oauthNonce';
const SETUP_TOKEN_KEY = 'dd.setupToken';

function randomNonce(): string {
   const bytes = new Uint8Array(32);
   globalThis.crypto.getRandomValues(bytes);
   return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
   const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
   return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function oauthNonce(): string {
   try {
      return sessionStorage.getItem(OAUTH_NONCE_KEY) ?? '';
   } catch {
      return '';
   }
}

function clearOAuthNonce(): void {
   try {
      sessionStorage.removeItem(OAUTH_NONCE_KEY);
   } catch {
      // ignore
   }
}

/** Read (and strip from the URL) a self-host `?setup=` token; it survives reloads in this tab. */
function takeSetupToken(): string | null {
   try {
      const loc = globalThis.location;
      if (loc) {
         const url = new URL(loc.href);
         const token = url.searchParams.get('setup');
         if (token) {
            url.searchParams.delete('setup');
            globalThis.history?.replaceState(globalThis.history.state, '', url.pathname + url.search + url.hash);
            sessionStorage.setItem(SETUP_TOKEN_KEY, token);
            return token;
         }
      }
      return sessionStorage.getItem(SETUP_TOKEN_KEY);
   } catch {
      return null;
   }
}

function desktopBridge(): DesktopBridge | undefined {
   return (globalThis as { devdesigner?: DesktopBridge }).devdesigner;
}
