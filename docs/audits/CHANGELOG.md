# Audit changes, wave by wave

A running summary of what each wave of [00-master-plan.md](00-master-plan.md) changed on the `audit/overhaul` branch, for review later. Step ids (`S1.3`, `P2.4`, `C1.1`, `A0`) refer to the four audits.

---

## Wave 1: urgent security, observability, guardrails

**Commits:** `0f7b601` … `7b820b9` (10 commits)

### Security
- **Stored XSS fixed (H-1, S1.1).**
  - Every value placed inside an SVG attribute by `diagram-svg.helper.ts` is now escaped (285 places).
  - A new `svg-sanitize.helper.ts` strips `script`, `foreignObject`, `on*` handlers and unsafe `href`s.
  - Morph-stage and present mode insert parsed, sanitized nodes instead of using `innerHTML`.
  - A spec tries the attack payload in every color field.
- **Request size limits (S1.3, P1.11).** The global JSON limit is 2 MB and compressed request bodies are refused. Larger limits apply only to import (200 MB), image upload (60 MB), batch/clone (20 MB) and themes (10 MB).
- **Env validation (S1.4).**
  - In production the server won't boot without a proper `JWT_SECRET` (≥32 chars, not the default).
  - JWTs are pinned to HS256.
  - Every env var is validated and given its default in one place (`server/src/config/env.validation.ts`).
- **MCP image fetching (M-6, M-7).** It now:
  - blocks non-public addresses, including IPv4-mapped IPv6;
  - pins the connection to the vetted IP (no DNS rebinding);
  - re-vets each redirect, max 3;
  - streams with a 5 MB cap;
  - only reads files with an image extension and real image magic bytes, optionally confined by `DEVDESIGNER_IMAGE_ROOT`.
- **Upload type check.** The server rejects uploads whose bytes don't match the declared type. This also applies to project import.
- **Small fixes:** owner email no longer appears in the presence list (M-8); legacy `dbd_` API tokens work again (I-1).

### Observability
- Structured logs with nestjs-pino: pretty in dev, JSON in prod. Credentials are redacted, request bodies are never logged, and share tokens are masked in URLs.
- `X-Request-Id` on every response, plus a request context (AsyncLocalStorage) that later waves build on.
- An exception filter that leaves normal error bodies unchanged and returns a generic 500 with a requestId (no stack traces).
- Slow-query logging (`SLOW_QUERY_MS`) and `GET /api/health/ready`.
- Sentry on server and client, inactive until `SENTRY_DSN` / `environment.sentryDsn` is set.
- The MCP logs per-tool timing to stderr.

### Guardrails (all warn-only)
- Client Prettier override (3-space, 120 cols).
- Angular ESLint with `dd` prefix and a11y rules, folder-boundary lint, stylelint `color-no-hex`, madge `check:cycles`.
- Client Jest 30 (`jest-preset-angular`, zoneless). The client is now part of root `npm test`.
- `proxySignal` / `notifySignal` in `client/src/app/shared/helpers/signals/`; `ngx-form-signal` installed and verified on Angular 22.
- Specs: routing / smart-guides / rich-list helpers, and 66 `ProjectStore` characterization tests.

### Chores
- `.gitattributes` normalizes text files to LF.
- Two raw NUL bytes in `morph-stage.ts` are now written as `\u0000` escapes, so git diffs the file as text.

### Verified
- Every workspace builds.
- Server 65, MCP 57 and client 168 tests pass; shared passes 134 of 136. The 2 failures are in `themes.spec.ts`, which already failed before this branch.
- The server boots in dev with no config. In production mode it exits without a valid `JWT_SECRET`.
- 413/415 responses and request ids checked with curl.
- Slide present mode and morph transitions checked in the browser.

### Left for later
- `DATABASE_SYNCHRONIZE` stays on in production. There is no baseline migration and no migration runner yet.
- Railway may start the wrong file: the build writes `dist/src/main.js`, but `start:prod` runs `dist/main.js`.
- Perf baseline (P0) moved to the start of Wave 3.

---

## Wave 2: client reformat window

**Commits:** `0647f5b` … `d8996c9` (4 commits)

- **C1.1:** Prettier reformat of the whole client (202 files, formatting only). The commit is listed in `.git-blame-ignore-revs`; run `git config blame.ignoreRevsFile .git-blame-ignore-revs` locally (GitHub applies it automatically).
- **C1.2:** removed 54 redundant `standalone: true`.
- **C1.3:** all 43 `app-*` component selectors are now `dd-*`, including SCSS tag selectors and the home-showcase DOM queries; `[appAutofocus]` is now `[ddAutofocus]`. Selector lint warnings went from 45 to 0.
- **C1.4:** the two autofocus directives are merged into `shared/ui/directives/autofocus.directive.ts`.
  - It uses `afterNextRender` instead of `setTimeout`.
  - `ddAutofocusSelect` keeps each call site's old text-selection behavior.

### Verified
- Type-check, client build and 168 client tests are green.
- Home showcase, guide editor and present mode render in the browser.

---

## Wave 3: quick wins on both tracks

**Commits:** `becb30b` … `929d557` (28 commits, `git log cc891a9..`)

### Server performance
- **Per-project revision ETag (P1.7).**
  - It replaces the global write counter, and `GET /projects/:id` and `GET /shared/:token` answer 304 when nothing changed.
  - Other projects' writes and viewport saves no longer invalidate a project.
  - The access level is part of the tag, so owner and guest copies never mix.
- **No echo to the origin tab (P1.8).**
- **Element reorder (P1.9 + S1.6).** It is one transaction that updates only the changed rows. Request arrays are capped in `common/limits.ts`, for example 20,000 element ids, which covers MCP `arrange_layers`.
- **Leaner reads (P1.10).** The graph read does access check + project row in one query, tables load with `relationLoadStrategy: 'query'`, and SQL export reads only tables and relationships.
- **`?return=none` on batch and clone (P1.13).** It returns `{ ok, revision, ids }` instead of whole rows; the client uses it.
- **Owner index (P1.14).** New `projects(ownerId, archived, updatedAt)` index, plus its migration.

### Realtime security
- **Revocation (S3.3).** Revoking a share link, deleting a project or transferring ownership disconnects the affected sockets. Every socket is also rechecked every 5 minutes.
- **Relay hardening (S3.4, P4.6):**
  - origin check on the handshake, and no-origin connections refused;
  - 64 KB message cap;
  - deflate above 2 KB;
  - 50 sockets per IP and 200 per room;
  - payload shape validation;
  - per-socket token buckets: cursor and laser 30/s, selection 5/s, present 2/s.
- **Server-assigned client ids (L-1).**
  - The server mints each tab's id and sends it in a `session` event.
  - `X-Client-Id` is honored only for the user, guest or link that opened that socket, so an editor can no longer hide writes from someone by spoofing their id.
  - Peers never see each other's ids.
- Bug fixes found along the way: ghost roster entries, and leftover empty rooms.

### Client performance (P0 baseline is in 02-performance.md §7)
| Scenario | Before | After |
|---|---|---|
| Pan, per frame (small / big project) | 6.7 / 16.8 ms + 1 PATCH + cursor emits | 3.5 / 6.6 ms, no requests |
| Zoom tick (small / big) | 7.0 / 14.5 ms + PATCH | 3.8 / 6.0 ms |
| Drag table (small / big) | 7.1 / 14.6 ms | 5.6 / 11.4 ms |
| Typing per char (small) | 9.4 ms | 6.1 ms |
| Idle mouse move | 1.3 ms, ~20 emits/s | 0.35 ms, none |
| Layout edit | 2× PUT + 4× POST, 2 design sets | 1× PUT + 2× POST, 1 set |
| Slide thumbnail re-encode per edit (big) | 120 reads / 5.1 MB | 0 |

- **C1.10 signal utilities.**
  - The editor→top-bar bridge now uses `proxySignal`s, which removed 6 signal-writing effects.
  - `themeChanged$`, `fontsLoaded$` and present-mode `resized$` are `notifySignal`s.
  - A `FontMetricsService` owns the font-load listener.
- **P1.1–P1.3.**
  - Viewport, home and themes moved out of `schema`.
  - The viewport is saved to localStorage per project instead of the server.
  - Derived sets use `equal` functions.
