# 06 - Performance audit, round 2 (client, server, MCP)

Date: 2026-12-12 · Code at `4be60d3` (main, clean tree) · Follows [02-performance.md](02-performance.md) (round 1, 2026-11-09, all waves done; see [NOT-DONE.md](NOT-DONE.md)).

Plan step ids in this file are `RP<phase>.<n>`. Finding ids keep the reviewer's prefix:

| Prefix | Area |
| --- | --- |
| `PS` | Server and database |
| `PN` | Client network, caching and load |
| `PR` | Client rendering, CPU and memory |
| `PM` | MCP server |

Security round 2 is [05-security-round2.md](05-security-round2.md). The order of the two passes, and who owns which shared files, is in [07-master-plan-round2.md](07-master-plan-round2.md).

---

## 1. Summary

The round-1 fixes still hold. Confirmed in code:

- viewport kept out of `schema` and stored locally;
- `moveItemsLocal`;
- the per-element shape-view cache and the route cache;
- per-project revision ETag with a pre-gzipped graph LRU;
- echo suppression;
- `?return=none`;
- the access cache;
- media out of SQLite with Range/206;
- presence gated on peers;
- OnPush and zoneless everywhere.

Most of the new cost comes from features added since 2026-11-19: slide blocks, scrollable and clipping frames, smart guidelines, desktop sync, shared-with-me, and the MCP presentation tools. It also comes from a few write paths that never moved onto `/batch`.

**Biggest perceived-speed wins (client)**

1. **Slide views re-introduced a whole-canvas cascade** (PR-1). `slideViews` reads every element and table through `slideFloor`, and it has no `equal`. With a deck on the canvas, every drag frame or keystroke re-runs about 25-35 O(N) passes, and every slide block's child components re-check.
2. **Themed slide content defeats the shape-view memo** (PR-2). `$token` colors (which the MCP is told to use) and placeholder/layout copies are rebuilt as new objects on every pass, so the identity fast path never hits.
3. **Hovering with a draw tool rebuilds every snap target on every mouse move** (PR-3, new with guidelines).
4. **Slide thumbnails do O(frames × N) work after every pause** (PR-4) and render animation steps they never show.
5. **Startup is a 3-stage waterfall** (PN-2): editor chunk, then `GET /projects`, then `GET /projects/:id`. On the hosted web build, every request also pays a CORS preflight that is never cached (PN-1).
6. **Multi-delete is one DELETE per item, one after another** (PN-3). Deleting a 30-item slide takes 30 round trips plus 30 broadcasts.

**Biggest server-load wins**

1. **Desktop sync** (PS-1, PN-13, PS-16):
   - Each desktop polls the cloud project list twice every 10 s.
   - It re-downloads a **full export with every media file base64-encoded** on every remote edit burst.
   - Forwarded GETs never use the ETag.
   - The desktop rewrites `baseSchema` every 10 s, and its UI polls 3 endpoints every 5 s.
2. **Every edit rewrites the whole `projects` row**, `themesJson` included (up to 10 MB), as a second commit outside the edit's transaction (PS-2).
3. **The MCP on prod (HTTP mode) keeps no state** (PM-2):
   - It never gets a 304 or an image-cache hit, and undo never works.
   - Every write still pays 2 extra full-graph downloads for a journal that is thrown away (PM-3).
   - Creating a 10-slide deck takes about 110 sequential requests (PM-1).
4. **Graph-cache thrash** (PS-4). Caching an owner's entry evicts the viewer's entry for the same revision, and each pan also evicts the project's entry.
5. **Quadratic admin storage query** (PS-3): there is no index on `elements.fileId`.

**Tokens (MCP)**: the tool list is **92 tools / about 165 k chars (about 45 k tokens)** per session. 55 % of it is prose, and one 11.6 k-char slide-item schema appears 3 times (PM-4). Every result is pretty-printed, which adds about 43 % (PM-5).

**Bundle**:

- Initial bundle: **937 kB raw / 235 kB transfer** (round 1: `main` 777 kB).
- Editor chunk: **1.28 MB** (round 1: 916 kB).
- About 150 kB of editor code reached `main` through `app.config` providers (PN-10).
- Deck-compare's `@defer` doesn't split it, because a barrel re-exports it (PN-11).
- The budget was raised to 1.1 / 1.2 MB, against round 1's ~600 kB target.

---

## 2. Method

Four reviewers worked in parallel (server and DB, client network, client rendering, MCP), all read-only. What they did:

- Traced the code on every hot path.
- Ran `EXPLAIN QUERY PLAN` on a read-only copy of the dev database.
- Micro-benchmarked compiled server code (validation, mapping).
- Ran a fresh `ng build --stats-json` into the scratchpad.
- Compiled the MCP and measured its `tools/list`, resvg render times, journal memory and response sizes with an in-memory MCP client.

I re-checked the headline findings myself against the source:

| Finding | Where it was checked |
| --- | --- |
| PR-1 | `canvas-view.service.ts:92-117` |
| PR-3 | `draw-tool.service.ts:96-108` |
| PR-5 | `project-history.feature.ts`, which has no reset |
| PN-4 | `flushBatch` reads `store.projectId()` at flush time |
| PN-13 | `core/sync/sync.service.ts:7,27-33` |
| PS-2 | `revision-store.ts` |
| PS-4 | `graph-cache.ts:104-110` |
| PM-2 | `http.ts:80`; `tools.ts:189,218,229` |
| PM-8 | `batch.ts:76` |

Per-frame and per-gesture costs on the client are estimates from reading the code. No profiler traces were taken. RP0 re-runs the round-1 P0 harness to confirm them before anyone writes code.

---

## 3. Findings index

Impact: **H** high, **M** medium, **L** low. Effort: **S** < 1 day, **M** 1-3 days, **L** > 3 days.

### Server and database

| ID | Finding | Impact | Effort | Step |
| --- | --- | --- | --- | --- |
| PS-1 | Desktop sync polls the cloud list twice every 10 s, pulls a full export with media per remote edit, and forwards GETs without `If-None-Match` | H | M | RP1.12, RP5.2 |
| PS-2 | Revision bump (every edit), viewport and `lastOpenedAt` rewrite the whole `projects` row incl. `themesJson`, as a separate commit | H/M | M | RP2.8, RP5.1 |
| PS-3 | Admin storage/hygiene orphan query is O(images × elements); no `elements.fileId` index | H (admin) | S | RP1.1 |
| PS-4 | Graph cache `set()` evicts the other access level's entry for the same revision; viewport save evicts the cached graph | M | S | RP1.2 |
| PS-5 | `GET /shared/:token` runs 3 SELECTs, an UPDATE and an analytics event on every call, 304s included | M | S | RP1.3 |
| PS-6 | Big synchronous transactions (import, mirror, clone, 2k batch, analytics purge) block the event loop, and nothing measures it | M | S/M | RP0.2, RP1.9, RP2.9 |
| PS-7 | Batch: one query-builder UPDATE per row, `SELECT *` for delete checks, ~30 µs `validated()` per entry | M | M | RP1.10, RP2.9 |
| PS-8 | Project list selects every column (`themesJson` too) and has no ETag | M | S | RP1.4 |
| PS-9 | socket.io per-socket deflate context (~200-300 KB each); cursor fan-out per sample | M | S/M | RP1.11, RP3.12 |
| PS-10 | Self-host/desktop static client: `maxAge: 0`, mounted before `compression` | M (self-host) | S | RP1.13 |
| PS-11 | Uploads hash each file 4 times and read it back from disk, all on the event loop | M/L | S | RP1.14 |
| PS-12 | Missing composite/sort indexes (`(projectId, zIndex)` etc.), `project_images(sha256)`, `shared_project_visits(shareLinkId)`; two redundant indexes | L/M | S | RP1.1 |
| PS-13 | Single creates read the full project row, then save + re-SELECT (~8 statements) | L/M | S | RP1.10 |
| PS-14 | JWT verified twice per request; API-token DB lookup on every MCP call; maps that only grow; dead `readProject` | L | S | RP1.15 |
| PS-15 | Pragmas: no `journal_size_limit`, `mmap_size`, `PRAGMA optimize`; 64 % free pages in dev DB; boot-time scans | L | S | RP1.16 |
| PS-16 | Desktop sync `goLive` rewrites `sync_links.baseSchema` every 10 s even when nothing changed | M (desktop) | S | RP1.12 |
| PS-17 | Thumbnail graph GETs count as `project.opened` and touch `lastOpenedAt` | L | S | RP4.3 |

