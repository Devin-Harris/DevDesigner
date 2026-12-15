# Round 2 work log (for review)

A running log of what was done for the round-2 audits ([05](05-security-round2.md), [06](06-performance-round2.md), [07](07-master-plan-round2.md)). It covers decisions made without asking, things tested by hand, and what was skipped or deferred and why. [CHANGELOG.md](CHANGELOG.md) ("Round 2") has the user-facing summary per wave.

Branches:
- `audit/security-r2` has the RS steps.
- `audit/perf-r2` has the RP steps, rebased onto security at each wave boundary.
- This log lives only on `audit/perf-r2`, so it never conflicts with the security branch.

## Decisions taken without asking (owner decisions in 07)

| Id | Decision | Why |
| -- | -------- | --- |
| D1 same-origin API | **Not done** (RP4.6 skipped) | Needs Railway proxy config outside the repo. Revisit when you can set it up. |
| D2 email verification | **Interim:** OAuth only links to an existing password account after the password is confirmed. No email provider. | No provider is configured. This closes AZ-1 without one. |
| D3 code-signing certificates | **Not done** (RS4.4 skipped) | Needs certificates. |
| D4 MCP consolidation without aliases | **Deferred** (RP6.4) | Removing tools breaks prompts and evals that name them. Needs your OK. |

## Wave 0 (2026-12-13)

- Security RS0.1-RS0.6 committed and pushed (see CHANGELOG). PoC specs pass and `npm run verify` is green.
- Perf RP0.2/RP0.3 hooks shipped. The **RP0.1 baseline run is still open**.
- Owner to-dos (RS0.7): rotate the `.mcp.json` prod token, and check `DB_ADMIN_PASSWORD` length in Railway (≥32 or unset, or the boot fails).

## Wave 1 security (2026-12-13)

Commits on `audit/security-r2`: `625d389` origin guard, `6e67a6f` session-only, `c4fc65c` guest cookie, `8b18755` hygiene, `d1f57de` desktop session, `127882f` auth (OAuth link, nonce, admin bootstrap, backoff, password change), `8db5e58` changelog. `npm run verify` green at the tip: shared 226, server 400, MCP 59, desktop 24, client 420. The individual commits were not built one by one; some depend on later ones (for example `app.component.ts` uses both the guest and the OAuth changes).

### Choices made along the way
- **OAuth nonce lives in sessionStorage, not a cookie** (the plan said "nonce cookie"). The API and client are on different sites in prod, so a cookie set by the API would be third-party/partitioned. The client keeps the nonce and sends only its SHA-256 to `/auth/oauth/:provider?nonce=`; the server stores the hash in the state cookie and checks it on exchange/link.
- **The link step (D2 interim) is used only for unverified password accounts.** Password accounts that already have `emailVerifiedAt` (after linking once) sign in with OAuth directly.
- **The guest cookie is minted on the first write only, not on GETs.** This avoids minting several ids from parallel first-load GETs. A guest who only reads has no identity, which is all they need.
- **`X-Guest-Id` stays in CORS `allowedHeaders` for one release.** The server ignores it; removing it now would make preflights fail in tabs still running the old client. Perf RP1.5 can drop it after the next deploy.
- **`/_db` behind `AdminGuard` was not done** (RS1.6 bullet). The auth cookie is `SameSite=None; Partitioned` on the API site and isn't sent on a top-level navigation to the API domain, so a guard would lock the admin out of the GUI. It stays read-only, rate-limited and password-gated (RS0.6). Better long-term: reach it only via `railway run` or private networking.
- **Self-host setup token** replaces "first account becomes admin". The token is printed once at boot as `${PUBLIC_APP_URL}/?setup=<token>`; the client keeps it in sessionStorage until an account is created.
- **Deleted sessions after restart:** the boot now loads every account's `tokenVersion` (id + int; small). Once loaded, a JWT for an unknown id is refused.
- **Desktop:** the main process now calls `/auth/desktop` with the control token and writes the `access_token` cookie into `session.defaultSession`. The page gets `devdesigner.refreshSession()` over IPC if the 7-day cookie expires while the app is open. **Not run in a packaged desktop build**; specs cover the server check. Worth a manual launch of `npm run build:desktop` before release.

### Tested by hand (dev servers on :3000 / :4242, curl with a cookie jar, no changes to your account)
- Origin guard: `Origin: https://evil.example` POST gets 403; `Origin: http://localhost:4242` and no Origin get through.
- Guest identity: GET mints no cookie; a forged `X-Guest-Id` lists nothing; the first POST mints a 32-char httpOnly `dd_guest`; `adopt-guest` refuses an id with no projects, adopts one with projects into a fresh browser, and refuses to swap a browser that already owns guest projects. The test project was deleted afterwards.
- OAuth: start without a nonce gets 400; with a nonce it 302s to GitHub with PKCE; an exchange with the wrong nonce gets 401. **The full GitHub round trip and the link dialog were not clicked through** (they need your GitHub sign-in).
- Login backoff: the 7th wrong password for one email from one client gets 429.
- Form-encoded login POST gets 400. `/auth/desktop` on the web server gets 404.
- **Client UI not checked in the browser:** your `ng serve` on :4242 serves a stale prebundled `@devdesigner/shared` (new `scrubUrl` export), so the page is blank until you clear `client/.angular/cache/*/client/vite` and restart it. I didn't restart your process. Things to click once it's up: Account settings → Password section and the "Also revoke all API tokens" box; sign-in with GitHub on an email that has a password.