- **P1.4–P1.6.** Stable frame boxes for connectors, colors keyed to theme changes, and presence emits only when someone else is in the room.
- **P1.9 / P1.13 client.** Restack sends only the changed rows, and batch/clone ask for the light ack.
- **P1.12.** Image data URLs are cached per file, and slide renders encode only their own images.
- **P2.1–P2.3.**
  - `moveItemsLocal` applies one store write per drag frame.
  - Shape views are memoized, with LRU caches for text width, code tokenizing and grid parsing.
  - Connector routes are memoized per relationship.
- **Layout-save dedupe.** Fixes the duplicate theme saves P0 found.

### Admin (A0)
- New user columns `role`, `lastLoginAt` and `lastSeenAt`, plus activity columns on projects and share links (written from Wave 4).
- `ADMIN_EMAILS` promotes listed users on boot, login or register, and never demotes.
- `AdminGuard` re-reads the role from the DB, rejects API tokens, and returns the same 404 as an unknown route.
- `GET /api/admin/ping`.
- Client:
  - `adminGuard` (`canMatch` + `canActivate`) and a lazy `/admin` chunk that non-admins never download;
  - `features/admin/` is the first feature built in the target folder layout;
  - an "Admin" item in the account menus.

### Client cleanup (C1.5–C1.9)
- **C1.5:** 23 components moved inline templates/styles into `.html`/`.scss` files. `slides-panel.component.ts` went from 4,400 to 2,153 lines.
- **C1.6:** eight thin REST wrappers are renamed `*-api.service.ts` / `*ApiService`, and `api.service` is renamed `api-client.service`. `user-themes` and `element-images` keep their names because they hold state.
- **C1.7:** unused imports/vars/constants removed (`no-unused-vars` 10 → 0).
- **C1.8:** a11y.
  - All 178 icon-only buttons now have an `aria-label`.
  - `type="button"` is on 480 buttons.
  - Focus-mode slide rows and the master card are real `<button>`s, styled with the global `.dd-button-reset`.
- **C1.9:** non-component exports moved out of component files: `PenPrefsService`, the guide sandbox helpers, `FocusUiState`, `SlidesCommand`, `CompareUiState`, and `ease`.
- Lint warnings: 2,726 → 2,141.

### Verified
- Full build OK.
- Tests: server 124, MCP 57, client 216, shared 134/136. The 2 shared failures are in `themes.spec.ts`, as before.
- `test:types` and lint report 0 errors.
- In the browser:
  - pan/zoom, drags, text, slides panel, present mode, deck compare, home showcase and guide sandboxes;
  - P0 before and after numbers, recorded in `02-performance.md` §7.
- A slide-thumbnail `TypeError` seen during testing came from a stale Vite dev bundle after `shared` changed. It disappears after a rebuild; restart `npm run dev` after pulling.

### Behavior changes to know
- Pan/zoom is per browser now; the shared home view is unchanged.
- View-only guests no longer see "Save failed" after panning.
- Text re-lays out once web fonts load.
- `PATCH /projects/:id/viewport` is now only used by the guide sandbox and can be deprecated.

---

## Wave 4: server, backend reorg with authorization, limits, caching, media, analytics

**Commits:** about 20 server/shared/mcp commits since `89f6d34` (`d7ad239` … `81687fc`). Wave 5 client commits are interleaved on the same branch.

### Part A: reorg + declarative authorization
- **Layout.** `server/src` is now `platform/` (config, http, database, throttle, quotas, analytics), `identity/` (auth, admin), `collaboration/` (access, sharing, realtime) and `projects/{projects,project-file,schema,canvas,batch,export,common}`. All moves were pure `git mv` commits.
- **`@Caller()`.** Returns user, guest, owner, share token, validated client id and token flag. Every remaining env read now goes through ConfigService.
- **`@RequiresAccess` + `ProjectAccessGuard` + entity→project resolvers (S2.4).**
  - Every route declares its access level (public, caller, admin, owner, write or read).
  - `access-policy.spec.ts` compares every controller handler against a reviewed table.
  - Services no longer take `userId/shareToken/clientId` and no longer re-check access.
- **Validation (S1.2, S2.2, S2.3).**
  - `isColorValue` / `@IsColor` on all 21 color fields and in the import parser.
  - Theme layouts and masters are validated per item, with a 256 KB cap.
  - Clone entries are validated like batch entries.
  - Cross-project references (slideId, bindings, lifelines, index columns) are refused.
- **Ownerless projects (S2.1).** They can't be created (401). Existing ones grant no access, and a migration archives them; no data is deleted.
- **Cleanup.** `applyDefined` patch helper; `GraphLoaderService`; the import writer is split per entity. Dead code removed: NotesModule, OAuth stubs, passport and supertest.
- The SQLite UNIQUE/FK errors now map to 409/400.
- One loosening: SQL export now accepts a share link's read access, which the graph and export-file already allowed.

### Part B: limits, caches, media
- **Rate limits (S3.1).**
  - Global per-caller and per-IP buckets, plus named policies for login, register, create, import, export, upload, share and admin.
  - Login lockout doubles from 30 s up to 15 min, and unknown emails get a dummy bcrypt compare.
  - `trust proxy` uses `TRUST_PROXY_HOPS`.
- **Quotas (S3.2).** Env-configurable; defaults are 500 projects per owner, 5k tables and 20k elements per project, and 1 GiB of images per owner.
- **Caching (P3.3, P3.4).**
  - An access cache with event-driven invalidation.
  - A persisted `projects.revision`; ETags survive restarts and change per deploy.
  - A graph LRU of pre-gzipped bodies.
- **Patch mutations, client ids, batch sections (P3.1, P3.2, P3.6).**
  - Patch mutation types exist, but `REALTIME_PATCH_MUTATIONS` defaults to **off** until the client handles them.
  - Create DTOs accept client UUIDs (409 on conflict).
  - Columns and indexes are batch sections; MCP column loops use them.
- **Media store (P4.5, S4.4).**
  - Content-addressed files under `MEDIA_DIR`, default `media/` next to the DB.
  - Range/206 and hash ETags.
  - Raw-bytes upload route.
  - Allow-list SVG *sanitizer*: uploads are cleaned, not rejected.
  - `npm run media:migrate -w server -- --gc --vacuum`; on a copy of the dev DB, 154 blobs / 7.5 MB became 4.1 MB on disk.
- `proxy-addr` was bumped to fix the critical advisory.

### Part C: analytics Phase 1 (A1)
- **`platform/analytics/`.**
  - A separate `analytics.sqlite`.
  - A buffered service with per-minute aggregates, 10 s / 500-row flushes, a 10k cap and daily retention purge.
  - A request middleware + interceptor recording route templates, actor kind, source (web/api/mcp) and MCP tool.
  - Domain events: auth, projects, sharing, images, tokens, export, realtime/present.
  - Mutation counts per minute, never content.
- **Activity columns.** `lastSeenAt`, `lastOpenedAt` and share-link `useCount` are written through throttled touches.
- **`POST /api/telemetry`.** Allow-listed `client.*` events, 8 KB limit, rate limited.
- **Privacy.** IP hashes are salted and rotated daily, user agents are reduced to their family, and guest/share ids are hashed. The event catalog in `shared/src/analytics` has no free-text props, and a spec enforces this.
- **MCP.** Sends `User-Agent` and a per-tool `X-MCP-Tool` header.
- **Benchmark.** About +0.4 ms p50 per batch request with analytics on. Details are in `04-auditing-analytics.md`.

### New env vars (all optional; documented in `server/.env.example`)
- **Proxy and rate limits:** `TRUST_PROXY_HOPS`, `RATE_LIMIT_ENABLED`, `RATE_LIMIT_PER_MIN`, `RATE_LIMIT_IP_PER_MIN`.
- **Quotas:** `QUOTA_*`.
- **Caches:** `ACCESS_CACHE_TTL_MS`, `GRAPH_CACHE_MAX_BYTES`.
- **Realtime:** `REALTIME_PATCH_MUTATIONS`.
- **Media:** `MEDIA_DRIVER`, `MEDIA_DIR`.
- **Analytics:** `ANALYTICS_ENABLED`, `ANALYTICS_DATABASE_PATH`, `ANALYTICS_SALT_SECRET` (set it in prod), `ANALYTICS_GET_SAMPLE`, `SLOW_REQUEST_MS`, `ANALYTICS_RAW_RETENTION_DAYS`.

