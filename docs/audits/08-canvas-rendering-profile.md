# Canvas rendering profile (2026-12-14)

**Question:** would drawing the canvas with a 2D canvas, the way Excalidraw does, make the editor faster? And is WebGPU worth it?

**Short answer:**
- On scenes with many items, yes, but only on the zoomed-out views.
- Zoomed in, the editor already holds 60 fps at every size tested, thanks to its culling (`CULL_THRESHOLD`).
- What wins is not the canvas itself but a canvas that doesn't redraw what didn't change: a snapshot of the scene, moved while panning. That keeps about 60 fps at 3,000 items and 48–60 fps at 6,000.
- WebGPU isn't needed at these sizes.

## How it was measured

- **Scenes:** the same synthetic scenes for both renderers, from `tools/render-bench/scene.js` (deterministic, seed 7). The mix is:
  - 15% ERD tables (5–8 columns, one relationship each);
  - 35% labelled shapes (rectangle, ellipse, diamond);
  - 20% two-line text;
  - 20% arrows;
  - 10% freehand strokes.

  Items sit on a 340×260 grid, at 250, 1,000, 3,000 and 6,000 items.
- **Editor:**
  - a production build (`ng build --configuration production`), in a guide sandbox, so nothing reached a server;
  - the scene is loaded through the store's `project.replaced` path;
  - driven through `store.setViewport` and, for the drag, `store.moveItemsLocal`, the same calls a pan and a drag make;
  - the bench reaches the store through a one-line hook added only to a scratch build, which was then reverted.
- **Canvas prototype:** `tools/render-bench/canvas-renderer.js`. It's one static `<canvas>`, culled to the view, with three modes:
  - **direct:** draw every visible item's paths each frame;
  - **cached:** Excalidraw's approach; each item drawn once into its own bitmap per zoom step (quarter octaves), then blitted;
  - **snapshot:** the view plus a half-view margin drawn once into one bitmap.
    - Panning moves the bitmap.
    - Zooming scales it until the zoom has moved 1.5× from it, then redraws it.
    - A dragged item is left out of the snapshot and drawn on top each frame.
- **Scenarios:** each one steps once per animation frame:
  - **pan zoomed in:** diagonal pan at 100% zoom, about a dozen items on screen;
  - **pan, all visible:** small pan while zoomed out to fit everything;
  - **zoom:** zoom in and out between fit-all and 100%;
  - **drag:** one shape moved every frame at 50% zoom.
- **Metrics:**
  - frames per second, and the 95th-percentile frame interval;
  - Long Animation Frame entries split into script, style/layout/paint and wait (no script running while the frame waits on the compositor);
  - for the prototype, the main-thread draw time per frame.
- **Machine:** the app's browser pane (Chromium), 820×814 CSS px at DPR 1, Windows 11. One machine; treat the figures as relative. On a DPR 2 screen both sides raster four times the pixels.

## Results (fps; 60 is the display cap)

| Items | Scenario | Editor (DOM/SVG) | Canvas direct | Canvas cached | Canvas snapshot |
|---|---|---|---|---|---|
| 250 | pan zoomed in | 60 | 60 | 60 | 60 |
| | pan, all visible | 33 | 60 | 60 | 60 |
| | zoom | 54 | 60 | 59 | 60 |
| | drag | 60 | 60 | 60 | 60 |
| 1,000 | pan zoomed in | 60 | 60 | 60 | 61 |
| | pan, all visible | **7.7** | 57 | 60 | 60 |
| | zoom | 28 | 60 | 44 | 60 |
| | drag | 60 | 60 | 60 | 60 |
| 3,000 | pan zoomed in | 60 | 61 | 60 | 60 |
| | pan, all visible | **2.4** | 16 | 34 | 59 |
| | zoom | 7.5 | 48 | 24 | 58 |
| | drag | 60 | 60 | 60 | 60 |
| 6,000 | pan zoomed in | 61 | 53 | 61 | 54 |
| | pan, all visible | **1.1** | 7.3 | 18 | 54 |
| | zoom | 2.8 | 30 | 9.4 | 48 |
| | drag | 54 | 60 | 60 | 60 |

**95th-percentile frame times for the worst scenario (pan with everything visible):**
- editor: 39, 140, 664 and 1,068 ms (250 / 1k / 3k / 6k items);
- snapshot: 17–19 ms throughout. Its occasional rebuild, when the view leaves the snapshot, peaked at 127–150 ms at 6,000 items.

