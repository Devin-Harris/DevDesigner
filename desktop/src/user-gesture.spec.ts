import { USER_GESTURE_WINDOW_MS, UserGestureGate } from './user-gesture';

describe('UserGestureGate (security round 2, AU-15)', () => {
  it('allows an external open only shortly after a click or key press', () => {
    let t = 1_000;
    const gate = new UserGestureGate(() => t);
    expect(gate.recent()).toBe(false);
    gate.note('mouseMove');
    expect(gate.recent()).toBe(false);
    gate.note('mouseDown');
    expect(gate.recent()).toBe(true);
    t += USER_GESTURE_WINDOW_MS + 1;
    expect(gate.recent()).toBe(false);
    gate.note('keyDown');
    expect(gate.recent()).toBe(true);
  });
});