### Client: network, caching and load

| ID | Finding | Impact | Effort | Step |
| --- | --- | --- | --- | --- |
| PN-1 | Every hosted-web request pays a CORS preflight (custom headers on GETs, no `maxAge`); per-entity URLs never reuse one | H | S (M for same-origin) | RP1.5, RP4.6 |
| PN-2 | Startup waterfall: editor waits for `GET /projects`, graph fetch waits for the editor chunk | H | M | RP4.1 |
| PN-3 | Multi-delete = K sequential DELETEs on the global write chain | H | M | RP2.1 |
| PN-4 | Edits lost on tab close; staged batch sent to the **new** project on a project switch | H | S/M | RP1.20, RP2.3 |
| PN-5 | No resync after socket reconnect; client never reads `revision` | M/H | M | RP2.4 |
| PN-6 | Projects dialog refetches every card's graph and every image on each open; `ProjectSummary.revision` unused | M/H | S/M | RP4.3 |
| PN-7 | Long text/code/grid edits persisted only when the edit ends | M | S | RP2.3 |
| PN-8 | Group/ungroup, diagram zIndex, column reorder, `duplicateTable`, undo restores and the sequence starter bypass the batch/queue | M | M | RP2.2 |
| PN-9 | Theme/layout saves re-PUT the whole library and every frame's full `slide` JSON; dense slide order rewrites all slides | M | M | RP5.3 |
| PN-10 | ~150 kB editor code in `main` via `app.config` providers; budget raised to 1.1/1.2 MB | M | S/M | RP4.4 |
| PN-11 | Editor chunk 1.28 MB; deck-compare `@defer` defeated by barrel re-export | M | M | RP4.4 |
| PN-12 | Image blob failures cached forever, no eviction, videos downloaded whole (Range unused) | M | S/M | RP1.21, RP4.5 |
| PN-13 | Desktop UI polls 3 sync endpoints every 5 s forever, new arrays each time | L/M | S | RP1.12 |
| PN-14 | User-scoped caches (`UserThemesService`, thumbnails, images) survive sign-out/user switch | L/M | S | RP1.22 |
| PN-15 | Sentry chunk (430 kB raw) loaded before bootstrap | L/M | S | RP4.4 |
| PN-16 | `fonts.css` render-blocking and unhashed; no preload; every font load clears all metrics | L | S | RP4.4 |
| PN-17 | Cursor throttle is leading-edge only and emits unchanged positions | L | S | RP1.23 |

### Client: rendering, CPU and memory

| ID | Finding | Impact | Effort | Step |
| --- | --- | --- | --- | --- |
| PR-1 | `slideViews` has no `equal` and `slideFloor` scans everything, so each element/table write cascades through all slide layers | H | M | RP3.1 |
| PR-2 | Themed/placeholder/layout copies are new objects each pass; `resolveGridText` uncached; per-component re-filtering | H | M | RP3.2 |
| PR-3 | Draw-tool hover rebuilds all smart-guide targets on every mouse move | H | S/M | RP1.17, RP3.3 |
| PR-4 | Slide thumbnails: per-frame `inputs()` builds whole-project Maps; renders steps, mixes and scrolls | H | M | RP1.18, RP3.4 |
| PR-5 | Undo history never reset or capped; Ctrl+Z after a project switch replays into the new project | H | S | RP1.19 |
| PR-6 | Thumbnail renderer downloads and base64-encodes every media file of every project, kept forever | H | M | RP4.3, RP4.5 |
| PR-7 | Present renders the whole deck up front and keeps every picture decoded | M/H | M | RP3.10 |
| PR-8 | Morph rebuilds, re-parses and re-sanitizes the SVG of all pairs on every animation frame | M/H | L | RP3.11 |
| PR-9 | Scrollable/clipping frames add three O(N×C) passes and new closures per change | M | S/M | RP1.17, RP3.5 |
| PR-10 | Group resize/eraser write the store once per item; slot follower writes from an effect; `applyItemMoves` always allocates | M | S/M | RP1.17, RP3.6 |
| PR-11 | `measureTextBox` forces layout inside hot loops; `listSpacing` measures per line on every change | M | S/M | RP1.17, RP3.7 |
| PR-12 | Minimap rebuilds items per change and redraws everything per pan frame | M | S | RP3.8 |
| PR-13 | `shownElements()` is a method, called several times per arrow-drag frame | M | S | RP1.17 |
| PR-14 | Pen draft copies the stroke per sample and goes through the full `shapeViews` pipeline | M | M | RP3.9 |
| PR-15 | Eraser runs the full hit test before the bbox reject | L/M | S | RP1.17 |
| PR-16 | Connector objects rebuilt each pass; selection change recomputes routes | L/M | S/M | RP3.8 |
| PR-17 | Home showcase keeps running off-screen and in hidden tabs | L/M | S | RP1.17 |
| PR-18 | Missing `pointercancel` cleanup; PDF export holds every page as a data URL | L | S | RP1.17 |
| PR-19 | O(k·N) `find`/`includes` at gesture start and end | L | S | RP3.6 |

### MCP server

| ID | Finding | Impact | Effort | Step |
| --- | --- | --- | --- | --- |
| PM-1 | `create_presentation` / design switches ≈ 110 sequential requests (layout items POSTed one by one; a graph GET per slide) | H | M | RP6.3 |
| PM-2 | HTTP mode (prod) builds a new API client + journal per request: no 304s, no image cache, undo always empty | H | S/M | RP6.1 |
| PM-3 | Journaling adds 2 graph round trips per write (also on failures), stores full snapshots (~84 MB for 25 entries of a 1.4 MB graph) | H | M | RP6.2 |
| PM-4 | Tool list ≈ 45 k tokens; `slideItem` schema ×3; prose 55 % | H (tokens) | M | RP6.4 |
| PM-5 | Pretty-printed results (+43 %); `get_project_summary` unbounded; export puts base64 media into context | H (tokens) | S | RP1.24 |
| PM-6 | Sequential per-item creates: `connect_items`, `auto_layout`, deferred relationships, columns, undo restore | H (large inputs) | S/M | RP1.24, RP2.6 |
| PM-7 | `render_preview`: system-font scan per render (370-420 ms warm, 5 s cold), fetches every project image, 1280 px default | M | S | RP1.24 |
| PM-8 | Batch writes don't send `?return=none` | M | S | RP1.24 |
| PM-9 | API client has no timeout, retry/backoff, 429 handling or keep-alive agent | M | S | RP1.24 |
| PM-10 | No local graph model, so each write downloads the whole graph again | M/L | M/L | RP6.5 |
| PM-11 | No bulk `add_elements`, so agents loop `add_shape`/`add_text` | M | M | RP6.4 |
| PM-12 | Redundant fields in check_layout/find_items/get_items_detail/list_presentations | L/M | S | RP1.24 |
| PM-13 | 304 path re-parses the cached text every time | L | S | RP6.2 |
| PM-14 | Images sent as base64 JSON and re-uploaded every time | L | S | RP1.24 |
| PM-15 | HTTP endpoint: no response gzip, no per-token in-flight cap, no request timeout | L | S | RP1.24 |
| PM-16 | O(n²) overlap/unit building (fine up to ~8k items) | L | — | none |