### Verified
- Server tests went from 124 to 278; MCP has 59.
- Shared passes apart from the 2 failures in `themes.spec.ts`, which predate this branch.
- Built-server smoke checks passed: 34, 33 + 21 and 33 across the three parts.

### Deploy notes
- Make sure `DATABASE_PATH` and `MEDIA_DIR` are on the Railway volume.
- After deploying, run `npm run media:migrate -w server -- --gc --vacuum` (build first).
- Set `ANALYTICS_SALT_SECRET`.
- Deploy the server before pointing the new MCP build at production.
- The in-memory throttle, caches and lockouts assume a single replica.
- The project list now orders by last content change.

---

## Wave 5 (client), later batch

### Write layer (P3.1, P3.2, P3.6 client halves)
- **Patch mutations.** `SchemaPatchMutation` is now part of `SchemaMutation` (`RealtimeMutation` stays as an alias). `applySchemaMutation` merges every `*.patched` kind; elements re-sort when a patch changes `zIndex`. `REALTIME_PATCH_MUTATIONS` now defaults to **on**.
- **Optimistic creates.** Tables, columns, indexes, relationships, participants and messages show at once under a client UUID (`createOptimistic` in the save queue). A refused create is dropped and never restored by a later rollback. `setHome` and `setCustomThemes` roll back on failure.
- **Batch sections.** Column and index edits go through the staged `PATCH /batch` (`columns` / `indexes`) instead of a PATCH per row.
- **Raw media upload.** The editor posts file bytes to `POST /projects/:id/images/raw` (no base64). Guide sandboxes keep the JSON route.

### Cleanup (C3.8–C3.11)
- The sandbox backend is split into `sandbox.helpers.ts`, `sandbox-schema.helpers.ts` and `sandbox-routes.helpers.ts`; the service keeps routing and storage.
- Home: static copy, seeds and MCP snippets moved to `home/helpers/home-content.ts`; one `sleep` helper instead of eleven.
- Dialogs and UI primitives use `--dd-on-accent` / `--dd-shade` tokens instead of hex colors.
- Table selection in the canvas template uses a `selectedTableIdSet` computed.
- Auth, API-token, share and projects-overlay dialogs use Reactive Forms (+ `formSignal`) instead of `ngModel`.

### Bundle (P4.2)
- Sign-in and API-token dialogs load on first use (`AccountDialogsService`): initial 477.8 kB → 448.7 kB at the time.
- Deferring the command palette / shortcuts / customize panel and lazy-loading the projects overlay were measured and **not** kept. Each one made the Angular chunk optimizer fold realtime/socket.io/material into `main` (+27 to +81 kB initial).

### Telemetry (A2)
- `client.present` (start/end), `client.export_image`, `client.guide_tab`, `client.laser` and `client.error`.
- Errors are counted by kind only: a wrapping `ErrorHandler` that still delegates to Sentry or the default, plus window `error` / `unhandledrejection` listeners.

### Not done here
- C3.7 leaf components and the C3.8 `EditorEmbedApi`. Every remaining leaf is mounted from `editor.component.ts`, which had uncommitted work.
- C3.5/C3.6 (slides panel, present, morph, deck compare).

---

## Wave 6: hardening and lock-in

### Security (S4.1-S4.7)
- **Headers (S4.1).** `helmet` on the API: deny-all CSP with `frame-ancestors 'none'`, HSTS, `nosniff`, `Referrer-Policy`, no `X-Powered-By`. `Cross-Origin-Resource-Policy` stays `cross-origin` so the client (another Railway site) can still embed media. The client gets a meta CSP (`object-src 'none'; base-uri 'self'; form-action 'self'`) plus Angular's hash-based `script-src` (`security.autoCsp` in production builds), which covers the inline stylesheet loader. Connections, images, fonts and styles stay open (per-deploy API host, data:/blob: images, Google Fonts, Sentry). Checked in a browser on a production build: no CSP violations, lazy routes load.
- **Sessions (S4.2).** `users.tokenVersion` (added by `DATABASE_SYNCHRONIZE`, default 0). JWTs carry `tv`; `POST /auth/logout-all` bumps it and every older cookie stops verifying. Versions are cached in memory (loaded on boot), so session checks stay DB-free. The cookie `maxAge` now follows `JWT_EXPIRES_IN`.
- **Guest identity (S4.3).** The server issues an httpOnly `dd_guest` cookie. For a migration window the `X-Guest-Id` header is adopted into the cookie on first sight; after that the cookie wins (REST, rate limits, analytics and socket handshakes). The client still sends the header; nothing to change there yet.
- **Share tokens (S4.5).** `share_links.token` now stores the SHA-256 of the token (same column, no schema change); a new `tokenSealed` column keeps an AES-GCM copy so owners can still copy old links. Plaintext rows are converted on boot, and lookups fall back to plaintext until then, so **existing links keep working** (checked on a copied database). If the seal key changes, links still work but the dialog shows "Link can no longer be shown". Revoking now re-checks every socket of the project.
- **Dependencies (S4.6).** compression 1.8.2, body-parser 1.20.9, MCP SDK 1.32, zod 4.6.6, throttler 6.8, Sentry 11.12, Angular 22.2 (minor). Nest 11 is its own commit (below).
- **Accounts (S4.7).** Register conflicts no longer echo the email ("Could not create an account with these details"). `DELETE /auth/me` (password confirm for password accounts) emits `account.deleted`: projects, theme library, API tokens and analytics rows go, then the user row; sessions die first.
- Not done: the client has no UI yet for "log out everywhere" or account deletion (server routes only). S4.4 (uploads) shipped in Wave 4. The optional API-token expiry / per-project scope and the claim confirmation step are deferred.

### Analytics (A4)
- `AnalyticsRollupService` runs at 02:10 UTC (timer, no `@nestjs/schedule`): idempotent `analytics_daily` upserts for the last two days (events, distinct actors, 5xx, p50/p95), per-project snapshots in batches of 200, `api.error` purge after 30 days, snapshots kept 30 days plus each month's first, `PRAGMA incremental_vacuum`. The 90-day raw purge stays on the existing daily timer.
- Account erase: buffered rows, `analytics_event` and `analytics_actor_day` rows for the user are deleted, and late rows for that id are dropped.
- `POST /api/admin/hygiene/preview` (admin, dry run): dormant guest projects (180 d), orphan images, stale share links (90 d), plus the last rollup status. Nothing is deleted. No dashboard UI for it yet.
- **Skipped: A3b** (consent banner, PostHog, privacy page, self-hosted fonts), as planned.

### Bundle budgets (P4.4)
- Measured: initial 1.07 MB raw / 274.7 kB transfer; largest component style `home.component.scss` 28.4 kB.
- Budgets: initial warn 1.1 MB / error 1.2 MB (was 1 / 2 MB); `anyComponentStyle` warn 29 kB / error 32 kB (was 6 / 64 kB).

### Quality (C5.1-C5.3)
- New specs: auth sessions and account deletion, cookies and the guest cookie, share-token hashing and migration, rollups / purge / erase / hygiene, `OptionalAuthGuard`, the `account.deleted` listeners. `shared/src/slides/themes.spec.ts` updated to the v2 design-file API, which fixes its 2 old failures.
- Lint: root `no-explicit-any` and `no-unused-vars` are errors. In the client, the recommended TS and template sets are no longer downgraded, and the guardrail rules are errors. `attributes-order` was auto-fixed (443 places).
- **Still warnings** (each needs hand fixes in files this wave did not touch): `template/no-call-expression` 1567 (waits for the `$` suffix convention), `consistent-type-assertions` 61, `no-input-rename` 32, `click-events-have-key-events` / `interactive-supports-focus` / `label-has-associated-control` 17 each, `max-lines` 14, the listed boundary exceptions 18.
- `check:cycles:server` excludes `*.entity.ts` (TypeORM relation cycles).
- `npm run verify` runs: build shared, root lint, client lint + stylelint, cycles, all tests, build. `.github/workflows/ci.yml` runs it on push to `main` / `audit/**` and on PRs (Node 22).

### NestJS 11
- Nest 11.2 (Express 5), config 4, jwt 11, typeorm 11, event-emitter 3, cli 11. Catch-all routes use `{*path}`. Production `npm audit` went from 14 (5 high) to 3 moderate.

### Fixes
- A bare numeric `JWT_EXPIRES_IN` is read as milliseconds, like jsonwebtoken does.

