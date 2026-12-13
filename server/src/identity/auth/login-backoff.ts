/**
 * Login backoff (security H-3 / L-4, reworked in round 2 for AU-8).
 *
 * Failures are counted per (email, client IP bucket): after FREE_FAILURES wrong
 * passwords in a row from one client for one email, that client is locked out of
 * that email for a delay that doubles with each further failure (capped). A second,
 * looser count per email (all clients together) catches spraying from many
 * addresses: past EMAIL_FREE_FAILURES it locks the email for every client that has
 * itself failed on it, but never for a client with a clean record, so an attacker
 * can no longer lock the real owner out from somewhere else.
 *
 * Tracked for unknown emails too, so a lock does not reveal whether an account
 * exists. A success clears that client's record. In memory: production runs one
 * replica, and a restart only resets the delays. Locked entries survive eviction.
 */
const FREE_FAILURES = 5;
const EMAIL_FREE_FAILURES = 30;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 15 * 60_000;
/** Failures older than this are forgotten. */
const FORGET_AFTER_MS = 60 * 60_000;
const MAX_TRACKED = 10_000;
/** Hard ceiling (even locked entries go past this, oldest first). */
const MAX_TRACKED_HARD = 100_000;

interface Entry {
  failures: number;
  lockedUntil: number;
  lastFailure: number;
}

export class LoginBackoff {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Milliseconds until this client may try `email` again (0 = allowed now). */
  retryAfterMs(email: string, client = 'unknown'): number {
    const now = this.now();
    const own = this.live(pairKey(email, client), now);
    if (!own) return 0; // a clean client is never held back by others' failures
    const byEmail = this.live(emailKey(email), now);
    return Math.max(0, own.lockedUntil - now, (byEmail?.lockedUntil ?? 0) - now);
  }

  recordFailure(email: string, client = 'unknown'): void {
    const now = this.now();
    this.bump(pairKey(email, client), FREE_FAILURES, now);
    this.bump(emailKey(email), EMAIL_FREE_FAILURES, now);
    this.evict(now);
  }

  recordSuccess(email: string, client = 'unknown'): void {
    this.entries.delete(pairKey(email, client));
  }

  private live(key: string, now: number): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry && now - entry.lastFailure > FORGET_AFTER_MS) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private bump(key: string, free: number, now: number): void {
    const previous = this.live(key, now);
    const failures = (previous?.failures ?? 0) + 1;
    const over = failures - free;
    const lockedUntil = over > 0 ? now + Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(over - 1, 20)) : 0;
    this.entries.delete(key);
    this.entries.set(key, { failures, lockedUntil, lastFailure: now });
  }

  /** Keep memory bounded: drop stale entries, then the oldest unlocked ones. */
  private evict(now: number): void {
    if (this.entries.size <= MAX_TRACKED) return;
    for (const [key, entry] of this.entries) {
      if (now - entry.lastFailure > FORGET_AFTER_MS) this.entries.delete(key);
    }
    // Map iteration is insertion order and failures re-insert, so the first keys are the oldest.
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= MAX_TRACKED) break;
      if (entry.lockedUntil <= now) this.entries.delete(key);
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_TRACKED_HARD) break;
      this.entries.delete(key);
    }
  }
}

const pairKey = (email: string, client: string): string => `p\u0000${email}\u0000${client}`;
const emailKey = (email: string): string => `e\u0000${email}`;