---

## 4. Detailed findings

Only the evidence needed to act is listed. Line numbers are at `4be60d3`.

### 4.1 Server and database

**PS-1 — desktop sync (High).**

Evidence:
- `server/src/platform/sync/sync.service.ts:47` sets `SYNC_INTERVAL_MS = 10_000`.
- `refreshMirror` (`:515-528`) runs `remoteRevision()`, which lists projects, then `client.exportProject()`, then `writeMirror`.
- `remoteRevision()` (around `:644`) lists projects again.
- `remote-client.ts:65-75` makes the list two GETs (active + archived).
- `exportProject` embeds every file (`projects.service.ts:211-213`).
- `mirrorProjectContent` deletes and re-inserts everything.
- `sync-forward.interceptor.ts:64-69` never passes `If-None-Match`, although `RemoteClient.forward` supports it (`remote-client.ts:104,115`).
- Every forwarded request counts against the 600/min API-token limit.

Fix:
- Mirror from `GET /projects/:id` with the stored ETag.
- Fetch only media whose sha256 the mirror lacks.
- Poll a cheap revisions endpoint (`GET /projects/revisions?ids=`) or a list ETag.
- Forward `If-None-Match`.
- Long term, apply relayed mutations incrementally.

**PS-2 — `projects` row write amplification (High for decks with custom themes).**

Evidence:
- `revision-store.ts:22` runs `UPDATE projects SET revision = revision + 1, updatedAt = …`. It is called from `realtime.publisher.ts` after the edit's transaction has committed.
- `updateViewport` (`projects.service.ts:131-141`) and `activity-touch.service.ts` `projectOpened` write the same row.
- SQLite rewrites the whole record, including `themesJson`'s overflow pages.

Fix:
- Move `themesJson` to `project_themes(projectId PK, json)`, or move the hot counters to `project_state`.
- Bump the revision inside the write transaction. That gives one commit per edit and makes it atomic.

**PS-3 — orphan query (High when admin opens Storage/Hygiene).**

Evidence: `admin-storage.service.ts:72-73` and `admin-hygiene.service.ts:42` use `NOT EXISTS (SELECT 1 FROM elements e WHERE e.fileId = i.id)`. The plan is `SCAN e` per image.

Fix: add `CREATE INDEX idx_elements_file ON elements(fileId) WHERE fileId IS NOT NULL`. It also speeds up `referencedIds()` and pruning.

**PS-4 — graph cache.**

Evidence:
- `graph-cache.ts:104-110`: `set()` calls `invalidateProject(projectId)`, which drops every key `${projectId}:${revision}:${level}`, including the same revision at another level.
- `updateViewport` (`projects.service.ts:141`) evicts on every pan save.

Fix:
- Evict only entries with a different revision.
- Keep the viewport out of the cached body (patch it in at response time), or key the entry on a viewport version.
- Add hit/miss counters.

**PS-5 — shared link visits.**

Evidence:
- `sharing.controller.ts:78` calls `recordVisit` before `graphs.respond`.
- `shared-with-me.service.ts:39-60` runs a project SELECT, then a share_link SELECT that re-hashes the token, then a visit SELECT, then an UPDATE.
- `sharing.service.ts:136` tracks `share.opened` on every call.

Fix:
- `TouchThrottle` keyed by (user, link), about 10 min.
- Carry the link id in the cached share link.
- Use one `INSERT … ON CONFLICT DO UPDATE`.
- Skip tracking on 304s.

**PS-6 / PS-7 — event-loop blocking and the batch write path.**

Background: better-sqlite3 is synchronous and TypeORM shares one connection, so a transaction runs atomically on the main thread. Every big import, mirror, clone, 2,000-entry batch, or the unbatched daily `DELETE FROM analytics_event WHERE ts < ?`, freezes all sockets and requests.

Measured: `validated(UpdateElementDto)` costs about 27-33 µs per entry. `batch.service.ts:127` issues one query-builder UPDATE per row. `:339` runs `SELECT *` for delete existence checks.

Fix:
- An event-loop delay gauge (`monitorEventLoopDelay`) on `/health/ready`.
- `insert().values(chunk).updateEntity(false)` in the import writers and clone, with bigger chunks.
- Batch the analytics purge.
- Group batch rows by changed-column set and run one prepared statement per group.
- `select: { id: true }` for delete loads.
- A fast path for `x`/`y`/`zIndex`-only entries.
- Pre-aggregate analytics mutation counts.

**PS-8 — project list.** `projects.service.ts:86-90` runs `find()` without `select`. Fix: select the summary columns, and add a weak ETag (owner + max(revision) + count + archived).

**PS-9 — realtime.** `realtime.gateway.ts:137` sets `perMessageDeflate: { threshold: 2048 }` and leaves context takeover on. Fix: add `serverNoContextTakeover`, `clientNoContextTakeover`, `level: 3`, `memLevel: 7`. Later, coalesce cursor/laser samples per room every 50 ms into one frame (needs a client change).

**PS-10 — static client.** `desktop-client.ts:16` serves with `maxAge: 0`, and `main.ts:59` mounts it before `compression` (`main.ts:101`). Fix: mount compression first (or serve prebuilt `.br`), use `immutable` for hashed assets and `no-cache` for `index.html`.

**PS-11 — media hashing.** The file is hashed in `images.service.ts` `uploadBytes`, then `fs-media-store.ts` `put` re-hashes it, `intact()` reads and hashes it, it is written, and `intact()` reads and hashes it again. Fix: pass the precomputed hash and verify by size.

**PS-12 — indexes (confirmed with EXPLAIN).**
- Temp B-tree sorts: `elements … ORDER BY zIndex` (also `nextZIndex` on every create), `sequence_messages ORDER BY y`, `lifelines ORDER BY orderIndex`, `tables ORDER BY name`. Replace the single-column `projectId` indexes with `(projectId, zIndex)`, `(projectId, y)`, `(projectId, orderIndex)` and `(projectId, name)`.
- Full scans: `project_images WHERE sha256 = ?` and `shared_project_visits WHERE shareLinkId = ?` (an FK cascade).
- Redundant: `project_images(projectId)` and `shared_project_visits(userId)`.

**PS-13 — creates.** `elements.service.ts:49`, `tables.service.ts:40` and `sequence.service.ts:60` run a full `projects.findOne` even though the guard already proved the project exists. `save()` then re-SELECTs. Fix: drop the read and use `insert().updateEntity(false)`.

**PS-14 — per-request overhead.**
- The JWT is verified in both `rate-limit.ts` `identityTracker` and `OptionalAuthGuard`; cache it on `req`.
- Add a 30 s API-token verify cache, invalidated on revoke.
- Skip info logs for 2xx/304 on high-frequency routes.
- Prune the maps that only grow (`project-revision.ts` `revisions`, `ImagesService.lastPrune`, gateway `guestCounters`/`colorCounters`).
- Delete `AccessService.readProject`.

**PS-15 — pragmas.**
- Set `journal_size_limit` to about 64 MB, `mmap_size` to about 256 MB, and run `PRAGMA optimize` periodically.
- `VACUUM` prod once.
- Gate the boot-time share-token and byteSize scans behind a "done" marker.
- A writable sqlite-web sidecar can hold the write lock and freeze the loop for up to 5 s (`busy_timeout`). Security RS1.6 makes it read-only by default.