### New env vars (optional)
- `SHARE_TOKEN_SECRET`: the seal key for share tokens. Empty = derived from `JWT_SECRET`. If set, keep it stable.

### Verified
- Tests: shared 193/193, server 315/315, MCP 59/59, client 349/349. `npm run verify` and `npm run build` pass.
- Built-server smoke on a scratch database: auth, logout-all, delete account, projects, batch, export, share links (new and legacy plaintext), raw upload, telemetry, websocket join, and the helmet headers.

### Deploy notes
- Deploy with `DATABASE_SYNCHRONIZE=true` (as now): it adds `users.tokenVersion` and `share_links.tokenSealed`. Share tokens are hashed on the first boot.
- Changing `JWT_SECRET` (or `SHARE_TOKEN_SECRET`) later hides old share URLs from the dialog; the links themselves keep working.

---

# Round 2

Audits [05-security-round2.md](05-security-round2.md) and [06-performance-round2.md](06-performance-round2.md), sequenced by [07-master-plan-round2.md](07-master-plan-round2.md). Security work is on `audit/security-r2`, performance work on `audit/perf-r2` (rebased onto security at each wave boundary). Step ids: `RS*` / `RP*`; finding ids: `AZ`/`AU`/`DS`/`CL` (security), `PS`/`PN`/`PR`/`PM` (performance).

## Wave 0: emergency fixes + measurement

### Security (`audit/security-r2`)
- **RS0.1 / DS-1 (critical): linear SVG sanitizer.**
  - Before, one crafted 5 MB SVG could block the server's event loop for tens of minutes. Two causes:
    - the "inside a dropped element" check scanned the whole open-element stack for every node;
    - the `url(` regex backtracked quadratically on long runs of whitespace.
  - Now:
    - the check is a counter;
    - `url(` is checked by a linear scan;
    - nesting is capped at 256 levels and a document at 200k elements.
  - Specs feed the hostile inputs and assert they finish in milliseconds.
- **RS0.2 / AU-7: dependency bump.** engine.io 6.6.13 and ws 8.23.2 fix pre-auth DoS advisories on `/socket.io`.
  - `npm audit --omit=dev` still lists cross-spawn, glob and minimatch. They are reached only by CLI and stdio-client paths.
- **RS0.3 / AU-3: sync token.** On the desktop, changing a sync remote's server (origin) now requires a new API token in the same request. The stored token is never sent to a different server. The edit dialog's token label says so.
- **RS0.4 / AZ-3, DS-3: `POST /projects/:id/mirror-content`.**
  - Owner-only: desktop sync only links owned projects. It was `write`, so an edit-link collaborator could wipe and rename a project.
  - Checked against the import caps and the owner's media budget, not counting the media it replaces.
  - Deletes the replaced media files, and the files of a failed mirror, once no row uses them.
  - Clears the project's child ids from the access cache. `project.replaced` now does this too.
- **RS0.5 / AU-2: DNS rebinding on the desktop.** The local server now accepts only `Host: 127.0.0.1|localhost|[::1]:<port>`.
  - This applies to HTTP requests and to socket.io handshakes. engine.io answers handshakes before Express, so they are checked separately.
  - A rebound page used to count as the signed-in desktop user.
- **RS0.6 / AZ-7, AU-11: `/_db` GUI.**
  - sqlite-web runs read-only unless `DB_ADMIN_READ_ONLY=false`.
  - `DB_ADMIN_PASSWORD` must be at least 32 characters, or the server won't boot.
  - The proxy forwards only sqlite-web's own `session` cookie, never the app's cookies or its bearer/share headers.
  - Limited to 120 requests per minute per IP.

### Owner to-do (RS0.7, manual)
- Rotate the production `dbd_` API token stored in the local `.mcp.json`. It sits in plain text on disk.
- Check whether `DB_ADMIN_PASSWORD` is set in Railway. If it is, make it 32+ characters (or unset it), or the next deploy will refuse to boot. Set `DB_ADMIN_READ_ONLY=false` only if you need writes.

### Behavior changes to know
- Editing a desktop sync remote to point at a different server without pasting a token now fails with a message asking for the token.
- A collaborator with an edit link gets 403 on mirror-content (no client used it that way).

### Performance (`audit/perf-r2`): RP0 measurement hooks
- **RP0.2 (server):**
  - `GET /api/health/ready` reports the last minute's event-loop delay (p50/p99/max ms).
  - The graph cache counts hits, misses and 304s.
  - The admin Realtime page shows both in a new "Server load" row.
  - At `LOG_LEVEL=debug` (the dev default), each request logs how many SQL statements it ran. TypeORM `query` logging is turned on only to feed this counter; the SQL itself is not logged.
- **RP0.3 (client):** in dev builds with `localStorage['dd.perfCounters'] = '1'`, `window.__ddPerf.counts` counts runs of `zoomedItems`, `slideViewLayers`, `frameScrollExtents` and `setSchema`. `__ddPerf.reset()` clears them. Production builds compile it to a no-op check.
- **RP0.1 (baseline run): not done yet.** The harness needs the P0 "small" and "big" projects on a scratch backend. It is the first task of the perf pass, before RP1. Record the results in 06-performance-round2.md.

### Verified
- `npm run verify` passes: shared 222, server 374, MCP 59, desktop 24, client 420 tests; lint, cycles and the full build.
- New specs:
  - sanitizer hostile inputs (deep nesting, a 2 MB whitespace `url(`);
  - sync remote origin change;
  - mirror replacement quota;
  - desktop Host allowlist (HTTP and socket handshake);
  - `/_db` header stripping and rate limit;
  - `DB_ADMIN_PASSWORD` length.

## Wave 1: identity, sessions, guest identity

### Security (`audit/security-r2`)
- **RS1.1 / AZ-1: OAuth account takeover.**
  - A Google/GitHub sign-in whose verified email matches an existing password account no longer links silently. It returns `?oauth_link=` and the sign-in dialog asks for that account's password once (`POST /auth/oauth/link`).
  - This is the interim from decision D2: there is no email provider, so ownership is proven by the password.
  - New `users.emailVerifiedAt` column (migration; OAuth accounts with an email are backfilled as verified).
  - `POST /auth/password` sets or changes the password and revokes every other session. Account settings has the UI.
- **RS1.2 / AZ-2: admin bootstrap.**
  - `ADMIN_EMAILS` promotes only accounts with a verified email. Boot warns about unverified or missing ones (emails masked).
  - Self-hosted servers no longer make the first account the admin. Boot prints a one-time `/?setup=<token>` link; the account created through it becomes admin.
- **RS1.3 / AZ-6: OAuth login CSRF.**
  - Sign-in start sends the SHA-256 of a per-tab nonce (kept in sessionStorage). The code that comes back can only be exchanged by presenting the nonce, so it can't be redeemed in another browser.
  - The urlencoded body parser is gone (form-POST login CSRF).
- **RS1.4 / AU-4:** share-link create/list/revoke and shared-with-me are `@SessionOnly()`. API tokens get 403, so a leaked token can't mint edit links.
- **RS1.5 / AU-8: login backoff.** Keyed by (email, client address with IPv6 grouped by /64): 5 free failures. A higher per-email cap (30) applies only to clients that failed on that email themselves, so an attacker can't lock the real owner out.
- **RS1.6 / AU-9, DS-7:** an Origin guard on `/api` refuses unsafe methods whose Origin is foreign, or that have no Origin but `Sec-Fetch-Site: cross-site`. Scripts, MCP and the desktop main process (no Origin) still work. Raw upload bodies are parsed only for media types.
- **RS1.7 / AZ-8, DS-3: guest identity.**
  - The guest id is now only the httpOnly `dd_guest` cookie, minted by the server on a cookie-less caller's first write (30 per address per hour). `X-Guest-Id` from clients is ignored, sockets included.
  - Older clients' localStorage ids move into the cookie once via `POST /projects/adopt-guest`, only if that id owns projects and the browser's current one doesn't.
- **RS1.8 / AU-14, AZ-9, AU-16: hygiene.**
  - One shared `scrubUrl` (share paths; `code`, `state`, `token`, `oauth_*`, `setup` values) for pino, server Sentry (events, transactions, breadcrumbs) and client Sentry.
  - Account deletion also deletes the shared-with-me visits (sealed share tokens).
  - "Sign out everywhere" can also revoke all API tokens.
  - A deleted account's session cookie stays invalid after a restart: all accounts' session versions load on boot. Before, deletion was forgotten on restart.
  - No email in the session JWT.
  - `COOKIE_SECURE` defaults to true when `PUBLIC_APP_URL` is https.