**Prototype main-thread draw time per frame, pan with everything visible:**

| Mode | 1k | 3k | 6k |
|---|---|---|---|
| direct | 3.3 ms | 9.6 ms | 58 ms |
| cached | 1.4 ms | 4.3 ms | 15.6 ms |
| snapshot | 0.2 ms | 0.4 ms | 0.8 ms |

**Memory:** the cached mode used 2–5 MB of item bitmaps, and the snapshot one 10 MB bitmap at this size. Loading a scene took the editor 54–247 ms, and the prototype 6–69 ms (direct) or up to 730 ms (cached, which draws every bitmap).

## What the numbers say

1. **The editor's slow case is raster, not JavaScript.**
   - The editor's slow frames on the everything-visible pan run no script at all: 2.6 s of waiting in 30 frames, 4 ms of style/layout, 0 ms of script.
   - The main thread waits for the compositor to finish rasterizing the previous frame. At 1,000 items the world layer holds 25,575 DOM nodes (about 25 per item) of SVG and text, and a pan re-rasterizes all of it.
   - So the audit's RP3 JavaScript fixes won't fix this case; they target edits, not panning.
2. **No cheap CSS fix found** (1,000 items, everything-visible pan):

   | Change | fps |
   |---|---|
   | none (baseline) | 7.8 |
   | `will-change: transform` on the world layer | 11.6 |
   | handles hidden | 8.1 |
   | shadows removed | 8.0 |
   | grid hidden | 7.9 |

   `will-change` frees the main thread entirely, but the compositor stays slow.
3. **A canvas that redraws everything only moves the wall.**
   - Direct drawing is far faster up to about 1,000 visible items.
   - At 3,000 it hits the same limit (16 fps), with only 9.6 ms of main-thread drawing: the GPU raster of thousands of text runs is the cost again.
4. **Excalidraw's per-item cache helps panning but hurts zooming.**
   - Each zoom step redraws every visible item's bitmap (zoom at 6,000: 9.4 fps, frames up to 875 ms).
   - Excalidraw softens this by reusing stale bitmaps while a zoom is in progress.
5. **The technique that scales is not redrawing what didn't change.** The snapshot mode's cost per pan frame is one blit, whatever the item count. Drags stay at 60 fps because only the dragged item is redrawn.
6. **Zoomed in, nothing to gain.** With about a dozen items on screen, every renderer holds 60 fps at every size, the editor included.
7. **WebGPU:** nothing here needs it.
   - A 2D canvas plus a snapshot keeps every scenario at 48–60 fps up to 6,000 items.
   - WebGPU would pay off only for redrawing very many items every frame: a morph between two very large slides, or more than about 10k visible items changing at once. Text is the hard part there (glyph atlases or SDF fonts).

## Caveats

- **The prototype draws simplified items.** It has none of:
  - rich-text runs, code highlighting, grid tables, images, frames and slides;
  - selection handles, presence cursors or the minimap;
  - hit testing.

  The editor numbers include all of those. The gap at "zoomed in" (both at 60 fps) suggests this doesn't change the picture, but a real renderer will cost more than the prototype.
- **Real projects already reach these sizes.** Your largest local project has 1,353 items: a 203-slide deck with 728 text boxes, 256 rectangles, 60 images, 53 code blocks, 14 grid tables and 39 tables. Zoomed out over the whole deck, it is in the range where the editor measured 7.7 fps (1,000 items). Its text, images and code are heavier than the synthetic mix, so expect it to be slower, not faster. Zoomed into a slide, it stays at 60 fps.
- **Partial view of the GPU.** Long Animation Frame entries don't show the GPU process. The "wait" share is read as compositor time, because no script ran and `will-change` moved it off the main thread.

## Recommendation

Don't rewrite the editor onto a canvas (and not onto WebGPU). Add a canvas **overview layer** instead:

- **When it's on:** the canvas has more than about 300 items in view, or the zoom is below about 35%.
- **What it does:**
  - hides the DOM item layers;
  - shows a canvas snapshot of the scene drawn from the store;
  - pans and zooms that snapshot the way the prototype does;
  - draws text below a few screen pixels as grey bars, as Figma and Miro do. At those zoom levels, rich text and code don't need full fidelity.
- **When it's off:** zoomed in, the DOM editor stays exactly as it is, with editing, text, iframes, accessibility and export untouched.
- **Interaction:**
  - a press over an item at overview zoom hit-tests on the store's geometry (the helpers exist);
  - a drag uses the snapshot-minus-item trick, measured at 60 fps here.