**PS-16 — desktop link saves.** In `sync.service.ts:442-449`, `goLive` runs after every reconcile, including step `none`, and re-saves the `sync_links` row, which includes the full `baseSchema`. Fix: skip the save when nothing changed, or move `baseSchema` to its own table.

**PS-17 — thumbnails count as opens.** `analytics-request.ts` (`OPEN_ROUTE`) records thumbnail graph GETs as `project.opened` and touches `lastOpenedAt`. Fix: skip on an `X-Purpose: thumbnail` header, or use a thumbnail route (see RP4.3).

### 4.2 Client: network, caching and load

**PN-1 — CORS preflights (High on the hosted web build).**

Evidence:
- The share-token interceptor always sets `X-Guest-Id`, adds `X-Client-Id` once connected, and adds `X-Share-Token` in shared mode.
- `server/src/main.ts:123-137` has no `maxAge`, and Chrome's default is 5 s.
- Opening a project with 60 images costs 60 OPTIONS, even when the bytes come from disk cache.

Fix, in order:
- (a) `maxAge: 7200`.
- (b) Send `X-Client-Id` only on non-GET requests. Drop `X-Guest-Id` once the cookie is the only guest credential; this is shared with security RS1.7, which owns it.
- (c) Serve the API same-origin on web, through a `/api` proxy on the client host. This removes CORS and the `SameSite=None; Partitioned` cookie dependency. It also helps security (see the master plan).

**PN-2 — startup waterfall.**

Evidence:
- `workspace.component.html:2-3` mounts `<dd-editor>` only after `ProjectsStore.projects()` contains the id.
- `editor.component.ts:324-331` calls `store.load(id)` from the editor's effect.
- `WorkspaceComponent` imports `HomeComponent`, so its 124 kB comes along.

Fix:
- A tiny `GraphPrefetchService` in `main` starts `GET /projects/:id` from the URL at bootstrap, and `store.load` adopts the in-flight request.
- Mount the editor as soon as the id is known; the name comes from `graph.project`.
- Open the socket in parallel.
- `@defer` Home in the workspace.
- Keep the "project gone, go home" fallback on 403/404.

**PN-3 — multi-delete.**

Evidence:
- `editor-shortcuts.service.ts:489-508` makes one store delete per id.
- Each is an `optimistic` call, then `enqueue` on the global `writeChain` (`project-save-queue.feature.ts:86-102`).
- The server's `/batch` already supports `deletes` (`shared/src/dto/index.ts:655-664`).

Fix: `store.deleteItems({...})`, with one local `setSchema`, one history entry, one `PATCH /batch { deletes }` and one rollback.

**PN-4 — durability.**

Evidence:
- `flushBatch` reads `store.projectId()` at flush time (`project-save-queue.feature.ts:341-342`). `load()` sets the new id synchronously without flushing, so edits made less than 400 ms before a switch go to the wrong project and are then lost.
- The only `pagehide` handler saves the viewport.

Fix:
- Capture the project id when staging, and flush plus await the write chain in `load`/`loadShared`/editor destroy. This part is RP1.20, S.
- `keepalive` PATCH on `pagehide`/`visibilitychange: hidden` (64 KB cap; sync flush fallback).
- `beforeunload` guard only while writes are pending or staged.

**PN-5 — reconnect.**

Evidence: `core/realtime/realtime.service.ts:100-108` only toggles `_connected`. A grep for `revision` in `client/src/app` finds nothing.

Fix:
- Track `lastRevision` from the graph, the batch acks and events.
- The server puts `revision` in the `session` event.
- On reconnect with a different revision, refetch (a 304 when unchanged) and merge, keeping staged rows.

**PN-6 — Projects dialog.** `projects-overlay.component.ts:87-91` calls `invalidate()` on every open. `project-thumbnail.service.ts:97-114` then fetches each graph, and the picture renderer downloads and base64-encodes every image (see PR-6). See RP4.3.

**PN-7 — long edits.** `text-editing.service.ts:357-410` and `grid-table.service.ts:468` keep live edits local until `commitElementEdit`. Fix: stage `{text, runs, width, height}` after about 2 s idle, with no history entry.

**PN-8 — bypass paths.**

Evidence:
- `applyGroupAssignments` sends N parallel PATCHes outside the queue (`project-selection-methods.feature.ts:122-147`).
- Diagram zIndex (`project-elements-methods.feature.ts:548-557`).
- Column reorder (`project-tables-methods.feature.ts:563-566`).
- `duplicateTable` makes N sequential column POSTs and drops `isUnsigned`/`defaultValue`/`note` (`:382-444`). `cloneItems` already does this in one request.
- `restoreTable`/`restoreColumn` make 1+N+M+2R sequential requests (`:80-140`, `:180-269`).
- `addSequenceStarter` makes 4 sequential POSTs (`project-sequence-methods.feature.ts:180-258`).
- `duplicateSequence` is dead code.

**PN-9 — theme saves.**

Evidence:
- `DeckLayoutSyncService.saveRecords` calls `setCustomThemes([...all])`, a `PUT` of the whole library (`deck-layout-sync.service.ts:692-703`).
- Stamping writes the full `slide` object of every frame.
- Slide reorder rewrites every slide whose dense `order` shifted (`slide-card-drag.ts:356-372`).

Fix:
- Per-record `PATCH/DELETE /projects/:id/themes/:recordId`.
- A `slidePatch` merge in `UpdateElementDto`.
- Sparse ordering.

Keep the full PUT for the MCP.

**PN-10 / PN-11 / PN-15 / PN-16 — bundle and load.**

Evidence:
- `app.config.ts:24-27` eagerly binds `ProjectPictureRenderer → EditorProjectPictureRenderer` and `CodeBlockSizer → EditorCodeBlockSizer`, plus the `FontMetricsService` initializer and `sandboxInterceptor`.
- `editor/index.ts:17-18` re-exports `DeckCompareComponent` and `CompareUiState`.
- `core/telemetry/sentry.ts:12-14` imports `@sentry/angular` (with replay) before bootstrap.
- `assets/fonts/fonts.css` is render-blocking; there is no font preload; the font-metrics service clears every cache on any `loadingdone`.

Fix: see RP4.4.

**PN-12 — images.**

Evidence: in `element-images.service.ts:163-178`, a failed `blob()` resolves to `null` and stays cached; nothing is revoked or evicted; videos are fetched whole.

Fix: retry on failure (RP1.21), a byte LRU, and stream video through `<video src>` with Range (RP4.5).

**PN-13 — desktop UI polling.** `core/sync/sync.service.ts:7,27-33` reads three endpoints every 5 s. Fix:
- Read remotes and default-remote once, and again after mutations.
- Poll links only when remotes exist and the window is visible, backing off from 5 s to 30 s.
- `equal` on the signals.

**PN-14 — identity-scoped caches.** `UserThemesService.loaded` (`core/theme/user-themes.service.ts:15-25`) is set before the request succeeds and is never reset. Fix: a `SessionScope` (user id) signal that every user-scoped cache resets on. Security also needs this (CL findings in 05), and RP1.22 owns it.

**PN-17 — cursor emit.** In `pointer-gesture.service.ts:54-66`, add a trailing send and skip moves of less than 1 world px.

### 4.3 Client: rendering, CPU and memory

**PR-1 — slide views cascade.**

