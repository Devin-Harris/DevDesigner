import { Injectable, computed, inject } from '@angular/core';
import { AuthService } from './auth.service';

/**
 * Who the app is acting as right now: the signed-in user's id, or null when
 * anonymous (perf round 2, PN-14). Caches that belong to one user key on
 * `userId()` and drop what they hold when it changes (sign-in, sign-out, a
 * different account), so nothing loaded for one identity is shown to the next.
 * Security round 2 (RS3.5) adds the sign-out wipes on top of the same signal.
 */
@Injectable({ providedIn: 'root' })
export class SessionScope {
   private readonly auth = inject(AuthService);

   /** The signed-in user's id, or null. Changes only when the identity does. */
   readonly userId = computed(() => this.auth.currentUser$()?.id ?? null);
}
