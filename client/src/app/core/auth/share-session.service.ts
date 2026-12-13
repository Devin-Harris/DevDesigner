import { Injectable, signal } from '@angular/core';

const GUEST_ID_KEY = 'dd.guestId';

/**
 * A guest id an older build of this app kept in localStorage (the server now keeps
 * the guest identity in an httpOnly cookie only, security round 2 AZ-8). Read once at
 * startup to move it into the cookie (POST /projects/adopt-guest), then deleted.
 */
export function legacyGuestId(): string | null {
   try {
      const stored = localStorage.getItem(GUEST_ID_KEY);
      return stored && /^[A-Za-z0-9_-]{16,64}$/.test(stored) ? stored : null;
   } catch {
      return null;
   }
}

export function forgetLegacyGuestId(): void {
   try {
      localStorage.removeItem(GUEST_ID_KEY);
   } catch {
      // ignore
   }
}

/**
 * Holds the current anonymous share token (set only when the app is opened via a
 * /shared/:token link) and this tab's realtime client id. The share-token
 * interceptor reads the token to authorize API calls in shared mode; the client
 * id rides on every write so the realtime broadcast of that write can skip this
 * originating tab (it already applied the change optimistically).
 */
@Injectable({ providedIn: 'root' })
export class ShareSessionService {
   private readonly _token = signal<string | null>(null);
   readonly token = this._token.asReadonly();

   /**
    * The id the realtime server assigned to this tab's socket (security L-1), sent as
    * X-Client-Id. Null while no socket is connected: those writes are echoed back,
    * which the store absorbs (applyRemote ignores duplicates).
    */
   private readonly _clientId = signal<string | null>(null);
   readonly clientId = this._clientId.asReadonly();

   setToken(token: string | null): void {
      this._token.set(token);
   }

   setClientId(clientId: string | null): void {
      this._clientId.set(clientId);
   }
}