Evidence:
- `canvas-view.service.ts:92-117`: `slideViews` builds new `SlideView`s and calls `slideFloor`, which filters all elements and tables per shown slide.
- Downstream, all of these recompute on every write: `zoomedItems` (`:120-163`), `outerTables$`, `outerShapeViews$`, `outerConnectors$`, `outerHiddenDiagramIds$` (`:327-331`), and `slideViewLayers$` (`:334-357`, which builds new `toWorld` closures).
- They feed every slide block's `dd-canvas-*` inputs (`editor.component.html:49-140`).

Fix:
- Index content by `slideId` once.
- Compute the floor from that index.
- Add an `equal` on `SlideView` geometry, keeping the old object identity.
- Make `zoomedItems` depend on slide-owned id sets.
- Memo `toWorld` and the hidden-id Sets per view.

**PR-2 — shape-view memo defeated.**

Evidence:
- `canvas-view-shapes.ts:15-89`: `resolveThemedElements` returns new objects for every `$token` element, and grids also go through `parseGrid` and `serializeGrid` (`shared/src/slides/themes.ts:452-461`). Locked, fill and placeholder copies are spread into new objects. `offSlide` runs over all N.
- `shape-views.ts:79-84` (`sameElement`) then falls to the key-by-key slow path.
- `shape-views.ts:409-426` runs `clipFramesOf` + `holdingFrame` at O(N×C), then sorts.
- `canvas-shapes.component.ts:78-89` re-filters per instance.

Fix:
- A `WeakMap` memo of themed and variant copies keyed by (source row, theme).
- Cache `resolveGridText`.
- A stable partition instead of the sort.
- A shared clip index (see PR-9).
- Split by layer/segment once, in the service.

**PR-3 — snap targets.** `draw-tool.service.ts:96-108` sets `smartBase = null` before and after `smartEdges`, which forces `ensureSmartBase` (`canvas-snap.service.ts:250-372`) to rebuild on every idle move. Fix:
- Cache the target list in a computed invalidated by the identity of `elements()`/`tables()`/diagrams.
- Re-pick only the nearest 40.
- Skip moves of less than 1 px.

**PR-4 — slide thumbnails.**

Evidence:
- `slide-thumbnails.service.ts:84-138` runs `inputs(frame)` for every wanted frame. Each call runs `contentForFrame`, builds `new Map(elements)` and calls `placeholderGhosts` (another Map).
- `SlideRenderService.render` builds every animation step and mix (`slide-render.service.ts:306-340`), plus scrolls (`:367`) and `itemsWithin`, which does an O(N) `find` per item.

Fix:
- One index per refresh, passed down.
- `render(…, { picture: true })` that skips animations, scrolls, media and items. Reuse it for layout thumbnails and the project picture renderer.

**PR-5 — history.** `project-history.feature.ts:9-140` keeps `undoStack`, `redoStack` and `idAlias` with no cap and no reset. `load`/`loadShared` don't clear them, and entries resolve `store.projectId()` when they run. Fix: `reset()` on load, cap at 200.

**PR-6 — thumbnail media.**

Evidence:
- `editor-project-picture-renderer.service.ts:24-40,77-95` collects every image/embed in the project, even when only slide 1 is drawn.
- `element-images.service.ts:31-48,165-213` keeps blobs, object URLs, posters and data URLs forever.

Fix: collect only the drawn items' files, use downscaled data URLs (about 320 px, `createImageBitmap` + `OffscreenCanvas`), a byte LRU, and revoke on `load()`.

**PR-7 — present.**

Evidence:
- `slideshow.service.ts:75,182` renders the whole deck with embedded fonts before the first slide.
- `present-mode.component.html:11-17` keeps every step picture in the DOM, hidden only by `opacity: 0`.

Fix: render progressively, mount a window of ±1 slide, call `decode()` ahead of time, and release pictures behind the window.

**PR-8 — morph frames.** `morph-stage-frame.ts:46-127` runs this for all pairs on every animation frame: `blendElement`, `buildDiagramSvg`, regex replace, `safeSvgFragment` (`DOMParser` + attribute walk + `importNode`), then `replaceChildren`. Paired images re-parse their base64 data every frame. Fix:
- Parse once per pair, then update transform, opacity and geometry attributes on persistent nodes.
- Rebuild markup only for pairs whose layout changes (text reflow, code, grid).
- Persistent `<image>` nodes.

**PR-9 — frame scroll.** `frame-scroll.service.ts:62-68,163-173` repeats the clip/holder pass twice more, and `offsetOf$`/`transformOf$` (`:71-94`) return new closures on every write. Fix:
- One shared `clipIndex` with an `equal`.
- Stable functions.
- An early exit when no element is `scrollable` or `clipContent`.

**PR-10 — per-item writes.**

Evidence:
- `group-transform.service.ts:155-217` calls `patchElementLocal` per item per frame.
- `draw-tool.service.ts:271` writes once per erased stroke.
- The `slotFollower` effect (`layout-placeholders.ts:282-320`, wired at `canvas-view.service.ts:503-509`) writes from inside an effect.
- `item-moves.helper.ts:24-31` always allocates.

Fix:
- `patchElementsLocal(Map)` for a single `setSchema`.
- Run the follower only after the gesture ends.
- Return the input unchanged when nothing moved.

**PR-11 — text measurement.**
- `text-metrics.ts:54-118` forces layout. It runs in group resize (`group-transform.service.ts:184`), text resize (`element-resize.ts:59,214`), typing (`text-editing.service.ts:489,646`, `rich-text-input.ts:132`) and `deck-layout-sync.service.ts:571`.
- `listSpacing` (`group-transform.service.ts:268-294`) measures per line.
- `baselineInLine` (`text-layout.ts:19-30`) is uncached.

Fix: an LRU keyed by (text, runs hash, font, size, weight, italic, line height, width), cleared on font load. Measure once at the start of a group resize and scale from there.

**PR-12 — minimap.**
- `canvas-view.service.ts:625-674` rebuilds the items on every change.
- `minimap.component.ts:76-88,100-198` redraws everything whenever the view changes.

Fix: memo per row, draw items to a cached `OffscreenCanvas`, and on pan only blit it and draw the viewport rect.

**PR-13 – PR-19.**
- `shownElements()` becomes a computed, plus a reversed computed (`canvas-view.service.ts:71-75`).
- Pen draft: its own layer with a mutable point buffer (`draw-tool.service.ts:489-492`).
- Eraser: bbox reject first (`draw-tool.service.ts:241-251`).
- Connectors: keep unchanged `Connector` objects and take `selected` out of the route computation (`connectors.helper.ts:558-645`).
- Home showcase: keep the IntersectionObserver and pause when hidden (`home.component.ts:296-310`).
- `pointercancel` cleanup (`element-gesture.service.ts:160-185`, `canvas-shapes.component.ts:231-258`).
- PDF export: `toBlob` instead of `toDataURL`.
- An id → row Map per gesture (`element-gesture.service.ts:192-196,361-379,421-423`, `editor-pointer.service.ts:483,516-566`).

**Web Worker candidates, in priority order:**
1. Projects-dialog thumbnails: pure JSON in, string out; `OffscreenCanvas.measureText` and `FontFace` work in workers.
2. Slide thumbnail SVG building, after PR-4.
3. Export encoding: `convertToBlob` and PDF assembly.
4. Large project-file parsing.

Code tokenizing and morph matching are **not** worth moving.

### 4.4 MCP server

Measured:
- **92 tools.** `tools/list` is 165,512 chars: descriptions 26.8 k, schemas 120 k, annotations 8.3 k.
- Instructions are 4 k chars.
- Presentation and design tools are 52 % of the list.
- The `slideItem` union is 11.6 k chars and appears in 3 tools (21 % of the list).
- Compact JSON is 43 % smaller.
- resvg with system fonts: 370-420 ms warm, 5.1 s cold; about 10 ms without.
- Journal: 84 MB for 25 entries on a 1.4 MB graph.
- Overlap detection: 160 ms for 8k items.