- **RS1.9 / AU-2 part 2: desktop session.** `/auth/desktop` needs the per-launch control token only the Electron main process holds. Main mints the session and sets the cookie in the window's jar before loading the app, and again over IPC if it expires while open. Loopback alone no longer means signed in.

### Behavior changes to know
- Signing in with Google/GitHub on an email that already has a password asks for the password once.
- Self-hosted first run: open the `/?setup=` link from the server log to create the admin account.
- Older tabs keep working: `X-Guest-Id` stays in the CORS allow-list for one release (ignored by the server) and can be removed after.
- Desktop builds need the matching Electron main (`desktop/`) for the new session flow; an old main with a new server would show the app signed out.
- Dev: after pulling, rebuild shared and clear `client/.angular/cache/*/client/vite` before `ng serve` (new shared exports).

### Performance (`audit/perf-r2`)
**Server**
- **RP1.1 / PS-3, PS-12: indexes** (migration `CompositeIndexes`).
  - `(projectId, zIndex)`, `(projectId, y)`, `(projectId, orderIndex)` and `(projectId, name)` replace the single-column `projectId` indexes on elements, sequence messages, lifelines and tables. The sorted graph reads no longer build temp B-trees.
  - A partial index on `elements(fileId)`. The admin Storage/Hygiene orphan query was O(images × elements); it is now one index seek per image (checked with EXPLAIN).
  - `project_images(sha256)` and `shared_project_visits(shareLinkId)` (an FK cascade) are new; the two indexes they made redundant are dropped.
- **RP1.2 / PS-4: graph cache.**
  - Storing a graph evicts only other revisions, so the owner's and link viewers' copies of one revision coexist.
  - A viewport save patches cached bodies on their next read instead of evicting them.
- **RP1.3 / PS-5: shared links.** Opening a link records the shared-with-me visit as one upsert, at most every 10 minutes per user and link, using the cached link id. 304 revalidations are no longer tracked as opens.
- **RP1.4 / PS-8:** the project list selects only summary columns. Express already sends it a weak ETag.
- **RP1.15 / PS-14: per-request overhead.**
  - The session JWT is verified once per request (both guards needed it).
  - API tokens are cached for 30 s. Every revoke path clears the cache: single revoke, revoke-all, account deletion. Tokens of an account being deleted are refused at once.
  - The gateway's per-room counters and the image prune map are bounded.
  - `AccessService.readProject` (unused) is gone.
- **RP1.16 / PS-15:** SQLite `journal_size_limit` 64 MB, `mmap_size` 256 MB, and `PRAGMA optimize` at open and every 6 h.
- **RP0.2 fix:** the event-loop gauge reported the sampling interval itself (about 20 ms on Linux, 31 ms on Windows) as delay. It now subtracts the idle baseline.

**Client**
- **RP1.20 / PN-4: lost edits on project switch.** `load`/`loadShared` send every pending debounced save first, and the staged batch keeps the project id it was staged in. Edits made less than 400 ms before switching projects used to be sent to the new project and lost.
- **RP1.19 / PR-5:** undo history resets on load and keeps at most 200 steps.
- **RP1.21 / PN-12:** a failed image fetch is retried with backoff (1 s up to 60 s, 5 tries). It used to stay blank for the whole session.
- **RP1.22 / PN-14:** new `SessionScope.userId`. The personal theme library is keyed on it: a different account never sees the previous one's themes, and a failed load is retried.
- **RP1.23 / PN-17:** cursor broadcasts skip sub-pixel moves and always send where the cursor stopped.
- **RP1.17 (part):**
  - `shownElements` is a computed, with a top-first copy for hit tests (two callers used to reverse it in place).
  - A no-op item move keeps the schema identity.
  - The eraser rejects strokes by bounding box before any per-point work.
  - Baseline font metrics are cached.
  - The home showcase holds while off screen or in a background tab.
  - `pointercancel` ends grid-cell and diff-split drags.

**MCP (RP1.24 part)**
- Batch writes send `?return=none`.
- Results are compact JSON (indentation was about a third of the tokens).
- 30 s request timeout.
- 429s are retried for any method, honoring Retry-After (capped at 10 s). 502/503/504 and network errors are retried only for idempotent methods. 3 tries.

### Not done in Wave 1 (moved later)
- RP1.17 snap-target cache, RP1.18 thumbnail index/`picture` render, the rest of RP1.24 (compact project summary, region-only render images, auto_layout/connect_items batching, raw image upload, HTTP endpoint limits). Reasons are in the [work log](round2-worklog.md).
- RP0.1 baseline harness run.

## Wave 2: resource limits and child-row scoping

### Security (`audit/security-r2`)
- **RS2.5 / AZ-4: child rows scoped to their project.**
  - Element, table, column, index and relationship lookups use `{ id, projectId }` (columns and indexes through their table) instead of the id alone. A stale id → project entry in the access cache can at worst give 404; it can no longer reach another project's row.
  - Regression spec on a real SQLite database.
- **RS2.5 / AZ-11:** a project the caller can't open answers 404, like a missing one. Read-only and owner-only refusals stay 403.
- **RS2.5 / AZ-12: integrity.**
  - Index columns must belong to the index's table.
  - Message ends must be participants of the message's diagram (REST and batch).
  - The roster shows "Owner" from the server's `isOwner`; a collaborator can't use "Owner" as a display name.
- **RS2.1 / DS-2: large-body gate.**
  - Ahead of the 10–200 MB parsers, a body is admitted only when it declares Content-Length, comes from an identified caller and can write the project.
  - A 320 MB shared byte budget allows at most 2 in flight per caller. It must arrive within 60 s.
  - Anonymous or brand-new callers can no longer make the server buffer big bodies.
- **RS2.3 / DS-4, DS-14, DS-18: project-file caps.**
  - Per table: columns 1000 and indexes 500, with totals of 50k and 20k.
  - Per index: 100 columns.
  - Type args: 500 × 255 characters.
  - Per file: relationships 20k, diagrams 1k, participants 5k, messages 20k, themes 100.
  - Counts are checked before any item is parsed.
  - Overlong participant and message labels are cut to the DTO limits instead of failing.
  - Theme parts are size-checked before item validation.
- **RS2.2 / DS-3:**
  - The same caps apply to single REST creates.
  - At most 50 active share links per project.
  - Failed imports release the files they stored.
  - Orphaned uploads in every project are swept every 6 h.
- **RS2.4 / DS-5:** exports of the same project and level share one run; at most 2 run at once (503 otherwise).
- **RS2.6 / DS-15:** raster uploads are limited to 16,384 px per side and 100 megapixels.

### Not done in Wave 2 (security)
- **Dormant guest-project purge:** this deletes people's data, so it needs a retention decision from the owner.
- **Per-project content-byte quota.**
- **Streamed export.**
- **DS-13:** aggregated 4xx analytics.
- **20 new guests per address per day:** the 30-per-hour mint budget stays, because a stricter daily cap would lock out shared networks.

### Behavior changes to know
- Requests for a project you can't open now get 404 instead of 403.
- A big upload, import or batch without `Content-Length` (chunked) gets 411. Browsers, the MCP server and the desktop app all send it.
- An import that exceeds a cap fails with a message naming the array and its limit.

### Performance (`audit/perf-r2`)

**Server**
- **RP1.5 / PN-1:** CORS preflights are cached for 2 h (`Access-Control-Max-Age: 7200`), so the hosted web app pays one per URL per 2 h instead of one per request.
- **RP1.13 / PS-10:** the self-host/desktop static client is compressed, and hashed bundles (`main-AB12CD34.js`) are served `immutable` for a year.
- **RP1.14 / PS-11:** uploads check the stored file by size instead of hashing it again (the sha256 is computed once on the way in). The media migration still checks hashes.
- **RP1.10 / PS-7, PS-13:**
  - Element, table and diagram creates no longer read the whole project row first.
  - Batch delete checks load ids only.
- **RP1.9 / PS-6:**
  - Import inserts are multi-row (up to the 10,000 bound-variable limit) and skip TypeORM's re-select.
  - The analytics purge deletes in batches of 5,000 and yields between them, instead of one long transaction.
