// Frame timing for the render bench. `adapter` drives one renderer:
//   setViewport(x, y, zoom), moveItem(id, x, y), size() -> {w, h}
// Each scenario steps once per animation frame and records the frame intervals,
// plus a script / style-layout-paint split from Long Animation Frame entries.

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

export function summarize(intervals, loaf, ms) {
  const s = [...intervals].sort((a, b) => a - b);
  const mean = intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length);
  // Long Animation Frame split: script = attributed script time; render = style, layout
  // and paint (from styleAndLayoutStart); wait = the rest, where the main thread ran no
  // script and the frame waited (in practice: the compositor still rastering the last one).
  let script = 0, render = 0, wait = 0;
  for (const e of loaf) {
    const s = e.scripts.reduce((a, x) => a + x.duration, 0);
    const split = e.styleAndLayoutStart || e.renderStart || e.startTime + e.duration;
    const r = e.startTime + e.duration - split;
    script += s;
    render += r;
    wait += Math.max(0, e.duration - s - r);
  }
  return {
    frames: intervals.length,
    fps: +(1000 * intervals.length / ms).toFixed(1),
    meanMs: +mean.toFixed(1),
    p95Ms: +(pct(s, 0.95) ?? 0).toFixed(1),
    maxMs: +(s[s.length - 1] ?? 0).toFixed(1),
    jankPct: +(100 * intervals.filter((d) => d > 33.4).length / Math.max(1, intervals.length)).toFixed(1),
    longFrames: loaf.length,
    longScriptMs: Math.round(script),
    longRenderMs: Math.round(render),
    longWaitMs: Math.round(wait),
  };
}

export function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => r(performance.now())));
}

/** Run `step(i)` once per frame for `frames` frames; returns the summary. */
export async function run(step, frames = 180) {
  const loaf = [];
  let obs = null;
  try {
    obs = new PerformanceObserver((list) => loaf.push(...list.getEntries()));
    obs.observe({ type: 'long-animation-frame', buffered: false });
  } catch { /* no LoAF support */ }
  await nextFrame();
  await nextFrame();
  const t0 = performance.now();
  let last = t0;
  const intervals = [];
  for (let i = 0; i < frames; i++) {
    step(i);
    const now = await nextFrame();
    intervals.push(now - last);
    last = now;
  }
  const ms = performance.now() - t0;
  await nextFrame();
  obs?.disconnect();
  const inWindow = loaf.filter((e) => e.startTime >= t0 - 1 && e.startTime <= t0 + ms);
  return summarize(intervals, inWindow, ms);
}

/**
 * The standard scenarios on a scene whose world is `world` (from makeScene):
 * - panWork: pan diagonally at 100% zoom (a working view, few items on screen);
 * - panAll: pan slightly while zoomed out to fit everything (every item on screen);
 * - zoom: zoom in and out between fit-all and 100% about the centre;
 * - drag: move one shape every frame at 50% zoom (what a drag does to the scene).
 */
export async function scenarios(adapter, world, dragId, frames = 180) {
  const { w, h } = adapter.size();
  const fit = Math.min(w / world.w, h / world.h) * 0.95;
  const out = {};
  // Optional per-frame draw cost from the renderer (the frame rate caps at the display's).
  const timed = async (fn) => {
    adapter.resetStats?.();
    const r = await run(fn, frames);
    return adapter.stats ? { ...r, ...adapter.stats() } : r;
  };
  out.panWork = await timed((i) => adapter.setViewport(-200 - i * 9, -150 - i * 6, 1));
  out.panAll = await timed((i) => adapter.setViewport(10 + Math.sin(i / 10) * 40, 10 + Math.cos(i / 10) * 30, fit));
  out.zoom = await timed((i) => {
    const z = fit + (1 - fit) * (0.5 - 0.5 * Math.cos(i / 25));
    adapter.setViewport(w / 2 - (world.w / 2) * z, h / 2 - (world.h / 2) * z, z);
  });
  const z = 0.5;
  adapter.setViewport(w / 2 - (world.w / 2) * z, h / 2 - (world.h / 2) * z, z);
  await nextFrame();
  out.drag = await timed((i) => adapter.moveItem(dragId, world.w / 2 + Math.sin(i / 12) * 300, world.h / 2 + Math.cos(i / 12) * 200));
  return out;
}