## Wave 1 performance (2026-12-13)

Commits on `audit/perf-r2` (after rebasing onto security wave 1): `f98556d` server indexes/cache/visits/list/pragmas, `b7ea6d1` per-request auth + token cache, `710fc8b` client, MCP commit, event-loop gauge fix. `npm run verify` green: shared 226, server 410, MCP 63, desktop 24, client 429.

### Choices made along the way
- **RP1.12, RP1.14 and RP1.15 were planned for Wave 2** ("after RS0.x/RS1.8 merge"). Their security prerequisites are already on this branch, so RP1.15 was done now; RP1.12 and RP1.14 are still open.
- **Project list ETag:** Express already adds a weak ETag (body hash) to every JSON response, so RP1.4 only needed the column selection.
- **Viewport in the graph cache:** cached bodies are patched on their next read (parse + stringify, no DB) rather than evicted. Keying on a viewport version would still have meant a full rebuild after every pan.
- **Visits throttle is in memory:** after a restart the first open of each link writes once again. That is harmless (an upsert).
- **API-token cache (30 s):** revoke, revoke-all and account deletion clear it immediately, so the 30 s is only how long a row edited directly in the DB (an expiry change) takes to show. Expiry itself is checked on every hit.
- **History cap is 200 steps;** older steps fall off silently.
- **Project switch flush:** pending saves are sent immediately, not awaited, so a slow network doesn't delay opening the next project. Edge case: when you switch away from a *shared-link* project with edits queued behind a slow request, the queued request goes out after the share token was swapped and may be refused (the edit is rolled back with the usual "couldn't save" toast). That is the same as before for the token; the project id part is fixed.
- **Event-loop gauge on Windows** still idles around 10-15 ms (timer intervals there jitter between about 20 and 31 ms). On Linux (Railway) the baseline is stable, so prod readings are real delay.

### Deferred, and why
- **RP1.17 snap-target cache** and **RP1.18 thumbnails**: they change canvas rendering in ways the unit tests don't cover, and the browser couldn't load the app this session (the stale Vite cache noted under Wave 1 security). Better done with the canvas in view.
- **RP1.24 remainder**:
  - Compact project summary with filters (PM-5): changes what agents see. It needs the evals to confirm agents still find column ids.
  - Region-only render images and bundled fonts (PM-7).
  - auto_layout/connect_items through batch (PM-6): needs the server batch `creates` section from RP2.6.
  - Raw image upload (PM-14).
  - HTTP endpoint limits (PM-15): `mcp/src/http.ts` is security-owned and goes first.
- **RP0.1 baseline run**: still not done. It needs the P0 "small"/"big" scratch projects and a browser that can load the app.

### Tested by hand
- Live dev server (it reloads from this checkout) with your session, read-only: the project list returns only summary columns; project graphs load; `/health/ready` reports the event-loop gauge. SQLite EXPLAIN confirms the orphan query uses `idx_elements_file` and the elements-by-zIndex read uses `idx_elements_project_z` with no temp sort.
- Client changes are covered by unit tests only, for the stale-cache reason above.

## Wave 2 security (2026-12-13)

Commits on `audit/security-r2`:
- `cb1e73f` child-row scoping + 404 (RS2.5);
- `76fedd4` large-body gate (RS2.1);
- `259d190` file caps + image pixel caps (RS2.3, DS-15);
- the row caps / share links commit (RS2.2);
- `a40a02b` media GC;
- the export limiter (RS2.4);
- the CHANGELOG;
- `62e929b` a flaky-test fix.

`npm run verify` green: shared 229, server 413, MCP 59, desktop 24, client 420.

### Choices made along the way
- **404 for "no access":** a project you can't open answers 404 like a missing one, so ids can't be probed. A read-only collaborator trying to write still gets 403, because they know the project exists. Many specs changed from `ForbiddenException` to `NotFoundException` for this.
- **Import stays at 200 MB.** The gate (Content-Length required, identified caller, write access, shared 320 MB budget, 2 per caller, 60 s to arrive) is what removes the anonymous memory risk, so the size itself didn't need to shrink.
- **Caps** are generous (columns 1000/table, 50k total, etc.): a big real schema stays far below them. Over a cap → the message names the array and the limit. Labels that are too long are cut, not refused, so older files still import.
- **Share links:** at most 50 active per project. Revoked ones don't count.
- **Export limiter:** two requests for the same project and level share one run; at most 2 different exports at once (503 + Retry-After after that).
- **Orphan media sweep** every 6 h. Failed imports release their files at once.