- **RP1.12 / PS-1, PS-16: desktop sync.**
  - The forwarding proxy passes `If-None-Match` to the server and the server's `ETag` back, so reopening a server-backed project is a 304.
  - A 10 s sync pass that finds nothing to do no longer rewrites the link row.

**Client**
- **RP2.1 / PN-3: deleting a selection is one request.** Deletes queued back to back go out as one `PATCH /batch { deletes }`. Any other write closes the group, so order is kept. If the batch is refused, each row falls back to its own DELETE, as before. A single delete still uses its own route.
- **RP2.3 / PN-4 (part): edits survive closing the tab.**
  - Hiding or closing the page sends the staged batch at once as a `keepalive` request, which the browser completes after the page is gone.
  - The browser asks before leaving only while an ordinary write is still unsent. This prompt never appears on desktop.
- **RP2.2 / PN-8 (part):** group/ungroup and diagram z-order are staged, so each is one `PATCH /batch` on the write queue with rollback. They used to be N parallel PATCHes outside the queue.
- **RP1.12 / PN-13:** the desktop sync UI polls one endpoint instead of three, and only while the window is visible and a server is set up. It backs off to 60 s on errors and ignores identical answers.

### Not done in Wave 2 (performance)
- **RP2.2 rest:**
  - column reorder as a batch section;
  - `duplicateTable` and the undo restores through `/clone`;
  - the sequence starter;
  - deleting `duplicateSequence`.

  These change how undo re-creates rows, which should be tested by hand.
- **RP2.3:** staging long text/code/grid edits after 2 s idle (PN-7). It writes into the store while a contenteditable is being typed in.
- **RP3.1–RP3.9:** the rendering restructure. Each step needs the RP0 harness and the canvas in a browser.
## Wave 3: realtime, client content, server write path

### Security (`audit/security-r2`)
- **RS3.1 / DS-8, AU-12: realtime abuse.**
  - New connections are budgeted per client address (burst 60, then 1/s).
  - The address follows `TRUST_PROXY_HOPS` like Express: with no proxy, `X-Forwarded-For` is ignored. IPv6 is bucketed by /64.
  - At most 50 view-only sockets per share link, and the last 20 of a room's 200 slots are kept for the owner and editors.
  - A room's roster goes out at most once per 250 ms. Bursts of joins, leaves or presenting steps coalesce into one roster.
- **RS3.2 / DS-10, CL-3: live frames.**
  - Iframes lose `clipboard-read`, `allow-popups-to-escape-sandbox`, `allow-modals` and `allow-downloads`.
  - Anyone but the owner sees the page's host and a Load button. Nothing is requested before they click, and private/localhost addresses carry a warning.
  - Loaded frames shown to non-owners keep a host label.
- **RS3.3 / CL-4, AU-15:**
  - A live frame can't show the app or its API: the client refuses it, and so does the server, on element writes and batch patches. Batch patches skipped the URL check before.
  - Desktop opens external links only within 5 s of a click or key press.
- **RS3.4 / CL-6, CL-7, CL-8:**
  - Animation parts must be a paragraph, the diff or an id.
  - Selectors are CSS-escaped, and a slide whose animations fail still renders.
  - Grid cell styles are validated on read and on server writes.
  - The slide SVG sanitizer is an allow-list.
  - The sandbox backend mirrors all of it.
- **RS3.5 / CL-9:** signing out (or deleting the account) clears the person's browser-storage traces and reloads the app, dropping every in-memory cache.

### Not done in Wave 3 (security)
- Roster diffs (a protocol change); per-room cursor/laser budget (perf RP3.12).
- `frame-ancestors` for the hosted client: its static host is configured outside this repo (owner to-do / decision D1).
- Desktop renderer-side 250 MB file parse.

### Behavior changes to know
- People opening someone else's project click to load each live frame.
- Pages in live frames can't `alert()`, download files or open popups outside the sandbox.
- Embedding DevDesigner's own URL in a live frame is refused.
- Signing out reloads the app.

### Performance (`audit/perf-r2`)
- **RP2.4 / PN-5:** a tab whose socket reconnects with a revision it hasn't seen sends its pending saves and then re-reads the project (a 304 when nothing changed). Changes made while it was offline used to never arrive.
- **RP1.11 / PS-9:** socket compression without context takeover, at level 3. Idle sockets no longer each hold a zlib window.
- **RP3.12 / PS-9:** cursors go to a room once per 50 ms, all in one frame.
- **RP2.8 / PS-2 (part):** a batch edit and its revision bump commit together, once.
- **RP2.9 / PS-7:** batch rows share prepared UPDATEs by changed-column set, moves skip class-validator, and analytics tallies a batch. A 2,000-element move went from ~215 ms to ~85 ms.
- **RP3.10 (part) / PR-7:** present mode keeps only the current slide ±1 mounted.

### Not done in Wave 3 (performance)
- RP2.6 batch `creates` (security review; consumers come with Wave 4 MCP).
- RP3.10 progressive deck render; RP3.11 morph persistent nodes (browser work).

## Wave 4: MCP and desktop hardening, load and caching

### Security (`audit/security-r2`)
- **RS4.1 / DS-6, DS-17: MCP tool work.**
  - The SQL import tokenizer is linear (it was quadratic on unterminated quotes, brackets and comments).
  - `render_preview` stays under 16 MP.
  - Layout overlap checks sweep along x and stop after 4M comparisons.
  - The image fetcher also blocks IPv4-compatible IPv6 (`::/96`), and a spec pins ipaddr.js ≥ 2.
- **RS4.2 / DS-7: remote MCP front door.**
  - The token is checked with the API (cached) before the body is read, and bad tokens are limited per address.
  - Per-token bucket and concurrency line, a global cap, and timeouts.
  - Optional `MCP_FORWARD_SECRET` lets the API apply per-IP limits per MCP caller.
- **RS4.3 / AU-13, CL-9, AU-16:**
  - Sync remotes need https, except this machine, `.local` / `.test` names and private-network addresses.
  - The desktop opens project files up to 100 MB.
  - No DevTools menu item in packaged builds.
  - A Linux no-keyring warning.

### Not done in Wave 4 (security)
- RS4.4 code signing and fuses (needs certificates).
- Desktop secrets over IPC instead of env (small gain; see the worklog).

### Behavior changes to know
- Adding a sync server at a public `http://` address is refused; use https.
- The remote MCP answers 401 for a bad token before reading the request, and 429/503 when a token or the server is busy.
- Desktop project files over 100 MB are refused.