**Requests per call today (stdio; HTTP mode gets no 304s):**

| Tool | Requests today | Target |
| --- | --- | --- |
| `get_project_summary` | 1 (61 KB pretty ≈ 17.5 k tokens for 30 tables) | 1, about 5 k tokens |
| `apply_diagram_spec` | 4 + N sequential relationship POSTs | 3 |
| `create_presentation` (10 slides) | **about 110** | 3-4 |
| `add_slides` (k slides) | about 6 + 4k | 4 |
| `move_items` / `align` / `style_elements` | 4 | 3 (then 2 with RP6.2) |
| `render_preview` | 1 + every image in the project; 370 ms+ render | 1 + images in region; about 15 ms |
| `connect_items` (N) | 3 + N POSTs | 4 |
| `auto_layout` (T tables) | 3 + T PATCHes | 4 |
| `add_shape`/`add_text` in a loop of 10 | 40 | `add_elements`: 4 |

**PM-1.** Evidence:
- `design-tools.ts:244`: `addLayoutFrame` POSTs each item in turn.
- `design-tools.ts:294-300,334,413`: the Blank/Master frames, the master items and the placeholders are POSTed one by one too.
- `design-tools.ts:345,349,382,420-427`: 5-7 graph reads per design switch.
- `presentation-tools.ts:765-766`: a graph GET per slide.
- `presentation-tools.ts:454-483`: `applyLayout` sends a PATCH plus one POST per placeholder.

Fix: build the whole deck (layout frames, placeholders, `slide.layoutId`, theme stamp) into one export file and send one `import-content` request. Use `linkExisting` for edits to existing decks. Needs a parity test against the client's `standard-layouts.ts`.

**PM-2.** Evidence: `http.ts:80` calls `createServer(new DevDesignerApi(...))` on every POST, and `tools.ts:189` creates a `new Journal()` per registration. Fix: a process-level LRU keyed by `sha256(token)` that holds `{api, journal}`, with about a 30 min TTL, about 200 entries and a byte cap, evicted on 401. Minimum fix: skip journaling in remote mode and hide `undo_last_change`/`list_changes` there.

**PM-3.** Evidence:
- `tools.ts:218` reads the graph before every write tool, and the tool then reads it again itself.
- `tools.ts:229` reads it again in `finally`, even after a failure.
- `journal.ts:29,32` keeps full snapshots, with no cap on the number of projects.
- `journal.ts:211`: `schemaChanged` stringifies 12 sections.

Fix:
- A per-call graph memo in the `runWithTool` AsyncLocalStorage, with the project marked dirty on any non-GET.
- A lazy `before` snapshot, and no after-GET when nothing was written.
- Store diffs, cap the journal's bytes and its number of projects, and use ETag equality to skip the compare.

**PM-4.** Fix:
- (a) Consolidate tools (table below).
- (b) Toolsets through `DEVDESIGNER_MCP_TOOLSETS` / `?tools=`, optionally with `enable_toolset` + `tools/list_changed`.
- (c) Trim prose: one short color description; move the morph, token and color guidance into the instructions once; drop "Project id (from list_projects)." ×89.
- (d) Cache the serialized `tools/list`.

Target: about 80 k chars with no capability loss.

**PM-5.**
- `tools.ts:166` pretty-prints every result.
- `model.ts:113-201` emits every column with its UUID, and includes positions although the tool says "no coordinates".
- `tools.ts:287-292` export puts base64 into context.

Fix:
- Compact JSON.
- One-line column strings.
- Column ids on request.
- `tables`/`limit`/`offset` filters.
- Export with image metadata only unless `includeImages`.

**PM-6 / PM-11.** Evidence:
- `agent-tools.ts:544-572` (connect_items).
- `tools.ts:1104-1110` (auto_layout).
- `apply.ts:129-133` (deferred relationships).
- `agent-tools.ts:880-891,922-936` (schema changes).
- `agent-tools.ts:183-265` (undo restore).
- `design-tools.ts:116-121` (theme upserts).

Fix:
- auto_layout → batch `tables[{id,x,y}]`.
- connect_items → `import-content` with `linkExisting`.
- A server **batch `creates` section** (client UUIDs) for columns, relationships, lifelines, messages and elements. Shared with client RP2.2.
- `add_elements`.

**PM-7.** `agent-tools.ts:784-809` sets `loadSystemFonts: true`, fetches every image (unbounded `Promise.all`) and defaults to 1280 px. Fix:
- Bundle 2-3 font files and pass `fontFiles`.
- Fetch only images in the rendered region, at most 6 at a time.
- Default to 1024 px for slides.
- **Check on Railway**: a slim container may have no system fonts at all.

**PM-8 – PM-15.**
- PM-8: `batch.ts:76` sends no `?return=none`.
- PM-9: `api.ts:112,138` (no timeout, retry or keep-alive).
- PM-12: redundant fields in `layout-tools.ts:103-107`, `agent-tools.ts:312-315,409-410` and `presentation-tools.ts:677`.
- PM-14: `tools.ts:1049-1052` (base64 JSON instead of `/images/raw`; no per-session sha → fileId map).
- PM-15: `http.ts:22-31,80-90` (no gzip, no in-flight cap, no request timeout).

**Proposed tool consolidation (92 → about 66, no capability lost):**

| Merge | Into |
| --- | --- |
| `set_sequence_diagram_title` + `update_sequence_diagram` | `update_sequence_diagram` |
| `update_message` + `update_messages` | `update_messages` (add from/to/morph/isolate) |
| `move_element` + `move_items` | `move_items` (keep "frame moves its deck") |
| `delete_element` + `delete_table` + `delete_relationship` (+ `delete_column`) | `delete_items` |
| `add_arrow` + `connect_items` | `connect_items` (optional free points) |
| `add_shape` + `add_text` | `add_elements` (array) |
| `create_presentation` + `add_slides` | `add_slides` (creates the deck when new) |
| `add_to_slide` | `update_slide({ addContent })` |
| `list_changes` | `undo_last_change({ dryRun })` |
| `get_grid_table` | `get_items_detail` |
| `scale_tables` + `scale_items` | `scale_items` |
| `isolate_morphs` | `set_morph_tag({ isolateUntagged })` |
| `create_theme` + `set_presentation_theme` | `set_presentation_theme` |
| `create_design` + `create_design_from_spec` | `create_design` |
| `rename_design_or_theme` + `delete_design_or_theme` | `manage_design_or_theme` |

Gate behind toolsets: `admin` (export/import JSON), `slides-advanced` (tag_layout_morphs, restack_slides, preview_morph, set_slide_animations, design tools), `grid`.

Migration:
- Update the `INSTRUCTIONS` in `mcp/src/server.ts:8-27`. It names `move_element`, `list_changes`, `create_presentation` and `scale_tables`.
- Update the tool descriptions that cross-reference each other.
- Update the prompts in `tools.ts:1195-1244`.
- Update the home/guide MCP snippets.
- Bump `MCP_VERSION`.
- Prefer no aliases, plus a CHANGELOG note.

---

## 5. Plan (performance pass)

Each phase can ship on its own. Steps that touch files security also edits are marked **[shared]**; the master plan says who goes first.

### RP0 — Measure (½-1 day)

**RP0.1** Re-run the round-1 P0 harness (02-performance.md §7) on the big and small P0 projects. Add four scenarios:
- (a) idle hover with the rectangle tool;
- (b) group resize of 30 text items;
- (c) typing on the big deck, plus the long task at +350 ms;
- (d) a morph with one image pair.

