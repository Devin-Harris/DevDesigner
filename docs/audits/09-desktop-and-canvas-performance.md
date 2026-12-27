# 09 - Performance audit, round 3 (desktop app and canvas)

Date: 2026-12-27 · Code at `8799a7f` (main, clean tree) · Follows [06-performance-round2.md](06-performance-round2.md). Audit 08 (`08-canvas-rendering-profile.md`) is on the unmerged `perf/canvas-overview` branch.

**Status: RD1, RD2, RD3, RD5 and RD6 are done, and RD4 was solved another way. RD7, a new desktop release, is open. Results are in [section 8](#8-results).**

Goal: make DevDesigner as fast as possible, the desktop app first, and decide whether moving from Electron to Tauri would help.

Sections 1 to 7 are the audit as written before the fixes: their "after" numbers come from prototypes in a separate clone. Step ids are `RD<n>`.

---

## 1. Summary

**One bug causes most of the slowness: every slide thumbnail draws the whole canvas.** Opening the stress-test project uses 6.9 GB of memory in the page process and freezes it for up to 7.7 s. With the prototype fix it uses 171 MB, and the longest freeze is 0.3 s. A real 173-thumbnail deck goes from 3.4 GB to 0.4 GB.

**The desktop app can open about twice as fast** (1.75 s to about 0.9 s until the project is on screen) by bundling the server into one file and loading the page while the server starts.

**Stay on Electron.** On Windows, Tauri draws with the same Chromium engine, and the Node server would still have to ship. The time and memory measured here are mostly in our own code. See section 6.

| Rank | Step | What | Measured gain | Effort | Risk |
|---|---|---|---|---|---|
| 1 | RD1 | Slides draw only what is on them; thumbnails skip animation steps | 6.9 GB → 171 MB; 7.7 s freeze → 0.3 s | S/M | Low/M |
| 2 | RD2 | Bundle the desktop server, load the page in parallel | Project on screen 1745 → about 908 ms | M | M |
| 3 | RD3 | Cheaper drag and typing | Drag JS per frame 9.9 → 6.0 ms | S, then M | Low, then M |
| 4 | RD4 | Merge `perf/canvas-overview` after smoothing the switch | Zoomed-out pan 51 → 58.5 fps; on a slow CPU 24.6 → 60 | M | M |
| 5 | RD5 | Projects screen loads only visible cards | Today: all 45 projects downloaded at once. Fix not prototyped | S/M | Low |
| 6 | RD6 | Smaller workspace download and install | Not prototyped | S/M | Low |
| 7 | RD7 | Ship a new desktop build | The installed app predates round 2 | S | Low |

---

## 2. How it was measured

- Windows 11, 16 logical CPUs, 2560×1032 window at 100% scaling, 60 Hz. "Slow CPU" means Chromium's 4x CPU throttle.
- The packaged app was built from `8799a7f` and driven over the Chrome DevTools Protocol, using copies of a dev database.
- **Stress Test:** a synthetic project with 2,096 elements and 180 tables. **Real deck:** 1,314 elements, 39 tables, 173 thumbnails.
- Startup figures are medians with the files already in the OS cache, unless marked "first launch".

Limits:

- One fast Windows machine. macOS, Linux, 4K screens and high-refresh screens were not measured.
- The RD2 "after" numbers come from a minimal shell with no menu and no updater. Expect the real app to be a little slower.
- Presenting, exporting and many people editing at once were not timed.
- The prototypes were not run through `npm run verify` or the test suites.

---

## 3. Opening a project

| | Page memory | Longest freeze | Total time frozen |
|---|---|---|---|
| Stress Test, today | 6,855 MB | 7.7 s | 11.8 s |
| Stress Test, culling + picture-only thumbnails | 171 MB | 0.3 s | 0.7 s |
| Real deck, today | 3,356 MB | 5.9 s | 9.4 s |
| Real deck, culling only | 419 MB | 0.7 s | 2.6 s |
| Real deck, culling + picture-only thumbnails | 373 MB | 0.4 s | 2.2 s |

### Cause

`contentForFrame` (`client/src/app/features/editor/helpers/frame-contents.helper.ts:196`) treats anything that belongs to no slide as part of **every** slide:

```ts
const mine = (slideId) => !slideId || slideId === frameId;
```

`buildDiagramSvg` then draws all of it, including what falls outside the slide. In the Stress Test each thumbnail held about 31,000 SVG elements, almost all of them invisible. The cost is (number of slides) × (size of the canvas).

Three things make it worse:

- Thumbnails also draw every animation step (`stepSvgs`, `mixSvgs`, `scrolls`), which they never show (PR-4, RP1.18, never done).
- Thumbnails render even while the slides panel is closed.
- `inputs()` rebuilds whole-project Maps for each frame.

Presenting, export and project previews call the same helper, so they carry the same extra content.

### RD1: fix

1. In `contentForFrame`, keep free content only where it overlaps the frame, with a small margin. `itemsWithin()` in `slide-render.service.ts` already follows this rule.
2. Add `render({ picture: true })` for thumbnails: no steps, mixes or scrolls.
3. Render thumbnails only while something shows them, and hoist the Maps out of `inputs()`.

**Safety check:** with step 1 alone, all 173 thumbnails of the real deck were pixel-identical to today's. Stress Test thumbnails were not compared.

**Handle before shipping:** the prototype drops a relationship line whose two tables are both off the slide but whose route crosses it. Test the line's route, not just its tables.

**Don't include:** shrinking pictures inside thumbnails. It changed 12 of 173 thumbnails and saved little.

---

## 4. Desktop startup

Time from process start, Stress Test open:

| | Page starts loading | First content | Project on screen |
|---|---|---|---|
| Today | 1106 ms | 1474 ms | 1745 ms |
| Bundled server, same order | 718 ms | 1374 ms | 1421 ms |
| Bundled server + page in parallel | 167 ms | 580 ms | 908 ms |

First launch of the packaged build: window at 852 ms, server listening at 1578 ms, first content at 2014 ms.

### Causes

- **The server is about 13,400 separate files** inside an 89.6 MB archive. Of its roughly 705 ms boot, about 265 ms is finding modules and about 140 ms is compiling them. One bundled file boots in 427 ms, or 380 ms with Node's compile cache.
- **Startup runs strictly in order** (`desktop/src/main.ts`, `start()`): window, server, sign-in, then the page.
- **Readiness is polled every 250 ms** (`desktop/src/server-host.ts:83`), which wastes up to 250 ms per launch.

The compile cache alone, without the bundle, made boot **slower** (894 ms). Don't add it first.

### RD2: fix

1. Bundle the server with esbuild in `desktop/scripts/stage.mjs`, keeping `better-sqlite3` external. The glob lists in `server/src/platform/database/data-source.ts` must become explicit entity and migration lists.
2. Replace the poll with a "ready" message from the server process.
3. Serve the client from the Electron side so the page loads at once, and hold its API calls until the server is ready and signed in.
4. Turn on the compile cache, now that there is one file to cache.

Do steps 1 and 2 first: they are contained. Step 3 changes the page's origin and sign-in order, so it needs its own testing (cookies, content security policy, realtime, `devdesigner://` links, restore after a failed upgrade).

The bundle also lowers server memory from 196 to 157 MB.

---

## 5. Working on the canvas

On this machine most actions already run at 60 fps. The slow-CPU column shows what a weaker laptop would feel. All rows use the Stress Test with RD1 applied, except dragging, which was measured on main.

| Action | Normal | Slow CPU | JS per frame (normal / slow) |
|---|---|---|---|
| Pan | 60 fps | 60 fps | |
| Zoom out | 60 fps | 43.9 fps | |
| Pan while zoomed out | 51 fps, worst frame 250 ms | 24.6 fps | |
| Type in a text element | 59 fps | **15.7 fps** | 6.5 / 51.6 ms |
| Drag an element | 60 fps | **21.6 fps** | 9.9 / 38.1 ms |
| Drag, with the RD3 quick fixes | 59.5 fps | 30.0 fps | 6.0 / 24.3 ms |

### RD3: drag and typing

Quick fixes, prototyped together:

- **`elementBox`** (`helpers/element-geometry.helper.ts`) builds a `JSON.stringify` key for every text element, several times per frame (`helpers/text-metrics.ts:284`). Cache the box per element row. The cache must be cleared when web fonts load, and rows must never be changed in place.
- **`stackLegacySlides`** (`slide-stacking.ts:95`), a migration for old files, runs on every elements change, so on every drag frame. Its `owns()` check scans all elements once per slide. Build one Set, or stop once a project is migrated.
- **`holdingFrame`** (`helpers/render/frame-scroll.helper.ts:20`) works out each element's center even when no frame clips. Return early.

Then the round-2 steps that were never done, which make up most of what is left: RP3.1 and RP3.2 (slide views, shape views), RP3.5 (clip index) and RP3.8 (minimap redraws everything each frame).

Typing was not re-measured with the quick fixes.

### RD4: zoomed-out canvas

`perf/canvas-overview` draws a zoomed-out canvas as tiles, and a trial merge into main has no conflicts.

| | Main + RD1 | Overview + RD1 |
|---|---|---|
| Pan zoomed out | 51 fps | 58.5 fps |
| Pan zoomed out, slow CPU | 24.6 fps | 60 fps |
| DOM nodes, zoomed out | up to 37,720 | 567 |
| Zooming out, slow CPU | 43.9 fps | **17.3 fps**, worst frame 633 ms |
| Page memory | 362 MB | 540 MB |

The switch to tiles is a visible hitch on a slow CPU. Before merging, draw the first tiles over several frames and cap tile memory.

### Projects screen (RD5)

`project-thumbnail.service.ts` downloads the full graph and pictures of every project as soon as the screen opens: all 45 on the test database. The previews are kept in memory only, so every launch repeats it. Load only visible cards, and store finished previews on disk keyed by project revision.

### Download and install size (RD6)

- `workspace.component.ts:6` imports the 128 KB home page, which the desktop app never shows. Load it on demand.
- Slides are 481 KB of the 1,556 KB workspace route. Load the parts that only presentations need on demand.
- 19.8 MB of the packaged app is the `sentry` command-line tool, pulled in by `@sentry/bundler-plugins`. Nothing at runtime should need it, so exclude it from the package (check first), or let the RD2 bundle replace the server's `node_modules`.

### What is already fast

- Local edits take 1.8 ms at the server, and re-reading a 1.4 MB project takes about 2 ms.
- The three database queries checked all use indexes.
- Idle CPU use is about 0%.
- The first read of a large project takes about 165 ms. Reading the last-open project during startup would hide that.

---

## 6. Electron or Tauri

**Recommendation: stay on Electron.** This section is reasoning plus Tauri's documentation. No Tauri build was measured.

| | Electron today | Tauri |
|---|---|---|
| Engine on Windows | Chromium | WebView2, also Chromium |
| Engine on macOS / Linux | Chromium | WebKit, so a second engine to test and tune |
| NestJS server + `better-sqlite3` | Runs inside the app | Ships as a separate Node program, or is rewritten in Rust |
| Shell process | 106 MB | Smaller |
| Install size | 464 MB, 235 MB of it Electron's main program | Much smaller on Windows, though Node still ships |

- After RD1, most of what remains is the page itself, and on Windows that would run on the same engine.
- Moving means rewriting the updater, menus, file and link handling, backups and sign-in.
- Tauri would clearly win on download size. If that becomes the goal, revisit it after RD2, because a one-file server is also what a Tauri version would need.

Sources: [Tauri webview versions](https://v2.tauri.app/reference/webview-versions/), [Node.js as a sidecar](https://v2.tauri.app/learn/sidecar-nodejs/), [report of similar memory use on WebView2](https://github.com/tauri-apps/tauri/issues/5889).

---

## 7. Suggested order

1. **RD1** on its own. It is the largest gain, and it helps the web app too.
2. **RD3 quick fixes**, then **RD2** steps 1 and 2.
3. **RD7:** ship a desktop build. The copy installed on the dev machine dates from 2026-11-23, before the round-2 work, so none of those gains have reached it.
4. **RD2** steps 3 and 4, then **RD5**, **RD4** and **RD6**.
5. The remaining RP3 steps, re-measured one at a time.

Add a regression check with RD1: a deck with a lot of free canvas content, asserting that a slide's SVG stays small.

---

## 8. Results

Measured on 2026-12-27 with the finished code, on the same machine and projects as section 2. "Before" is `8799a7f`. "Slow CPU" is the 4x throttle.

| | Before | After |
|---|---|---|
| **Opening a project** | | |
| Stress Test: page memory / longest freeze | 6,855 MB / 7.7 s | 158 MB / 0.3 s |
| Stress Test with its 40 thumbnails on screen | 7,474 MB / 12.8 s | 259 MB / 0.3 s |
| Real deck, 173 thumbnails | 3,356 MB / 5.9 s | 391 MB / 0.3 s |
| Presenting 16 slides of the real deck: page memory | 2,913 MB | 775 MB |
| **Desktop start** (median, project open) | | |
| Page starts loading | 1091 ms | 170 ms |
| First content | 1458 ms | 603 ms |
| Project on screen | 1708 ms | 984 ms |
| **Canvas, slow CPU** | | |
| Type in a text element | 15.7 fps | 46.5 fps |
| Drag an element | 21.6 fps | 44 to 54 fps over four runs |
| Pan while zoomed out | 24.6 fps | 49 fps |
| **Canvas, normal speed** | | |
| Pan while zoomed out: worst frame | 250 ms | 50 ms |
| **Projects screen** (45 projects) | | |
| Projects downloaded on opening it | 45, plus 81 pictures | 5, then 0 on the next launch |
| Page memory | 470 MB | 117 MB, then 78 MB |
| **Size** | | |
| Installed app | 461 MB | 396 MB |
| `app.asar` | 89.6 MB | 23.7 MB |
| Workspace route, JavaScript | 1,556 KB | 1,265 KB |

### What was checked

- **Thumbnails:** all 40 in the Stress Test are pixel-identical. In the real deck 124 of 173 are. The other 49 differ only in code blocks, whose text sits up to 0.39 px differently: the old build measured it before the code font had loaded.
- **Screens:** 16 presented slides and 11 deck screens (focus, layouts, themes, transitions, animations) are pixel-identical.
- **Desktop:** first launch, relaunch, upgrade with a backup, and the packaged MCP server work.

**Not checked:** macOS, Linux, 4K or high-refresh screens, a server that fails to start, and exporting a large deck.

### RD4: why the overview branch was not merged

With RD1 and RD3 in, the plain canvas was measured against `perf/canvas-overview` on the slow CPU. Zooming out a second time ran at 16 fps with an 883 ms freeze on the branch, because each tile is drawn on the main thread.

The cause of the slow canvas was simpler. It drew a margin of 75% on every side, 6 times the visible area, however crowded the canvas was. `cullArea` in `canvas-view.helpers.ts` now uses 25% once the wide area would hold more than 200 items:

| Zoomed out, slow CPU | Before (RD1 + RD3) | Overview branch | Smaller margin |
|---|---|---|---|
| Pan | 35.5 fps, worst 983 ms | 55.6 fps, worst 34 ms | 51.8 fps, worst 167 ms |
| Zoom in | 19 fps, worst 350 ms | 31.4 fps, worst 400 ms | 37.4 fps, worst 100 ms |
| Zoom out again | 32.2 fps, worst 433 ms | 16.3 fps, worst 883 ms | 42.8 fps, worst 234 ms |
| Page memory | 549 MB | 583 MB | 227 MB |

The branch still pans best once its tiles exist, and it is the only way to zoom out past 20%. Pick it up again if canvases of several thousand items become common, and draw the tiles in a worker first.

Adding off-screen items a few per frame was also tried and dropped: every change repaints the whole layer, so many small steps cost more than one medium one.

### Left out

- **Minifying the server bundle:** it saves about 15 ms and makes error logs unreadable.
- **The rest of the slides code:** its services are tied into the editor. The panels are what loads on demand.
- **Reading the last project during startup** (section 5, "What is already fast"): not tried.