The result: overview panning and zooming go from 1–8 fps to about 50–60 fps at 1,000–6,000 items. The cost is one canvas renderer per element type at reduced detail, plus the switching and hit-testing logic. That's an M-to-L job, far smaller than a full canvas editor.

## Built: the canvas overview layer (2026-12-14)

The recommendation is built in `client/src/app/features/editor/features/overview/`. It differs from the sketch above in one way: interaction never leaves the DOM. Nothing is hit-tested and acted on from store geometry; the canvas only decides which items to put back in the DOM, and the DOM does the rest.

**Switch-over.** The overview takes over below 35% zoom with at least 150 items near the view, and hands back above 40% or under 100 items. All four numbers are in `overview.constants.ts`; `OVERVIEW_ENTER_ZOOM` is the one to raise as more of the editor moves to canvas. It takes over only once the tiles cover the view, so no gaps ever show. `localStorage['dd-overview'] = 'off'` turns it off for comparisons.

**Tiles.**
- The scene is drawn into 512 px tiles at zoom levels √2 apart, rendered from the live render views with the export's own renderers (`renderShape`, `renderTable`, `renderSequence`).
- Rich text, code, grids, pictures, tables and sequence diagrams therefore look as they do in the DOM. Pictures use ≤ 512 px thumbnails, and fonts are embedded as in the PNG export.
- The tiles sit in one canvas inside the world, under every DOM layer, so they pan and zoom in the same frame as the DOM.
- **While the view moves:** only missing on-screen tiles render, one at a time, and the current level is kept while it is close enough.
- **Once still:** the ring around the view and the exact level follow.

**What stays DOM.**
- **Always DOM:** the selection, the inline edit, the draft, live frames, videos and GIFs.
- **Changes:** anything that changed since the tiles were drawn (moved, restyled, added, deleted, also by collaborators). It goes back into the tiles once it has been still for 400 ms with no gesture running.
- **The pointer:** the items under it, so a press lands on the real element. A press that beats the hover is re-sent to the element once it is rendered.
- **Stacking:** each DOM item brings along whatever is drawn above it and touches it, measured for lines by their course rather than their box, so stacking stays exact.
- **Old spots:** where a DOM item used to be in the tiles, a patch is drawn from the settled scene without it, so nothing shows twice and nothing lingers.

**Fallbacks.**
- **Huge DOM set:** past 500 items (for example a select-all), the overview steps aside and the DOM draws everything, as before.
- **Bulk change:** more than 60 unselected items changing at once (theme switch, project reload) does the same until the tiles are redrawn.

**Measured** (production build, synthetic scene, 506 × 719 canvas). At the time, the browser pane capped any viewport change at about 34 fps, idle at 60.

| | 1,000 items, DOM | 1,000 items, overview | 3,000 items, DOM | 3,000 items, overview |
|---|---|---|---|---|
| Pan, everything in view | 5.3 | 35.3 | 2.6 | 34 |
| Pan at 20% zoom (new tiles keep rendering) | 31.6 | 33.8 | 35.3 | 33.9 |
| Zoom sweep 6% → 100% → 6% | 15.4 | 12.6 | – | – |
| DOM nodes in the world, everything in view | 25,577 | 64 | 81,995 | 64 |

The zoom sweep crosses the switch-over line twice in two seconds. Each crossing builds or drops the DOM at once, which is why the sweep is a little slower than plain DOM.

**Checked by hand** in the guide sandbox:
- The tiles match the DOM side by side. Table nodes come out a few pixels taller, from the export's table renderer.
- Hover promotes just the item under the pointer.
- Clicking selects through the real DOM, and its toolbar opens.
- Dragging an unselected shape grabs it in one motion, and it settles back into the tiles after the drop with no ghost left behind.
- Selecting and deselecting no longer churn the relationship lines (they are now keyed by what the tile draws).

**Not done yet.**
- **Fonts and switching:**
  - Fonts load per tile. Tiles take 15–40 ms each, about 5 ms of it fonts.
  - Pre-drawing tiles near the switch-over zoom would make the first zoom-out seamless.
- **Not measured:**
  - The user's 1,353-item deck: the local session was signed out.
  - DPR 2 screens.
  - Images, code blocks and sequence diagrams at scale.

## Re-running

See `tools/render-bench/README.md`.
