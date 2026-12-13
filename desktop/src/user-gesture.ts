/**
 * Security round 2, AU-15: a page (a live frame included) may ask to open a link in the
 * system browser, but only right after the user clicked, tapped or typed in the
 * window, so a framed page can't push the browser to an address on its own.
 * Electron doesn't say whether a window.open came from a gesture, so input seen by
 * the window stands in for it.
 */
export const USER_GESTURE_WINDOW_MS = 5_000;

const ACTIVATING = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'gestureTap', 'touchEnd', 'pointerUp']);

export class UserGestureGate {
  private lastInputAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = Date.now) {}

  /** Record an input event the window received (`webContents` 'input-event'). */
  note(type: string): void {
    if (ACTIVATING.has(type)) this.lastInputAt = this.now();
  }

  /** Whether an action now still follows a recent user gesture. */
  recent(): boolean {
    return this.now() - this.lastInputAt <= USER_GESTURE_WINDOW_MS;
  }
}