Also record:
- OPTIONS count on project open on the hosted web build;
- request count for: deleting a 30-item slide, grouping 10, duplicating a table with 20 columns, undoing a table delete, `create_presentation` with 10 slides;
- `ng build --stats-json` sizes.

**RP0.2** Server instrumentation:
- an event-loop delay gauge on `/health/ready`;
- graph-cache hit/miss counters (admin realtime page);
- a statements-per-request counter at debug.

**RP0.3** Dev-only client counters (behind a flag): recomputes of `zoomedItems`, `slideViewLayers$` and `frameScrollExtents`, and `setSchema` calls per frame.

> **Status (Wave 0, 2026-12-13):** RP0.2 and RP0.3 have shipped on `audit/perf-r2` (see CHANGELOG, Round 2 Wave 0):
> - `eventLoop` on `/health/ready`;
> - graph-cache counters on the admin Realtime page;
> - the debug-level `SQL statements` log;
> - `window.__ddPerf` behind `localStorage['dd.perfCounters']`.
>
> The RP0.1 baseline run is still open. Use the new counters when you run it.

### RP1 — Quick wins (each S; about 1 week total)

**Server**

- **RP1.1** One migration (PS-3, PS-12):
  - partial index `elements(fileId)`;
  - composite `(projectId, zIndex)`, `(projectId, y)`, `(projectId, orderIndex)`, `(projectId, name)` replacing the single-column ones;
  - `project_images(sha256)` and `shared_project_visits(shareLinkId)`;
  - drop the two redundant indexes.
  - Remember the migrations rule (desktop-app memory).
- **RP1.2** Graph cache (PS-4): evict only other revisions; keep the viewport out of the cached body.
- **RP1.3** Shared-link visits (PS-5): throttle, a single upsert, no tracking on 304.
- **RP1.4** Project list (PS-8): select summary columns only, plus a weak ETag.
- **RP1.5** CORS `maxAge: 7200` (PN-1a). **[shared: `main.ts`]**
- **RP1.9** `updateEntity(false)` + bigger chunks in import writers and clone; batched analytics purge (PS-6).
- **RP1.10** Batch delete loads select ids only; drop the full project reads in creates (PS-7, PS-13). **[shared: `elements/tables/sequence` services; security RS2.3 edits the same lines]**
- **RP1.11** socket.io deflate options (PS-9). **[shared: `realtime.gateway.ts`]**
- **RP1.12** Desktop sync quick fixes (PS-1 item 4, PS-16, PN-13):
  - forward `If-None-Match`;
  - skip the `goLive` save when nothing changed;
  - client poll gated on remotes + visibility, with backoff and `equal`.
  - **[shared: `sync.service.ts`; security RS1.4 edits `updateRemote`]**
- **RP1.13** Static client: compression before static, `immutable` for hashed assets (PS-10). **[shared: `main.ts`, `desktop-client.ts`]**
- **RP1.14** Pass the precomputed sha256 into `MediaStore.put` and drop the double read-back (PS-11).
- **RP1.15** Cache the JWT result on `req`; a 30 s API-token verify cache invalidated on revoke; prune the maps that only grow; delete `readProject` (PS-14). **[shared: `api-token.service.ts`; the revoke must invalidate the cache, so security reviews it]**
- **RP1.16** Pragmas: `journal_size_limit`, `mmap_size`, periodic `optimize`; gate the boot-time scans (PS-15).

**Client**

- **RP1.17** Rendering one-liners:
  - snap-target cache + < 1 px skip (PR-3 part);
  - frame-scroll early exit when nothing scrolls or clips (PR-9 part);
  - `applyItemMoves` short-circuit (PR-10 part);
  - `baselineInLine` cache (PR-11 part);
  - `shownElements` computed (PR-13);
  - eraser bbox first (PR-15);
  - pause the home showcase (PR-17);
  - `pointercancel` (PR-18).
- **RP1.18** Thumbnails: hoist the whole-project Maps out of `inputs()`; add `render({ picture: true })` (PR-4 part).
- **RP1.19** History: `reset()` on `load`/`loadShared`/sandbox switch, cap at 200 (PR-5).
- **RP1.20** Capture the project id when staging; flush + await the write chain before `load` (PN-4 part).
- **RP1.21** `ElementImagesService.blob()` drops failed entries and retries with backoff (PN-12 part).
- **RP1.22** `SessionScope` user-id signal; user-scoped caches reset on it (PN-14). **[shared with security RS3.5, which needs the same signal to clear caches on sign-out. Perf builds it, security adds the wipe calls.]**
- **RP1.23** Trailing cursor emit, skip < 1 px (PN-17).

**MCP (RP1.24)**

- `?return=none` (PM-8).
- Compact JSON and a compact project summary with filters (PM-5).
- `auto_layout` through batch and `connect_items` through `import-content` (PM-6 part).
- Bundled fonts + region-only images + 1024 px default (PM-7).
- Timeout, retry/backoff, 429 handling and a keep-alive agent (PM-9).
- Trim redundant result fields (PM-12).
- Raw image upload + sha → fileId map (PM-14).
- HTTP endpoint gzip, an in-flight cap and a timeout (PM-15). **[shared: `mcp/src/http.ts`; security owns the HTTP-mode auth/Host checks and goes first]**

### RP2 — Write path consolidation (about 1.5 weeks)

- **RP2.1** `store.deleteItems` through one `PATCH /batch { deletes }` (PN-3). Undo restores every row.
- **RP2.2** Move the bypass paths onto the batch or clone (PN-8):
  - group/ungroup and diagram zIndex → `stage`;
  - column reorder → a batch section;
  - `duplicateTable` → `cloneItems`;
  - the `restore*` functions → `POST /clone` with original ids;
  - the sequence starter → client ids + one `/clone`;
  - delete `duplicateSequence`.
- **RP2.3** Durability (PN-4, PN-7):
  - `keepalive` flush on `pagehide`/`hidden`;
  - `beforeunload` guard only when writes are pending;
  - stage long text/code/grid edits after 2 s idle.
- **RP2.4** Reconnect resync (PN-5): the server sends `revision` in `session`; the client tracks `lastRevision` and refetches with the ETag on mismatch. **[shared: `realtime.gateway.ts`]**
- **RP2.6** Server batch `creates` section, with client UUIDs, for elements, columns, relationships, lifelines and messages (PM-6, PM-11, RP2.2). It goes through the same DTO validation and `assertRefsInProject` as single creates. **[shared: `batch.service.ts`; security reviews it]**
- **RP2.8** Revision bump inside the write transaction (PS-2 part).
- **RP2.9** Batch write path (PS-7):
  - group rows by changed columns into prepared statements;
  - a fast path for numeric-only entries;
  - pre-aggregated analytics counts.

### RP3 — Rendering structure (about 2 weeks)

Do these one at a time, re-running the RP0 harness after each.

- **RP3.1** Slide views (PR-1): a `slideId` index, a stable `SlideView` with `equal`, `zoomedItems` keyed by owned ids, memoed `toWorld` and Sets.
- **RP3.2** Shape views (PR-2): a `WeakMap` memo for themed and variant copies, a grid text cache, a stable partition, per-segment splits in the service.
- **RP3.3** The rest of the snap-target structure, if RP1.17 isn't enough (spatial grid).
- **RP3.4** Thumbnail index passed down to `contentForFrame` and `placeholderGhosts` (PR-4).
- **RP3.5** A shared `clipIndex` used by shape views, frame scroll and snapping (PR-9).
- **RP3.6** `patchElementsLocal`; slot follower after the gesture; id Maps per gesture (PR-10, PR-19).
- **RP3.7** Measurement LRU; scale group resize from the start measurement (PR-11).
- **RP3.8** Minimap offscreen cache + blit; stable `Connector` objects (PR-12, PR-16).
- **RP3.9** Pen draft layer (PR-14).
- **RP3.10** Present: progressive render + a ±1 slide window (PR-7).
- **RP3.11** Morph: persistent nodes, attribute updates per frame (PR-8). L-sized; do it last.
- **RP3.12** Coalesced cursor frames per room (PS-9 part, client + gateway). **[shared: `realtime.gateway.ts`]**