### Performance (`audit/perf-r2`)
- **RP6.1 / PM-2: the remote MCP keeps a session per token** (keyed by the token's hash, after the front door has verified it). Its graph cache (304s) and undo now survive between calls. At most 200 sessions, 30 minutes idle and 512 MB of cached bodies; a refused token drops its session.
- **RP6.2 (part) / PM-3: the undo journal** is capped at 48 MB over 8 projects. A tool that wrote nothing skips the after-read.
- **RP1.24 (part) / PM-15:** remote MCP JSON answers of 1 KB or more are gzipped when the client accepts it. Event streams pass through.
- **RP6.3 (part) / PM-1:** `create_presentation` and `add_slides` put every slide on its layout with one batch and one import. It used to be a graph read, a PATCH and a POST per placeholder, slide after slide. The shared remap now keeps a placeholder's link to an existing layout item under `linkExisting`.
- **RP2.4 follow-up:** a reconnect re-read keeps the home view and theme library objects when they didn't change.
- **RP4.1 (part) / PN-2: startup.** The project the first screen opens (deep link, or the remembered one on `/`) has its graph requested at bootstrap, and the editor mounts while the project list loads. The graph now arrives before the list request starts.
- **RP4.3 (part) / PN-6: Projects dialog.** Thumbnails rebuild only when a project's revision changed. Opening the dialog used to download every project's graph (8 for 8 projects; now 0, or 1 per changed project), and the list refreshes without a loading flash.
- **RP4.4 (part) / PN-10: startup bundle.** The editor's picture renderer, the code-block sizer and the sandbox backend (with the project-file parser) load on demand. `main` went from 477 kB to 302 kB raw; the initial total from 946 kB to 799 kB raw (239 kB to 198 kB transfer). The budget is now 850 kB warn / 1 MB error.

### Not done in Wave 4 (performance)
- RP6.3 layout frames: `applyDesign` still POSTs layout frames and their items one by one. Folding them into one import needs a POST-vs-import parity spec (defaults, zIndex, order shift).
- RP6.4 tool consolidation (decision D4).
- RP4.2 IndexedDB cache; RP4.5 media streaming and signed URLs; RP4.6 same-origin API (D1).
- RP4.4 rest: non-blocking font CSS and per-family metric invalidation (text measurement depends on font timing; needs care), the `@defer` panes. Deck-compare already loads in its own chunk.
- RP4.3 rest: drawing the open project from memory, downscaled media, persisting pictures in IndexedDB.
- RP4.1 rest: socket connect in parallel, `@defer` Home.

### Behavior changes to know
- The remote MCP remembers a token's undo history and cache for up to 30 idle minutes.
- On a refresh or deep link, the editor appears while the project list is still loading.
- MCP `duplicate_slide` and undo restores keep a slide's placeholders linked to their layout (they were unlinked).

## Wave 5: server structure (perf)

### Performance (`audit/perf-r2`)
- **RP5.1 / PS-2: theme libraries move out of the `projects` row** into a new `project_themes` table. Every edit's revision bump rewrites the `projects` row, and every plain project load (access checks included) read the whole library with it; now the library is read with the graph and written only when themes change.
  - Safe under `synchronize` (prod today): the old `projects.themesJson` column stays and is never selected. Boot moves its values over in one transaction (idempotent), and a value an older instance writes there during a deploy wins on read until the next themes write.
  - Migration `AddProjectThemes` creates the table for migration-run databases.
- **RP5.3 (part) / PN-9:** `PATCH /projects/:id/themes { upsert, remove }` merges records by id. The deck's layout autosave and design/theme edits send only their own records, so two editors saving different records no longer undo each other.

### Not done in Wave 5
- RP5.2 desktop sync incremental mirror (needs the desktop app to test against a cloud server).
- RP5.3 rest: `slidePatch` merges for frames and sparse slide order.
- RP6.5 local graph model in the MCP (optional).

### Behavior changes to know
- **Rolling back below this release:** custom themes don't show until you're back on it. They stay in `project_themes`; to roll back for good, copy them back first:
  ```sql
  UPDATE projects SET themesJson = (SELECT themesJson FROM project_themes WHERE projectId = projects.id)
  WHERE id IN (SELECT projectId FROM project_themes);
  ```
- `PATCH /projects/:projectId/themes` is a new write route (same `write` access as `PUT`).


## Wave 6: follow-ups (perf, in the order 5, 7, 6, 4, 3, 8)

### Performance (`audit/perf-r2`)
- **RP6.4 / PM-4, PM-11: MCP tool list trimmed.** 92 tools (165.5k characters of schema) become 79 (122.3k).
  - 14 tools fold into others: `set_sequence_diagram_title`, `update_message`, `move_element`, `delete_element`, `delete_table`, `delete_relationship`, `add_arrow`, `add_shape`, `add_text`, `create_presentation`, `list_changes`, `get_grid_table`, `scale_tables`, `isolate_morphs`.
  - Their replacements: `update_sequence_diagram`, `update_messages`, `move_items`, `delete_items`, `connect_items`, the new `add_elements`, `add_slides`, `undo_last_change { dryRun }`, `get_items_detail`, `scale_items`, `set_morph_tag { isolateUntagged }`.
  - The old names are hidden from `tools/list` but still answer, so existing prompts and scripts keep working.
- **RP2.6, RP2.2 rest / PN-8, PM-6, PM-11: batch creates.** New `POST /projects/:id/insert-content`: creates the rows of a file under the ids they carry, at their own place and stacking, in one transaction, through the hardened import path.
  - Undoing a table or sequence-diagram delete is one request (it was one per table, column, index, relationship, participant and message).
  - `duplicateTable` is one `POST /clone` and one undo step.
  - MCP `add_elements` and `connect_items` send one request; `auto_layout` sends one batch.
- **RP4.2 / PN-14: the editor paints a project from this browser's cached copy while it loads.** The copy is read-only until the server's copy replaces it, about one round trip later.
  - The copies live in IndexedDB (`dd-cache`) and follow the RS3.5 privacy contract: hashed user keys, a full wipe on sign-out, sign-out-everywhere and account delete, and when a different user uses the browser.
  - A new build drops them. They are capped at 10 MB per graph and 50 MB in all.
  - They are never used for share links, guide sandboxes or desktop.
- **RP6.3 / PM-1: design switches send layout frames in one request.** Layout frames, their items, placeholder copies and master items go out in one `insert-content` per step, where each used to be its own POST.
  - Parity specs cover every built-in layout set (parser) and identical stored rows (server).
- **RP5.2 / PS-1: desktop sync.**
  - New `GET /projects/revisions` (one small answer); the 10 s poll uses it instead of both full project lists.
  - `GET /projects/:id/export-file?omit=<sha256,...>` leaves out media the desktop already has; the desktop fills those images from its own copy of the same project.
  - Older servers fall back: the lists for revisions, and the full file for an export.
  - Measured on a local project with 10 images: 2.74 MB down to 203 KB per pull.
- **RP5.3 rest / PN-9: `slidePatch`.** Slide frame updates send only the keys they change; null removes a key, and the server checks the merged config like a full one.
  - A slide reorder sends `{ order }` per moved slide.
  - Two editors changing different keys of one slide no longer undo each other.

### Bug fixed while testing
- The editor ran `store.load()` inside its route effect, so any signal a load reads synchronously became a dependency. The new cache code read the schema there, and the editor then reloaded on every change: a request loop.
  - Caught in the browser before commit. The editor now loads untracked, and a spec fails if a load makes its caller depend on what it reads.

### Behavior changes to know
- **New routes:**
  - `POST /projects/:projectId/insert-content` (`write`, ordinary rate limit; UUID ids only, a taken id is a 409 and nothing is written);
  - `GET /projects/revisions` (`caller`; a project-scoped token sees its own project).
- **Export:** `GET /projects/:id/export-file` accepts `?omit=` (at most 100 sha256 hashes). Images it lists come with `sha256` and `omitted: true` and no data; such a file isn't importable until the data is filled in.
- **Deploy the API before (or with) the client:** an older API refuses `slidePatch`, and the client then rolls the slide change back.
- Undo of a table or diagram delete restores the same ids (it already did); it now waits on the write queue behind the delete it undoes.
- The editor may briefly show the cached copy read-only, then switch to editable. If the server can't be reached, the cached copy stays on screen, read-only, with a Retry.

### Not done (performance)
- RP3.x rendering structure: waits for the RP0.1 baseline, so it can be measured.
- RP4.5 media streaming and signed URLs: needs the RS3.5 signed-media design.
- RP5.2 rest:
  - incremental mirroring from relayed mutations;
  - the ETag'd graph for mirrors (the omitted-media export covers most of the bytes).
- RP5.3 rest: sparse slide order. With `slidePatch` a reorder already sends only `{ order }` per moved slide; the rows are still rewritten.
- RP6.5 local MCP graph model (optional).
- Security RS4.4: code signing waits for certificates (D3).


## Round 3: desktop and canvas performance (audit 09)

Numbers and checks are in [09-desktop-and-canvas-performance.md](09-desktop-and-canvas-performance.md#8-results).

### Performance
- **RD1: slides draw only what is on them.**
  - `FramePictureIndex` finds a slide's items, including lines that only cross it. Thumbnails skip animation steps and are drawn only while their panel is on screen, in short slices.
  - Presenting, exports and project previews use the same trimmed drawing.
- **RD2: faster desktop start.**
  - `desktop/scripts/bundle.mjs` bundles the server and the MCP server into one file each. Only native modules and the updater are installed next to them.
  - `EarlyClient` serves the page from disk while the server starts and holds its API calls until then.
  - The server says when it is ready, and its compiled code is cached per app version.
- **RD3: cheaper drag and typing.** Element boxes, slide stacking, shape views, slide layers and the minimap are worked out once per changed row instead of for the whole project on every frame.
- **RD4: smaller off-screen margin on crowded canvases** (`cullArea`), in place of the overview branch.
- **RD5: Projects screen.** A preview is built when its card comes into view and kept in IndexedDB (`dd-previews`) by project revision and theme. It follows the graph cache's privacy rules, holds at most 60 MB, and is deleted on sign-out.
- **RD6: smaller downloads.** The home page, the deck panels and the animation screens load when first shown.
- **Smaller desktop app.** The installer leaves out Chromium's texts in languages other than English and SQLite's C source: 396 to 340 MB installed, 120 to 109 MB to download (Windows).

### Bugs fixed on the way
- **Endless failed saves on older decks.** Slides saved with a setting that no longer exists (`stage`) had every slide update refused, and the editor retried at once, forever: 18 failed saves in 20 seconds, with "Couldn't save your changes" on screen. The server now drops unknown *stored* settings (unknown settings in a request are still refused), and the editor waits a minute before repeating a fill-in that did not stick.
- **Exporting a stacked slide** could use the first slide's background.
- **The desktop release failed** after RD2 was merged: the stage script only worked when started from the repo root, and the release starts it in `desktop/`.
- **Pictures of synced projects didn't load in the desktop app** (they did in the browser). The copy kept on this computer gave every picture an id of its own, but the editor shows the server's version of the project and asks for the server's ids.
  - Copies now keep the server's picture ids, and offline edits are sent with the same ids.
  - An item that isn't copied yet is looked up in the project that is open. This used to work only with a single synced project.
  - Copies made by older versions are written again at the first sync after the update (`RefreshSyncMirrors`). The files are not downloaded again.

### Behavior changes to know
- `npm run dist:desktop` fails when a server dependency can't be bundled and isn't on the allow-list in `bundle.mjs`. Add it there on purpose.
- A new entity or migration still needs only its file: the bundle finds them by name (`*.entity`, numbered files in `migrations/`), like the server does.
- Electron takes its interface language from the shipped texts, so the desktop app now runs in English on every computer. The spell check dictionary still follows the computer's language (`desktop/src/spell-check.ts`), but the dates in the project list and the API tokens dialog are now in English, like all other dates.

### Not done
- RD7: a new desktop release.
- `perf/canvas-overview` stays unmerged. The audit says when to pick it up again.

---

## Bug fixes: slides, frames and sharing (2026-12-30)

- **Ctrl+E on a presentation** now offers "All slides (PDF pages)" first. It appears when a slide, or something on one, is selected, and when nothing is.
- **Drawing a frame follows the drag.** The Frame tool started on A4 landscape, which forced its proportions on every drag. It now starts free-form, and page sizes are still in the tool's menu. A small frame also keeps the size it was drawn at.
- **Morph stacking is the same in both directions.** Objects that share a layer number swapped places when going back a slide. The order now comes from how each slide is painted (`morph-stack.helper.ts`), and going back is the exact mirror of going forward. New shapes also no longer reuse a layer number that is taken.
- **Focus mode:** clicking outside the slide clears the selection.
- **Sharing a synced project from the desktop app** opens the project on its server in the browser, with the share dialog open (`?share=1`). The app syncs with an API token, and the server refuses to manage share links with one (RS1.4), so it can't be done inside the app. Projects that are only on this computer show no Share button.
  - The app only knows the server's API address. Where the web app has an address of its own, the API server now sends `/projects/<id>` on to `PUBLIC_APP_URL` (`app-page-redirect.ts`). This also fixes the "open on server" link. The server has to be deployed for both.
- **View-only links show no editing controls** (`store.viewOnly`). Viewers keep Select, Hand, Laser, zoom, minimap, presenting, export, copying code, and a table's indexes, SQL and details. A "View only" label replaces undo and redo.

---

## Polish pass: performance, presentations, accounts, projects, PostgreSQL (2026-12-31)

**Commits:** `git log d84692e..` on `polish/perf-and-slides`

Frame rates below were measured with the CPU slowed 4x, on large test projects made of one kind of item each.

### Canvas
- **Elements are separate components**, drawn in runs of about 64 per `<svg>`, so a change repaints one run instead of everything. Dragging with everything in view: shapes 19 to 57 fps, text 25 to 60, grid tables 21 to 50, code 15 to 41.
- **Culling goes by drawing cost** (`totalDrawCost`), not by the number of items. Projects of code blocks and grid tables now skip what is off screen too.
- **Light table rows.** Buttons, menus and handles exist only on the table being worked on. Zoomed out, a table is two blocks of text and its key marks.
- **Panning and zooming move one compositor layer**, except in very crowded views, where that is slower.
- **Large schemas** (whole project in view): panning 6 to 60 fps, dragging a table 7 to 60, zooming 8 to 26.
- **Slower:** zooming a canvas full of code blocks went from 51 to 44 fps.
- **Below 30% zoom** pressing a table takes hold of the table, not of a cell.
- **Zooming goes down to 10%**, like "Zoom to fit" already did.

### Presentations
- **Editing:** side panels, layout thumbnails and stacking no longer redo their work on every frame of a drag (slow frames in one drag: 59 to 2). A deck's panels are on the page only near the screen.
- **Presenting:** the first slide shows after about 0.5 s (was 1.8 s, and 3.7 s for a deck of 87 slides); the rest is drawn in the background, nearest first. The next morph is built while the slide rests.
- **Presenter window** (P) with notes, timer and next slide; B / W blank the screen; a number and Enter goes to that slide; F toggles full screen; touch screens can swipe.
- **Focus mode:** scrolling zooms out to the area around the slide, and a trackpad, Shift + scroll, the middle button, Space or the Hand move around it, all without Ctrl and also from beside the slide. "Back to slide" undoes it. The canvas itself stays locked.
- **Quicker building:** new presentations land in free space and open in focus mode; one click types into an empty placeholder, and Tab goes to the next.

### Editor
- **Keys:** arrows move the selection (Shift: 10), Ctrl+D duplicates, Ctrl+X cuts, Ctrl+A selects all. A run of arrows is one undo step.
- **Schema problems** are counted in the status bar, with a list that jumps to each.
- **SQL import in the app** (menu, command palette, projects dialog, dropping a `.sql` file), and SQL export for MySQL, PostgreSQL and SQLite. The parser and the generator live in `shared/`.
- **Phones and tablets:** two fingers zoom and move the view, and one finger moves it from empty canvas or anywhere in a view-only project (`TouchGesturesService`). Below 640px the bars are smaller, the minimap is hidden and the selected item's toolbar sits at the bottom.
- **Floating toolbars** stay clear of the tool dock and the window's edges (`ddKeepOnScreen`).

### Accounts and projects
- **Password reset by email** (Resend or SMTP). The link works once, for an hour, and using it ends every session.
- **Sign-in forms** are real forms with named fields, so browsers offer to save the password.
- **Trash:** deleted projects can be restored for 30 days (`TRASH_DAYS`). Their share links stop at once.
- **Version history** with a picture of each version; restoring one can be undone (`VERSION_HISTORY_DAYS`).

### Server
- **PostgreSQL** with `DATABASE_URL`, for looking at and editing the live data in a database viewer. See [`docs/postgres.md`](../postgres.md). SQLite stays the default, and the desktop app always uses it.
- **Dependencies:** advisories in ws, parse5, js-yaml, cross-spawn and hono patched.

### Bugs fixed on the way
- **Duplicate** on a project copied only its name; it now copies everything in it.
- **Ctrl+K and ?** no longer open behind a dialog.
- **Holding Space and dragging from an item** moves the view; it used to move the item.
- **Tables on slides** no longer count in the schema check or the SQL export.
- **Relationships that cover a primary key of several columns** are exported as one foreign key.

### Behavior changes to know
- **An entity change needs two migrations**, one per database: `server/scripts/generate-migration.ts` writes both, and the specs fail when one is missing. `npm test` also runs the server suite on PostgreSQL (`npm run test:postgres`).
- **"Forgot password?" shows only when the server can send mail:** `RESEND_API_KEY` or `SMTP_URL`, plus `MAIL_FROM`.
- **The server refuses to start** when `DATABASE_URL` points at an empty database while the SQLite file has projects, until `DATABASE_COPY_FROM` says what to do.
- **`/_db` is off** when `DATABASE_URL` is set.
- **Pictures and videos of projects in the trash** still count toward the owner's storage.

### Not done
- PostgreSQL has been tested on an embedded server only, not on Railway or with HeidiSQL itself.
- The presenter window has not been tried in the desktop app.
- Ctrl+X cuts elements, not tables or diagrams.
- 12 moderate npm advisories are left; they need major upgrades.