### Deferred, and why
- **Dormant guest-project purge:** it deletes people's data, so it needs your retention decision (how long, and whether to warn).
- **Daily guest cap (20/address/day):** not added. The 30/h mint budget stays, because a daily cap would lock out schools and offices behind one address.
- **Streamed export, per-project byte quota, DS-13 (aggregated 4xx analytics):** bigger changes with no urgent risk behind them.

### Tested by hand
On a throwaway server I started myself (`PORT=3999`, a copy of the dev DB in the scratchpad, stopped afterwards):
- anonymous import → 401;
- chunked body → 411;
- brand-new guest batch → 401;
- guest batch on its own project → 200;
- batch on someone else's project → 404;
- own raw upload and import pass the gate (then 400 from the route's own validation, as expected for the probe bodies).

### Incidents
- Your `:3000` dev server stopped when I switched branches mid-wave (it watches this checkout). I didn't restart it, since it's your process. It was back up later in the session.
- `migrate-media.spec.ts` timed out once under the full verify load: a background run's status showed 0 while the log said exit 1, and the branch had already been pushed. It passes alone in about 1 s. I raised its timeout to 20 s on both branches, re-ran verify (exit 0) and pushed again. Since then I read the exit code from the log, not from the task status.

## Wave 2 performance (2026-12-13)

Commits on `audit/perf-r2` (rebased onto security Wave 2). `npm run verify` green: shared 229, server 430, MCP 63, desktop 24, client 439.
- `89d3e25` RP1.5/1.13/1.14;
- `f5ca773` RP1.9/1.10;
- `8cba493` RP2.1;
- `08c6201` RP1.12;
- `cb95d3f` RP2.3 part;
- `45ee785` RP2.2 part.

### Choices made along the way
- **RP2.1, how multi-delete batches:** there is no new "delete items" API.
  - Each row keeps its own optimistic apply, rollback and undo entry, exactly as before.
  - Deletes that are queued back to back join a group. The first one that reaches the head of the write chain sends one `PATCH /batch { deletes }` for all of them.
  - Any other write enqueued in between closes the group, so nothing is reordered.
  - The batch is all-or-nothing. If it's refused, each row falls back to its own DELETE, so one bad row fails alone, as it did before.
  - A lone delete keeps its own route.
- **RP2.3 keepalive:** I tested a credentialed, cross-origin keepalive PATCH with a preflight from your :4242 tab to :3000. It used an empty batch, which changes nothing, and returned 200. So the keepalive path works where it matters.
  - If a browser refuses keepalive, the normal request is used.
  - Bodies over 60 KiB use the normal request.
  - Sandbox projects use the normal request.
- **"Leave site?" prompt:** shown only while an ordinary (non-keepalive) write is unsent. It is skipped on desktop: in Electron a `beforeunload` that cancels silently stops the window from closing, with no dialog.
- **RP1.12, the sync UI poll** now asks for `/sync/links` only:
  - Servers and the default server change only through the app's own actions, which re-read everything, and the app also re-reads when the window comes back.
- **`sync_links.lastSyncedAt`** now changes only when a sync pass actually did something. Nothing in the UI shows it.
- **RP2.2, group/ungroup** used to send N parallel PATCHes outside the write queue, with no rollback. It is now one staged batch with rollback.

### Deferred, and why
- **RP2.2 rest** (column reorder, `duplicateTable`/restores via `/clone`, sequence starter, deleting `duplicateSequence`): these change how undo re-creates rows, which the unit tests cover only partly. Better done with the editor open.
- **RP2.3, 2 s idle staging of long text edits:** it writes into the store while a contenteditable is being typed in. That needs hand testing for cursor jumps.
- **RP3.1–3.9 rendering:** needs the browser and the RP0 harness.

### Tested by hand
- The keepalive probe above.
- **Your :4242 tab is blank again** with `does not provide an export named 'scrubQueryString'`. It's the same stale Vite prebundle of `@devdesigner/shared`. To fix it: stop `ng serve`, delete `client/.angular/cache`, then start it again.

## Wave 3 security (2026-12-13)

Commits on `audit/security-r2`:
- `aedad7e` RS3.1 realtime limits;
- `a530451` RS3.2 live frames;
- `fb094c1` RS3.3 same-origin embeds + desktop gesture gate;
- `f58b332` RS3.4 content robustness;
- `daf66fe` RS3.5 sign-out wipe.

Done in a separate git worktree (in my scratchpad), so your dev servers kept serving `audit/perf-r2` the whole time. Switching branches in your checkout is what stopped `:3000` in Wave 2.

### Choices made along the way
- **RS3.1 handshake budget:** burst 60, then 1 per second per address. That is generous enough for an office behind one NAT reconnecting after a deploy, and it still stops a reconnect flood. The address now follows `TRUST_PROXY_HOPS` like Express. With 0 hops (self-host, desktop) `X-Forwarded-For` is ignored, so it can't be forged.
- **Viewer caps:**
  - 50 view-only sockets per share link.
  - The last 20 of a room's 200 slots are kept for the owner and editors.
  - Sockets that came in with an edit link aren't capped per link (editors are trusted more).
- **Rosters** are coalesced to at most one per 250 ms per room. A presenter's slide change can reach followers up to 250 ms later when several things change at once. A single change still goes out at once.
- **Not done in RS3.1:** roster diffs (every client would need a protocol change) and a per-room cursor/laser budget (that is perf RP3.12's coalescing).
- **RS3.2 live frames:**
  - Anyone but the owner sees a card with the page's host and a "Load page" button. Nothing is fetched until they click, and private/localhost addresses get a warning.
  - Frames shown to non-owners keep a small host label.
  - The sandbox lost `clipboard-read`, `allow-popups-to-escape-sandbox`, `allow-modals` and `allow-downloads`. If you embed something that needs `alert()` or downloads, it won't work in a frame any more. I didn't add an owner opt-in.
  - The reachability probe stays for the owner and runs for viewers only after they click. The iframe makes the same request anyway at that point.
- **RS3.3 same-origin embeds:**
  - Refused on the client and on the server, against `CORS_ORIGIN`, `PUBLIC_APP_URL` and `PUBLIC_API_URL`.
  - While there, I found that **batch patches skipped the live-frame URL check entirely**. They now apply the same rule. The client never framed a bad URL, so this wasn't exploitable through the app.
  - Desktop: Electron doesn't say whether a `window.open` came from a gesture, so external links open only within 5 s of a click, tap or key press in the window.
- **RS3.4 SVG sanitizer:**
  - The audit asked for "no `<style>`" and "hrefs only `#` and `data:image/`". The slide builder itself emits `<style>` (embedded fonts) and `<a href="https://…">` (text links), so the literal version would break present mode.
  - What I did instead:
    - an allow-list of the builder's SVG elements (SMIL is gone entirely);
    - `<style>` kept only without `@import` and with `data:`/`#`/http(s) urls only;
    - image/use hrefs limited to `#` or `data:image/`;
    - http(s) allowed only on `<a>`.
- **RS3.4 grids:** bad cell styles are dropped on read (so old data can't hurt), and the server refuses writes with bad colors (single and batch). The sandbox backend mirrors all the new rules, and the guide/home seeds still parse.
- **RS3.5 sign-out:** the simplest complete wipe is a fresh page load after signing out. Before it, browser storage forgets the last project, per-project views, live-frame choices and the OAuth nonce. Theme and toolbar layout stay.

### Owner to-dos from this wave
- **`frame-ancestors 'self'` for the hosted client:** its static host is configured in Railway, not in this repo. Add the header there, or decide D1 (the API serving the client same-origin), which covers it.

### Deferred
- The desktop 250 MB renderer-side file parse (CL-9, second half).

### Rebase
`audit/perf-r2` was rebased onto `audit/security-r2` after the Wave 3 security push. Every code commit applied cleanly. The only conflict was the order of sections in CHANGELOG.md.

## Wave 3 performance (2026-12-13)

Commits on `audit/perf-r2`:
- `bd983c1` RP2.4 reconnect resync;
- `7264db3` RP1.11 deflate;
- `2d914c0` RP3.12 cursor frames;
- `be32c51` RP2.8 revision in the transaction;
- `ea3500d` RP2.9 batch write path;
- the RP3.10 part (present window).

### Choices made along the way
- **RP2.4:**
  - The `session` event carries the project's revision when the socket joined, and every broadcast carries the revision after it.
  - A tab that reconnects and sees a revision it hasn't seen does three things in order:
    1. sends its pending saves;
    2. waits for the write chain to drain;
    3. re-reads the graph, which is a 304 when nothing changed.
  - The personal viewport is kept, and the shared home view and themes are refreshed.
  - If the user edits while the re-read is in flight, the answer is dropped instead of overwriting their edit. The next reconnect or remote change catches up.
  - A tab whose own write moved the revision while it was disconnected also re-reads, which is harmless.
- **RP3.12:**
  - Cursors go to a room once per 50 ms, every participant's latest position in one `presence:cursors` frame. The sender's own entry rides along and clients skip it.
  - The per-socket sample limiter still applies.
  - Laser samples are not coalesced, because trails need every point.
  - The desktop relay forwards the list, and the client still understands the old single-cursor event (for an older server behind a desktop link).
- **RP2.8:**
  - `PATCH /batch` bumps the revision as the last statement of its transaction. The spec checks it really runs inside the open SQLite transaction.
  - The single-entity routes still bump after commit. They're the rare path now that the editor stages through the batch.
  - The `themesJson` split (the other half of PS-2) is RP5.1.
- **RP2.9:**
  - Rows that changed the same columns share one SQL text, prepared once per batch through the driver's statement cache.
  - Values are converted by TypeORM's own `preparePersistentValue`, and `updatedAt` / `version` are set exactly as `EntityManager.update` sets them (I checked its source).
  - Move and resize entries skip class-validator only when every key is one whose sole DTO rule is `@IsNumber()`, with a finite number. Anything else is still fully validated, and a spec covers the string and unknown-key cases.
  - Measured on a 2,000-element move batch: about **215 ms down to about 85 ms**.
- **RP3.10 (part):** present mode mounts only the current slide ±1. The rest of each deck's pictures stay as blob URLs, not decoded images.

### Deferred, and why
- **RP2.6, batch `creates`:**
  - It needs each service's create checks (images/embeds/grids, quotas, refs, client ids) refactored into a form that runs inside the batch transaction. That is a new write surface the plan wants security to review.
  - Its consumers, the rest of RP2.2 on the client and MCP PM-6, are not built yet.
  - Best done together with the MCP work in Wave 4.
- **RP3.10, the rest (progressive first-slide render, `decode()` ahead):** the present component assumes every slide is rendered, so this needs browser testing.
- **RP3.11, morph persistent nodes:** L-sized, and the plan says to do it last. It needs the browser.

### Not tested by hand
- **Your :4242 is still serving the stale Vite prebundle** (now `does not provide an export named 'gridTextError'`), so I couldn't check the present window or a reconnect in the browser. Stop `ng serve`, delete `client/.angular/cache`, and start it again.
- **Worth a quick check:**
  - present a deck and step through, then jump from the grid;
  - with two tabs open, take one offline (DevTools) and edit in the other, then bring the first back: it should catch up.

## Wave 4 security (2026-12-13)

Commits on `audit/security-r2`:
- `7914ade` RS4.1 MCP tool limits;
- `31cb00f` RS4.2 MCP front door;
- the RS4.3 commit (sync https + desktop).

RS4.4 (code signing, fuses) waits for certificates (D3).

### Choices made along the way
- **RS4.1, SQL tokenizer:** rewritten as a linear scan.
  - A spec fuzzes it against the old regex on 4,000 random inputs built from quotes, brackets and comment characters, so it gives the same tokens, including the regex's backtracking quirks on malformed input.
  - 200k unterminated `[`/`"`/`/*` now tokenize in milliseconds. That was O(n²) before, about a minute at the 500k cap.
- **RS4.1, render_preview:** output capped at 16 MP by narrowing the width. A tall region gives a narrower picture, not an error.
- **RS4.1, layout checks:**
  - Overlap pairs are found with a sweep along x, fuzz-checked against the pairwise loop.
  - A hard stop after 4M comparisons covers a pile stacked in one column.
  - When that stop triggers, `check_layout` reports only the overlaps found so far. Real projects come nowhere near it.
- **RS4.1, ipaddr.js:** it was already 2.5.0 in `mcp/`. The 1.9.1 at the root is Express's and isn't used by the MCP. A spec now fails if that changes.
  - `::/96` (for example `::7f00:1` = 127.0.0.1) is blocked. ipaddr.js calls it "unicast".
- **RS4.2, front door:**
  - The token check is `GET /auth/me` with the caller's token: a valid token returns the user, a bad one returns null.
  - Good tokens are trusted for 60 s and refused ones remembered for 10 s. A revoked token still fails at the API on every call, so the 60 s cache only decides who gets to send a body.
  - Limits I picked:
    - per token: 4 at once (agents call tools in parallel), a line of 16, and 5/s with a burst of 40;
    - overall: 32 running requests (a token's queued ones don't count);
    - 120 s per request.
  - All of these live in `DEFAULT_LIMITS` in `mcp/src/http.ts`.
- **RS4.2, per-IP limits on the API:** the audit gave a choice. I chose the forwarded-IP header, with a shared secret (`MCP_FORWARD_SECRET`, 32+ characters, compared in constant time), over exempting the MCP's IP. An exemption would need the MCP's egress IP, which Railway doesn't keep fixed.
  - Nothing changes until you set the secret on both services. Set `TRUST_PROXY_HOPS=1` on the MCP service on Railway too, so it sees callers' real addresses.
- **RS4.3, https remotes:** the audit said "https except loopback, .local and .test". An existing spec showed `http://192.168.1.20:3000` is meant to work (LAN self-hosting), so private-network address literals are allowed too: 10/8, 172.16/12, 192.168/16, 100.64/10 (Tailscale) and IPv6 ULA.
  - Public hosts need https.
  - Remotes you already saved keep working. The check applies when a URL is added or changed.
- **RS4.3, desktop:**
  - the project-file cap is now 100 MB (from 250);
  - packaged builds no longer have Toggle Developer Tools;
  - on Linux without a keyring, the app logs a warning.

### Deferred, and why
- **Passing `SYNC_TOKEN_KEY` / `DESKTOP_CONTROL_TOKEN` over IPC instead of env:** a process that can read another process's environment runs as the same user and can read its memory too, so the gain is small. The server boot would also have to wait for a message.
- **RS4.4 signing / fuses:** needs certificates.

### Owner to-dos from this wave
- **Optional:** set the same random `MCP_FORWARD_SECRET` (32+ characters) on the API and MCP services, and `TRUST_PROXY_HOPS=1` on the MCP service.

## Wave 4 performance (2026-12-13)

Commits on `audit/perf-r2`, after rebasing onto the Wave 4 security work:
- `4bfcf5c` MCP session cache, bounded journal, gzip (RP6.1, RP6.2 part, RP1.24 part);
- `e87de86` RP2.4 follow-up (found while testing reconnects by hand);
- `2d39b2c` RP4.3 Projects dialog thumbnails;
- `780bd0f` RP4.4 part, startup bundle;
- `5c5ba4a` RP4.1 part, startup graph prefetch;
- `77a7afc` RP6.3 part, slides on layouts in two requests.

### Choices made along the way
- **RP6.1, sessions:** keyed by a hash of the token, never the token itself, and only after the front door verified it. Caps: 200 sessions, 30 minutes idle, 512 MB of cached response bodies in total (the oldest idle session goes first). A token the API refuses drops its session.
- **RP6.2, journal:** I did the byte caps and the "skip the after-read when nothing was written" parts. Per-call memo, lazy snapshots and diffs are not done. The cap is 48 MB over 8 projects (least recently used goes first).
- **RP1.24, gzip:** done in the MCP's own HTTP layer (`mcp/src/gzip-response.ts`), not by a proxy. It holds the SDK's `writeHead` until it knows the body, because the SDK writes JSON answers with `write()` and then `end()`. Bodies over 16 MB are sent as they are.
- **RP2.4 follow-up:** while testing reconnects I saw a re-read replace the theme library with an equal copy, which wakes every reader. Unchanged home view, themes and access level now keep their objects.
  - The `PUT /themes` and `POST /me/themes` I saw after each test move are not caused by this. They are the deck's layout autosave: the rectangle I moved sits on a layout frame, so moving it is a real layout edit. A local move does the same.
- **RP4.3:** the plan's "key thumbnails by (id, revision, dark)" plus "refetch the list on open". The list refresh is quiet (no "Loading…" over the cards), and servers without revisions keep the old rebuild-on-open.
- **RP4.4:**
  - `app.config` bound the editor's renderer and code sizer with `useExisting`, which pulled the SVG builder, the code highlighter and the shape helpers into `main`. They are now lazy facades.
  - The renderer was already async.
  - The sizer is synchronous, so it gained `ready()`, which `prepareSandbox` awaits before `create()` (it already awaited the code font there).
  - The sandbox interceptor imports the backend only for `/projects/sandbox-…` paths, or for any path once a sandbox exists in the tab (its entity and media routes).
  - Sentry was already lazy, and deck-compare already sits in its own chunk.
- **RP4.1:**
  - An app initializer reads the URL (or the remembered project on `/`) and starts the graph request.
  - `ProjectsApiService.getGraph` hands that request to the editor's first load for the same id, once and within 15 s. A failed prefetch is retried, so a legacy guest whose cookie is adopted a moment later still loads.
  - The workspace mounts the editor on the selected id while the list loads. Once the list is in, only a listed project stays open, exactly as before.
- **RP6.3:**
  - `applyLayouts` builds every placeholder copy for every slide, then sends one batch (the slides' `layoutId`) and one `import-content` with `linkExisting`.
  - Copies get increasing `zIndex`, so they stack in slot order above everything, as one POST each did.
  - The shared remap needed one change: under `linkExisting`, `placeholder.of` may name an existing element (it was always dropped).
    - MCP undo restores and `duplicate_slide` are the only other `linkExisting` users. A restored or copied slide keeping its placeholders' layout links is a fix.
    - `duplicate_items` explicitly drops the link of a copied placeholder, so it behaves as before.
  - I left the layout frames themselves (`addLayoutFrame`: a POST for the frame, then one per item). Moving them to an import changes defaults, `zIndex` and slide order (imports shift orders after the existing slides), so they want a parity spec first.

### Tested in the browser (my client on :4300, your signed-in session)
- **RP2.4, reconnect:**
  - I disconnected the tab's socket, moved an element through the API, then reconnected.
  - The tab re-read the project (revision 104 to 105) and showed the new position.
  - The first attempt was invalid (I had only changed the URL, so the socket was still on the other project). The second, after a real navigation, passed.
- **RP4.3:**
  - First open of the Projects dialog: 8 graph reads.
  - Reopen: 0 graph reads (only the list and shared-with-me requests).
  - Reopen after changing one project: 1 graph read.
- **RP4.4:**
  - Guide sandboxes load. Resetting the code-block sandbox re-creates it with the lazy sizer and correctly sized blocks.
  - All 8 Projects-dialog thumbnails render through the lazy renderer.
- **RP4.1:**
  - Reloading `/projects/:id`: the graph request starts about 110 ms in and ends before the list request starts (about 280 ms). One graph request in total; the canvas renders.
  - A stale remembered project on `/` still falls back to home, with no error.
  - I restored your remembered project afterwards.
- **RP6.3:** I imported two placeholder copies onto an existing slide of "Bug repro scratch" through the local API. Both kept their `placeholder.of` links, and empty text was accepted. I deleted the two test elements afterwards.
- **Test leftovers:**
  - Element `a99a4b2c…` on "Bug repro scratch" was moved during the tests and put back at x = 80.
  - Its layout set saved itself along the way: the element is on a layout frame, so the moves were layout edits.

### Your :3000 API
- The server process of your `npm run start:dev` on :3000 had exited when I came to test (its watcher stayed up; see Wave 5). I did not stop it.
- I started my own on :3000 with the same `.env` and database, and CORS for :4242 and :4300.
- I restarted it once, to pick up the rebuilt shared package.
- I'll stop it when I'm done. Start yours again as usual.

## Wave 5 performance (2026-12-13)

Commits on `audit/perf-r2`:
- `f384314` RP5.1, `project_themes`;
- `30c9a8f` RP5.3 part, PATCH theme records.

### Choices made along the way
- **RP5.1, not dropping the column:**
  - Prod still runs `synchronize`. Removing `themesJson` from the entity would make synchronize drop the column on deploy, before anything could copy it: every project's custom themes would be gone.
  - So the column stays, with `select: false`, and a boot step moves values into `project_themes` and clears them (idempotent, one transaction).
  - Reads take the old column first when it's set. Only an older instance still running during a deploy can write it, so that value is the newer one.
  - Once prod is on migrations (`docs/database-migrations.md`), a later migration can drop the column.
- **RP5.1, what it buys:**
  - The `projects` row is rewritten by every revision bump (SQLite rewrites whole rows), and loaded in full by access checks and plain `findOne`s.
  - With libraries up to 10 MB, both now skip the library. Only the graph read and the themes routes touch it.
- **RP5.3:**
  - I did the theme-record half: a PATCH that merges by id, used by `saveRecords`. The merge is the same function on the server, in the client's optimistic update and in the sandbox backend.
  - The `slidePatch` merge for frames and sparse slide order are not done. They change how every frame write is shaped, so they need their own pass with the client's slide code.

### Tested
- Specs:
  - the boot move (once, idempotent);
  - an old-column write winning;
  - cascade on project delete;
  - the graph carrying themes from either place;
  - the merge (two editors saving different records keep both);
  - the client store sending only changed records.
- Browser: in a guide sandbox, adding, renaming and removing a record through the new PATCH path updated both the store and the stored project.
- I couldn't drive your API from the browser for this wave (see the next section).

### Your dev database (please read)
- **What happened:**
  - My own server on :3000 used your database. Its file watcher restarted it with the RP5.1 code, and the boot step moved 7 projects' theme libraries (77 KB) into the new `project_themes` table.
  - Your `nest start --watch` (started 11:12) was also still running. Only its server process had crashed earlier, which is why :3000 looked dead and I ran my own.
  - After I stopped mine, your watcher restarted on this branch's code (my edits trigger it) and ran the move again.
- **What I did:**
  - I copied them back into `projects.themesJson` (twice, the second time after your watcher restarted again).
  - Both copies are there now. This branch reads the old column first, and other branches read it as before, so your themes show everywhere.
  - Nothing was lost.
- **What to expect:**
  - If your server restarts on this branch, the move runs again. That is harmless on this branch, but other branches would show no custom themes until you copy them back with the SQL in the CHANGELOG (Wave 5, behavior changes).
  - Your server is running this branch's code right now. I didn't stop it.


## Wave 6: follow-ups (your order: 5, 7, 6, 4, 3, 8)

### Commits
- `168a9a8` RP6.4, MCP tool consolidation;
- `d812f5c` RP2.6 + RP2.2 rest, `insert-content` and one-request restores and duplicates;
- `50dd6e0` RP4.2, the IndexedDB graph cache;
- `e4c8e13` RP6.3, layout frames in one request;
- `8df755d` RP5.2, the desktop sync revisions poll and media-skipping pulls;
- `04815b8` RP5.3 rest, `slidePatch`.

### Choices made along the way
- **RP6.4:**
  - Retired tools are hidden from `tools/list` but stay callable, so nothing that calls them breaks. The SDK has no hook for this, so the `tools/list` handler is wrapped.
  - Repeated sub-schemas (slide items, transitions) get a zod `id`, so each tool's JSON schema carries them once.
  - I didn't merge the design tools (`create_theme` / `create_design_from_spec`, rename/delete): little to gain for a confusing surface.
- **RP2.6, a new route instead of a `creates` batch section:**
  - `insert-content` reuses the import parser, quotas and reference checks, so there is no new write logic to secure.
  - Client-chosen ids were already accepted by single creates.
  - It has its own route because `import-content`'s 20/min limit would throttle undo.
  - Restores wait on the same write-queue key as the delete they undo, so they can't overtake it and hit a 409.
- **RP4.2:**
  - The cache is a paint hint only. While it's on screen, `canEdit` is off and `runSave` refuses, so nothing is ever written from it.
  - Keys are a hash of the user id; the owner check wipes everything when a different user shows up; sign-out deletes the database before the reload.
  - The build stamp is the main bundle's file name, so every deploy starts clean.
- **RP6.3:** with `insert-content` keeping ids, positions, stacking and slide order as sent, the "order shift" worry from Wave 4 went away. Each element gets the zIndex its POST would have had.
- **RP5.2:**
  - I kept the export format and taught it to leave out media the caller lists, rather than building mirrors from the graph.
  - The desktop fills the left-out images only from its own copy of the same project, never from another project's files with the same hash.
  - An older server ignores `omit` and has no revisions route; both are detected.
- **RP5.3:** the client diffs where every element update is staged, so none of the ~15 call sites that pass a full `slide` changed. The server merges, then checks the whole result like a full slide.

### Tested
- Specs:
  - MCP 101 (tool consolidation, layout parity for all 8 built-in layout sets);
  - server: insert-content, insert parity (POST vs insert store identical rows), revisions fallback, omitted export, same-project bytes, `slidePatch` merge and checks;
  - client: restores and duplicates, the cache (owner wipe, build drop, LRU, caps, never throws), the load flow (stale paint, late cache, offline, refused), the untracked-load regression, `slidePatch` diff and merge.
- Browser, guide sandbox (my client on :4300): undo of a table delete brought back the same table, columns and both relationships; redo and undo again; duplicate plus undo; diagram delete plus undo (1 diagram, 4 participants, 6 messages, same ids); the stored copy matched after reload.
- Browser, your :4242 client and :3000 API (signed in):
  - **cache:** the copy was written (99 KB); with the graph request held back 2.5 s, the project painted from the cache in 61 ms, read-only, and became editable when the server answered.
  - **RP5.2:** `GET /projects/revisions` returned your 8 projects; a 10-image project's export went from 2.74 MB to 203 KB with `omit`, every image marked correctly.
  - **`slidePatch`:** I edited one slide's notes in "Presentation 1" and undid it; then sent a raw `slidePatch`, a bad one (400 with a clear message) and a restore. The slide ended exactly as it started.

### Please read
- **A request loop ran briefly against your local server.** My first cache build made the editor reload on every change. My tab sent a few thousand `GET /projects/:id` (your local rate limiter answered 429) before I closed it and fixed the cause. If you had :4242 open in your own browser during that window it looped too; Vite has since shipped the fix. Nothing was written.
- **Your dev database:** my server edits restarted your watcher again, and the RP5.1 boot step moved the 7 theme libraries again. I copied them back into `projects.themesJson` with the CHANGELOG SQL; all 7 match `project_themes` byte for byte.

## Canvas overview layer (2026-12-14)

### Decided without asking
- **Interaction stays on the DOM.** The sketch in audit 08 hit-tested store geometry at overview zoom. Instead, the overview only decides which items to put back in the DOM (under the pointer, selected, changed), and the real components handle every press. Nothing about selecting, dragging or editing changed.
- **Tiles come from the export renderers,** not new per-type canvas drawers, so text, code and grids need no second renderer. The cost is main-thread SVG rasterizing (15–40 ms a tile). It is throttled while the view moves.
- **Stacking without double drawing:**
  - DOM items pull in only what sits above them and touches them; lines and relationship lines are measured by their course.
  - Their old spots are patched from the settled scene.
  - My first version used box-overlap islands in both directions. It exploded on long relationship lines (one hover took in the whole scene), so I replaced it.
- **Relationship lines are keyed by path and markers.** The canvas view rebuilds every connector object on each selection change, which made every select look like a 126-item bulk change and turned the overview off.
- **Fallbacks go back to today's behaviour:** past 500 DOM items (select-all), or a bulk change of more than 60 unselected items (theme switch, project reload), the DOM draws everything until the tiles catch up.

### Tested
- Specs: tile levels and coverage, the spatial index (huge items, huge queries), stacking order, line footprints, the pointer hit list, the tile SVG.
- Guide sandbox, dev build on your :4242 (it was running when I came to test; my own server on :4242 failed to bind and I stopped it):
  - the tiles match the DOM side by side;
  - hover promotes one item;
  - click selects through the DOM;
  - dragging an unselected shape works in one motion and settles with no ghost;
  - select and deselect no longer flip the overview off.
- Production build (my :4311, stopped), numbers in audit 08.

### Please read
- **Your :4242 dev server missed one edit.** Its build kept an old `provideEditor` (`No provider for OverviewService`) until I touched `editor.providers.ts`. If you see that error, save that file again.
- **Not tested on your 1,353-item deck.** This browser session is signed out, and I can't sign in for you.
- **Temporary hooks:** I added the store and overview hooks for the two production bench builds (`RENDER-BENCH TEMP`) and removed them both times. Your :4242 watcher compiled them briefly in between.