### RP4 — Load time and caching (about 2 weeks)

- **RP4.1** Startup (PN-2): graph prefetch at bootstrap, mount the editor on the id, socket in parallel, `@defer` Home.
- **RP4.2** IndexedDB cache (§6).
- **RP4.3** Projects dialog (PN-6, PR-6, PS-17):
  - refetch the list on open;
  - key thumbnails by `(id, revision, dark)`;
  - render the open project from memory;
  - drawn-items-only media, downscaled;
  - an `X-Purpose: thumbnail` header so analytics skips it;
  - persist the SVG in IndexedDB;
  - optionally a Web Worker.
- **RP4.4** Bundle (PN-10, PN-11, PN-15, PN-16):
  - lazy facades for `ProjectPictureRenderer` and `CodeBlockSizer`;
  - lazy sandbox backend;
  - dynamic-import the project-file parser;
  - remove the deck-compare barrel re-exports;
  - `@defer` the focus/animation panes;
  - Sentry after first render;
  - font preload and non-blocking font CSS;
  - per-family metric invalidation;
  - lower the budget to about 800 kB warn.
  - Check stats after each change; round 1 saw socket.io and Material fold into `main`.
- **RP4.5** Media (PN-12, PR-6):
  - byte LRU with revoke on evict and on `load()`;
  - stream video with Range through short-lived signed media URLs;
  - server-generated posters.
  - **[shared: signed media URLs are an auth change, so security designs the signature (RS3.4) and perf uses it]**
- **RP4.6** (optional, deploy) Same-origin API on web (PN-1c). **[decision for the owner; see the master plan]**

### RP5 — Server structure (about 1.5 weeks)

- **RP5.1** Split `themesJson` (and the hot counters) out of `projects` (PS-2). Keep export/import and the parser in sync (project-export-import memory).
- **RP5.2** Desktop sync (PS-1):
  - mirror via ETag'd graph + missing media only;
  - a revisions endpoint;
  - incremental mirror from relayed mutations.
- **RP5.3** Theme records (PN-9): per-record PATCH/DELETE, a `slidePatch` merge, sparse slide order.

### RP6 — MCP structure (about 1.5-2 weeks)

- **RP6.1** HTTP-mode session cache keyed by token hash (PM-2). **[shared: `mcp/src/http.ts`; security reviews the per-token isolation]**
- **RP6.2** Journal: per-call memo, lazy snapshots, diffs, byte caps, no re-parse on 304 (PM-3, PM-13).
- **RP6.3** One-import decks and layouts (PM-1), with a client parity spec.
- **RP6.4** Tool consolidation + toolsets + prose trim + `add_elements` (PM-4, PM-11). Update the instructions and snippets.
- **RP6.5** (optional) Local graph model from a shared reducer + an `X-Project-Revision` header (PM-10).

### Not recommended

- A service worker/PWA for the web build. Hashed assets already cache, and a service worker can't usefully cache the credentialed cross-origin API. Revisit only for offline web editing.
- Moving code tokenizing or morph matching to workers.
- Removing the O(n²) overlap checks in the MCP (fine up to about 8k items).

---

## 6. IndexedDB cache design (RP4.2)

**Database.** `dd-cache` v1, behind a small `core/cache/idb-cache.service.ts` with no dependency. It has these stores:

| Store | Key | Value | Invalidation |
| --- | --- | --- | --- |
| `graphs` | `${userKey}:${projectId}` | `{ revision, etag, savedAt, bytes, version, graph }` | Newer revision or ETag replaces it; 403/404 or project delete removes it |
| `thumbs` | `${userKey}:${projectId}:${dark}` | `{ revision, svg }` | Mismatch with `ProjectSummary.revision` |
| `blobs` | `fileId` (content-addressed) | `{ blob, mime, bytes, lastUsed }` | LRU only |
| `lists` | `${userKey}:projects` / `:shared` | `{ savedAt, items }` | Always revalidated |
| `meta` | `'owner'` | `{ userKey }` | Wipe-all check |

`userKey` takes one of these forms:
- a hashed user id;
- `guest:<hash>`;
- `share:<sha256(token)>`.

**Load flow.**
1. Read the cache and the network in parallel. On a cache hit, paint immediately with `stale: true`.
2. Editing stays read-only for at most one round trip, until revalidation.
3. Revalidate with an explicit `If-None-Match`. A 304 marks the entry fresh; a 200 replaces it.
4. Write back on idle, at most every 30 s, and on `pagehide`.
5. A cached graph is only a paint hint. It is never the base for writes.

**Caps.**

| Store | Cap |
| --- | --- |
| Graphs | 50 MB, LRU; skip single graphs over 10 MB |
| Blobs, web | 150 MB |
| Blobs, desktop | 500 MB |

- Store only blobs of 8 MB or less; stream videos.
- Check `navigator.storage.estimate()` at startup.
- Call `persist()` on desktop only.

**Privacy.** This must land together with security RS3.5.
- Wipe everything outside the current `userKey` prefix on logout, logout-all, account delete, guest claim, and whenever `/auth/me` returns a different user.
- Content-addressed blobs are wiped too.
- Drop share-link entries on a 403.
- Never cache sandbox (`isSandboxId`) projects.
- Store `PROJECT_EXPORT_VERSION` and the build id, and drop mismatches.

**Desktop.** The API is on loopback, so use only `thumbs` and `blobs`.

**Effort:** M (2-3 days with specs).

---

## 7. Previous-audit status

**Still working (confirmed in code):**
- P1.1/P1.2: viewport slot, local save + `pagehide`.
- P1.3: `equal` on the store-derived signals listed in round 1.
- P1.4: `frameBoxes`.
- P1.5: theme colors.
- P1.7: per-project ETag with the access level in the tag.
- P1.8: echo suppression.
- P1.9: reorder in one transaction, changed rows only.
- P1.12: data-URL cache.
- P1.13: `?return=none` on the client.
- P1.14: owner index (EXPLAIN confirms).
- P2.1-P2.5: `moveItemsLocal`, shape-view cache, route cache, native pointer + rAF, sticky cull rect.
- P2.6: a single deck watcher.
- P3.2: optimistic creates.
- P3.3: access cache.
- P3.4: persisted revision + LRU.
- P3.6: batch sections for columns and indexes.
- P4.1: shared as ESM.
- P4.5: media on disk with Range/206.
- Lazy admin, present, prettier and sql-formatter chunks.
- OnPush + zoneless on all 98 components.

**Regressed or partial:**
- **P2.1/P2.2:** partly undone for projects with decks, by slide views (PR-1) and themed copies (PR-2).
- **P3.4:** weakened by cross-level eviction and viewport eviction (PS-4).
- **P3.5 / C13:** still open. Thumbnails ignore `revision` (PN-6).
- **P4.4 budgets:** raised instead of tightened. `main` and the editor chunk both grew (PN-10, PN-11).
- **P1.10:** the "access + project row in one query" helper was never wired (`readProject` is dead).
- **New since 2026-11-19:**
  - desktop sync bypasses the ETag/cache machinery (PS-1, PS-16, PN-13);
  - shared-with-me adds 4 DB operations to every shared 304 (PS-5);
  - the MCP's HTTP mode loses every cache (PM-2).
