# 05 - Security audit, round 2

Date: 2026-12-12 · Code at `4be60d3` (main, clean tree).
Follows [01-security.md](01-security.md): round 1, 2026-11-09, all waves done (see [NOT-DONE.md](NOT-DONE.md)).

Scope: `server/`, `client/`, `shared/`, `mcp/` (stdio and Streamable HTTP), `desktop/` (Electron), the self-host image, and the production dependency tree.

Plan step ids in this file are `RS<phase>.<n>`. Finding ids keep the reviewer's prefix:

| Prefix | Area |
| --- | --- |
| `AZ` | Authorization and data isolation |
| `AU` | Authentication, credentials and desktop |
| `DS` | DoS, abuse, input and MCP |
| `CL` | Client-side and trust |

When two reviewers found the same issue, it is listed once with both ids. Performance round 2 is [06-performance-round2.md](06-performance-round2.md). The order of the two passes and file ownership are in [07-master-plan-round2.md](07-master-plan-round2.md).

---

## 1. Summary and risk rating

**Overall risk: HIGH.** One finding is critical and needs no account. The rest of the high-risk items sit in features added after round 1.

The core authorization model still holds:
- `@RequiresAccess` plus `ProjectAccessGuard` is on every route.
- Every mutating route requires EDIT.
- The realtime gateway accepts no mutations.
- Child references are scoped to the project.
- No IDOR on the main REST surface works without special preconditions.
- The round-1 stored XSS fix (H-1) holds: every SVG builder interpolation is escaped, and every slide and morph DOM insertion is sanitized.

The serious exposures are:

1. **Critical: a 5 MB SVG takes the whole server down for about 40 minutes** (DS-1). The new allow-list SVG sanitizer is O(depth²) on nested tags and O(n²) in its `url(` regex. It runs synchronously on the single Node process. Any anonymous guest can trigger it with one upload, one import or one MCP `add_image`.
2. **Account takeover through OAuth email linking** (AZ-1 / AU-1). Password signup never verifies the email. OAuth sign-in links a provider identity into any password account with the same email. So an attacker who pre-registers `victim@gmail.com` keeps password access after the victim later signs in with Google. The same missing verification lets anyone register an `ADMIN_EMAILS` address that has no account yet and become admin (AZ-2 / AU-6).
3. **The desktop app's local server treats "loopback" as authentication** (AU-2 / AZ-5 / CL-1 / DS-11). There is no `Host` check and the port is fixed. A DNS-rebinding web page, or any local process, can therefore:
   - mint a session;
   - read every project;
   - repoint a sync remote, which sends the stored hosted-account API token to the attacker's URL (AU-3 / CL-2).
4. **Resource exhaustion is still cheap** (DS-2 to DS-5):
   - 200 MB bodies are parsed before auth and before rate limits.
   - Per-owner quotas reset with every client-chosen guest id.
   - `mirror-content` skips quotas and leaks media files.
   - Import child rows (columns, relationships, messages, themes) are unbounded and written in one synchronous transaction.
   - Large graphs are rebuilt on every GET, and exports buffer all media in memory.
5. **New feature surfaces carry the remaining Medium items:**
   - `mirror-content` lets an EDIT share link rename the project and bypass quotas (AZ-3).
   - OAuth login CSRF (AZ-6 / AU-5 / CL-5).
   - A read-only API token can read the owner's EDIT share links (AU-4).
   - Live frames auto-load editor-chosen URLs for every viewer, with clipboard and sandbox-escape powers (DS-10 / CL-3).
   - The `/_db` sqlite-web GUI sits on the public origin behind one password (AZ-7 / AU-11).
   - engine.io/ws have pre-auth DoS advisories (AU-7).
   - The remote MCP has unbounded render and regex paths and buffers 30 MB before auth (DS-6, DS-7).

---

## 2. Method

Four reviewers worked in parallel, all read-only:
1. Authorization: a route inventory over all controllers plus the realtime gateway.
2. Authentication, credentials and desktop: including `npm audit --omit=dev` and a git-history secret grep.
3. DoS and MCP: timing tests on built `server/dist` and `shared/dist` code in the scratchpad (sanitizer, theme validation, resvg, SQL tokenizer, `ipaddr.js` ranges).
4. Client: a sink inventory of every `innerHTML`/DOMParser/`bypassSecurityTrust*`/style and URL binding, plus a check of the built `index.html` CSP.

I re-read the code for the headline findings:

| Finding | Where I checked |
| --- | --- |
| DS-1 | `svg-sanitizer.ts:177`, where `stack.some` runs per node |
| AZ-1 | `auth.service.ts:259-271`, linking by email; no verification anywhere in `identity/auth` |
| AZ-3 | `projects.controller.ts:115-123`, `@RequiresAccess('write')` |
| AU-2 | `auth.controller.ts:93-105`, loopback check only |
| AU-3 | `sync.service.ts:192-207`, `token = newToken ?? this.tokenOf(remote)` sent to the new URL |
| AU-4 | Read-scoped tokens pass `OptionalAuthGuard` for GET; `GET /projects/:id/share` is owner-only and returns live URLs |
| AU-12 | `realtime-limits.ts:105-117`, right-most XFF |
| CL-3 | `embed-frame.component.ts:51-53` |
| CL-6 | `slide-render.service.ts:87` |
| DS-3 (guest adoption) | `guest-id.ts:43-58` |
| DS-2 | `main.ts:23-98` |

Findings marked **PLAUSIBLE** were not reproduced live. Each one gets a failing test before its fix.

---

## 3. Findings index

Effort: **S** < 1 day, **M** 1-3 days, **L** > 3 days.

| ID (aliases) | Finding | Severity | Effort | Step |
| --- | --- | --- | --- | --- |
| **DS-1** | SVG sanitizer O(depth²) + O(n²) `url(` regex: one anonymous 5 MB SVG blocks the event loop for about 40 min | **Critical** | S | RS0.1 |
| **AZ-1** (AU-1) | OAuth links into an existing password account with an unverified email: pre-account takeover | High | M | RS1.1 |
| **AU-2** (AZ-5, CL-1, DS-11) | Desktop server: loopback = authenticated, no `Host` check, fixed port, so DNS rebinding or a local process gets a full session. PLAUSIBLE (browser test) | High (desktop) | S + M | RS0.5, RS1.9 |
| **AU-3** (CL-2) | Changing a sync remote's URL sends the stored hosted API token to the new URL | High (desktop, chains with AU-2) | S | RS0.3 |
| **DS-2** | 200/60/41/20/10 MB bodies parsed before auth, throttler and access check; no concurrency cap or short timeout | High | M | RS2.1 |
| **DS-3** | Disk fill: client-chosen guest ids reset per-owner quotas (about 10 GB/min per IP); mirror-content skips quotas and orphans files; no content-byte or child-row quotas; no automatic media GC | High | M/L | RS0.4, RS1.7, RS2.2 |
| **DS-4** | Import parser: unbounded columns, indexes, relationships, lifelines, messages, themes and `dataType.args`, in one synchronous transaction. PLAUSIBLE (timings) | High | M | RS2.3 |
| **DS-5** | Graphs > 16 MB rebuilt on every GET; `export-file` buffers all media as base64 (OOM) | High | M | RS2.4 |
| **AZ-2** (AU-6) | Admin role granted by email string alone (no verification); self-host "first account is admin" race | High (conditional) | S/M | RS1.2 |
| **AZ-3** | `mirror-content` is `write` but rewrites name/description/type/themes (owner-only elsewhere) and skips project/image quotas | Medium | S | RS0.4 |
| **AZ-4** | Child→project cache (300 s) is not evicted on mirror/FK-cascade deletes, and child services load rows by id only, so a cross-project write is possible. PLAUSIBLE | Medium | M | RS2.5 |
| **AZ-6** (AU-5, CL-5) | OAuth `oauth_code` not bound to the browser that started sign-in (login CSRF); global urlencoded parser allows form-POST login CSRF | Medium | S | RS1.3 |
| **AU-4** | Read-only or project-scoped API token reads the owner's share links (live EDIT URLs), escalating to write | Medium | S | RS1.4 |
| **AZ-7** (AU-11) | `/_db` sqlite-web proxy on the public API origin: one shared password, no rate limit, read-write by default, cookies forwarded | Medium (if enabled) | S | RS0.6 |
| **AU-7** | `engine.io` 6.6.11 / `ws` 8.21.3: pre-auth DoS advisories on `/socket.io` | Medium | S | RS0.2 |
| **AU-8** (DS-9) | Anyone can lock out any email's password login indefinitely (backoff keyed by email only, refuses correct passwords) | Medium | S | RS1.5 |
| **DS-6** | MCP: `render_preview` height unbounded (≈ 1-2 GB RSS), SQL tokenizer O(n²) (≈ 65 s at the cap), O(n²) layout checks on huge projects | Medium (High for the shared remote MCP) | S | RS4.1 |
| **DS-7** | Remote MCP buffers 30 MB before any token check; no concurrency or timeout; all tenants share the MCP host's API IP buckets | Medium | M | RS4.2 |
| **DS-8** | Realtime: rooms can be filled from 4 IPs; full-roster broadcast on join/leave/`present` (O(N²)); no handshake rate limit; no per-room fan-out budget | Medium | M | RS3.1 |
| **DS-10** (CL-3) | Live frames auto-load editor-chosen URLs (incl. LAN/localhost) for every viewer and presentation follower, with `clipboard-read`, `allow-popups-to-escape-sandbox`, modals and downloads | Medium | S/M | RS3.2 |
| **AZ-8** | Guest id is a JS-readable bearer secret (localStorage + `X-Guest-Id`); `claim-guest` accepts a header-only id (S4.3 still open) | Low/Medium | S/M | RS1.7 |
| **AU-9** | No CSRF defense beyond SameSite: global urlencoded parser, raw upload accepts any content type, no Origin/`Sec-Fetch-Site` check | Low | S | RS1.6 |
| **CL-4** (AU-15) | Embeds of the app's own or API origin keep `allow-scripts` + `allow-same-origin` (sandbox nullified); hosted static client has no `frame-ancestors` (clickjacking) | Low/Medium | S | RS3.3 |
| **AU-12** (DS-12) | Realtime IP keying trusts a forged right-most XFF (ignores `TRUST_PROXY_HOPS`); IPv6 keyed per address, not /64 | Low | S | RS3.1 |
| **CL-6** | Animation `part` is unvalidated text built into a CSS selector: one bad value crashes slide rendering for everyone. PLAUSIBLE | Low | S | RS3.4 |
| **CL-7** | Grid cell `styles` never validated; the `url(` filter is bypassable, so a beacon fires on cell edit | Low | S | RS3.4 |
| **CL-8** | Client SVG sanitizer is a blocklist (`<style>`, HTML-namespace `link`/`meta`/`base`, non-href URL attributes pass); defense in depth | Low | S | RS3.4 |
| **DS-15** | No pixel-dimension cap on images (decompression bombs freeze collaborators' tabs). PLAUSIBLE | Low | S | RS2.6 |
| **DS-14** | Theme item validation (≈ 22 µs/item) runs before the size cap; import themes uncapped | Low | S | RS2.3 |
| **DS-13** | Every 4xx/429 writes a raw analytics row (garbage-traffic growth) | Low | S | RS2.6 |
| **DS-18** | Parser/DTO limit mismatches (labels, `dataType.args`, index column ids, `stagger.joined`) | Low | S | RS2.3 |
| **AU-14** (AZ-10) | Share tokens and OAuth codes reach Sentry through `request.url` and client breadcrumbs; admin emails logged | Low | S | RS1.8 |
| **AZ-9** | `shared_project_visits` (with sealed tokens) survive account deletion | Low | S | RS1.8 |
| **AU-10** | Desktop updates rest on the GitHub release alone (unsigned builds, no fuses); DevTools in production | Low | M/L | RS4.4 |
| **AU-13** | Sync remotes may be plain `http://` (bearer token in cleartext) | Low | S | RS4.3 |
| **DS-17** | MCP SSRF filter holds with `ipaddr.js` 2.5; the hoisted 1.9.1 would weaken it; `::/96` not blocked | Info | S | RS4.1 |
| **DS-16** | In-memory maps that never shrink (gateway counters, `lastPrune`) | Info | S | perf RP1.15 |
| **AZ-11** | 403-vs-404 and 409-on-client-id existence oracles | Info | S | RS2.5 |
| **AZ-12** | Integrity gaps: index columns checked against the project, not the table; message lifelines against the project, not the diagram; presence names can impersonate "Owner" | Info | S | RS2.5 |
| **AU-16** | Hardening list (§4.6) | Info | S each | RS1.8, RS4.3 |
| **CL-9** | Logout doesn't reset client state; desktop opens 250 MB project files in the renderer | Info | S | RS3.5, RS4.3 |

---

## 4. Detailed findings

Line numbers are at `4be60d3`.

### 4.1 Critical

**DS-1 — Quadratic SVG sanitizer (Critical, anonymous, S).**

Evidence:
- `server/src/projects/canvas/images/storage/svg-sanitizer.ts:177` defines `dropping = () => stack.some(...)`, which is evaluated for every text node and tag (`:186`, `:235-236`).
- `cssIsSafe`/`urlRefsAreLocal` (`:80-85`) use `/url\s*\(\s*(?!['"]?\s*#)/`, which backtracks quadratically on long whitespace runs.
- Well-formedness is checked only at the end (`:251`).

Measured on built code:
- `<svg>` + 80,000 `<g>` (240 KB): 5.6 s, ×4 per doubling. At the 5 MB cap that is ≈ 2,500 s.
- `url(` + 40k spaces + `#a)`: 170 ms, which also reaches about 40 min at 5 MB.

Reach:
- `POST /api/projects` as a guest, then `POST /images/raw` with `image/svg+xml`.
- `POST /api/projects/import` with an embedded SVG.
- MCP `add_image` with inline SVG.

Fix:
- Keep a `droppingDepth` counter instead of `stack.some`.
- Refuse nesting deeper than 256 and documents with more than about 50k tags.
- Replace the regex with an `indexOf('url(')` scan.
- Lower the SVG byte cap to about 1 MB.
- Add a perf spec: 5 MB nested input in under 200 ms.

### 4.2 Identity and authentication

**AZ-1 / AU-1 — OAuth pre-account takeover (High, M).**

Evidence:
- `server/src/identity/auth/auth.service.ts:259-271` (`oauthSession`): when no provider match exists and the provider-verified email matches an account with `!user.provider`, the code links and signs in.
- `register` (`:86-108`) never verifies the email.
- There is no password-change endpoint, so the victim cannot remove the attacker's password.

Exploit:
1. The attacker registers `victim@gmail.com` with a password they know.
2. The victim later signs in with Google, which links to the attacker's row.
3. The attacker logs in with the password at any time.
4. "Sign out everywhere" doesn't help: the attacker just logs in again.

Fix:
- Never auto-link into an account without a verified email. Add `users.emailVerifiedAt` and email verification at signup.
- Until verification exists, either require the existing password to link, or clear `passwordHash` on link and notify the user.
- Add a password-change endpoint.

**AZ-2 / AU-6 — Admin by unverified email (High when `ADMIN_EMAILS` lists an unregistered address, S/M).**

Evidence:
- `admin-bootstrap.service.ts:74-75,85-92,104-117` grants the role by lowercased email string.
- Promotion happens on register (`auth.service.ts:102`), login (`:140`) and OAuth (`:281,288`).
- On `SELF_HOSTED=true` with no allowlist, the first registrant wins (`:71-75,111-114`).

Fix:
- Promote only verified emails: provider-verified, or after email confirmation.
- Log a boot warning for allowlisted emails with no account.
- On self-host, use a one-time setup token printed to the log instead of "first account wins".

**AZ-6 / AU-5 / CL-5 — OAuth login CSRF (Medium, S).**

Evidence:
- `oauth.service.ts:91,99-103,164-167` issues and redeems a 60 s code with nothing tying it to the initiating browser.
- `oauth.controller.ts:137-156` exchanges it.
- The client redeems any `?oauth_code=` on load (`client/src/app/core/auth/auth.service.ts:91-117`).
- The password path: the global `urlencoded({ extended: true })` (`main.ts:98`) lets a plain `<form>` POST pass `LoginDto`.

Fix:
- At `/auth/oauth/:provider`, set an httpOnly nonce cookie and store its hash with the code. `/exchange` requires the cookie.
- Drop the urlencoded parser.
- Optionally show "Signed in as …" after OAuth.

**AU-4 — Token scope escalation through share-link listing (Medium, S).**

Evidence:
- `sharing.controller.ts:48-52` (`GET /projects/:projectId/share`, owner) returns each link's live URL (`sharing.service.ts:89-94,140-154`).
- `optional-auth.guard.ts:23,51` allows any GET for read-scoped tokens.

Exploit: a leaked read-only (or project-scoped) token lists the links and gets an EDIT token, then writes with `X-Share-Token`.

Fix:
- A `@SessionOnly()` policy (refuse `viaToken`) on share-link list, create and revoke.
- Audit other owner GETs that return credentials: API-token list (already session-only) and sync.

**AU-8 / DS-9 — Targeted lockout (Medium, S).**

Evidence: `auth.service.ts:116-128` refuses even a correct password while the email is in backoff, and `login-backoff.ts:27-47` keys only by email. Six bad attempts, then one every 15 min, keep any account locked.

Fix:
- Key by (email, IP or /64), plus a looser per-email cap.
- Let a correct password through when other IPs caused the lock (or require a CAPTCHA).
- Stop the 10k-entry eviction from flushing locks.

**AU-9 — CSRF defense in depth (Low, S).**

Evidence: `main.ts:98` (urlencoded) and `main.ts:81-84` (raw upload `type: () => true`) allow preflight-free cross-site POSTs. Production relies only on `SameSite=None; Partitioned`.

Fix:
- Remove urlencoded.
- Restrict raw upload to media MIME types.
- A global guard that refuses unsafe methods whose `Origin` (or `Sec-Fetch-Site: cross-site`) is not in `CORS_ORIGIN`.

**AZ-8 — Guest id is still a bearer secret (Low/Medium, S/M; S4.3 open).**

Evidence:
- `share-session.service.ts:12-27` mints the id in JS and stores it in `localStorage`.
- The interceptor sends `X-Guest-Id` on every request.
- `guest-id.ts:43-58` adopts any header-only id into the cookie.
- `POST /projects/claim-guest` accepts a header-only id (`projects.controller.ts:82-93`).

Fix (RS1.7, which also closes DS-3's guest rotation):
- The server mints the guest cookie when absent.
- The client stops storing and sending the id.
- `claim-guest` refuses header-only ids now.
- Adopt a header id only if it already owns projects, during a migration window, then drop the header (see NOT-DONE).

### 4.3 Desktop and sync

**AU-2 / AZ-5 / CL-1 / DS-11 — Loopback trust and DNS rebinding (High for desktop users; PLAUSIBLE, needs a Firefox/Safari test).**

Evidence:
- `auth.controller.ts:93-105`: `POST /auth/desktop` is `@Public()` and checks only `isLoopback(req.socket.remoteAddress)`.
- `desktop/src/config.ts:7` fixes the port at 47823.
- No middleware validates `Host`.
- `realtime-limits.ts:68-76` accepts `Origin.host === Host`.
- Desktop cookies are not Secure.

Exploit: `evil.example:47823` rebinds DNS to 127.0.0.1. Its same-origin `fetch('/api/auth/desktop', {method:'POST'})` gets a session. From there it can read every project, mint API tokens, and chain into AU-3. Any other local process or OS user can do the same directly.

Fix:
- **RS0.5:** in `DESKTOP` mode, an Express middleware (before everything, including socket.io `allowRequest`) refuses any `Host` other than `127.0.0.1:<port>` or `localhost:<port>`.
- **RS1.9:** replace "loopback = authenticated" with a per-launch secret held by the Electron main process. Either set the session cookie with `session.cookies.set`, or pass a nonce through the preload. Then remove `/auth/desktop`, or require the nonce on it.
- Optionally use a random port.

**AU-3 / CL-2 — Stored token sent to a changed remote URL (High in chain, S).**

Evidence: `server/src/platform/sync/sync.service.ts:192-207`: `token = newToken ?? this.tokenOf(remote)`, then `new RemoteClient(url, token).me()`.

Fix:
- When the origin changes, require a token in the same request and drop the stored one.
- Optionally confirm in the main process with a native dialog.

**AU-13 — Cleartext remotes (Low, S).** `remote-client.ts:58-62`, `sync.controller.ts:148`, `sync-relay.ts:49`. Require https except for loopback, `.local` and `.test`.

**AU-10 — Update integrity (Low, M/L).**

Evidence:
- `desktop/electron-builder.yml:1-2` says the builds are unsigned.
- `updater.ts:36-37` uses `autoDownload` + `autoInstallOnAppQuit`.
- The View menu ships `toggleDevTools` (`desktop/src/main.ts:620`).

Fix:
- Code signing with `publisherName`.
- Electron fuses: asar integrity, `OnlyLoadAppFromAsar`, no `NodeOptions`/`InspectArguments`. `RunAsNode` stays, for MCP.
- Remove DevTools from packaged builds.
- Pass `SYNC_TOKEN_KEY`/`DESKTOP_CONTROL_TOKEN` over IPC instead of env.

### 4.4 Authorization

**AZ-3 — `mirror-content` (Medium, S).**

Evidence:
- `projects.controller.ts:115-123` uses `@RequiresAccess('write')`.
- `projects.service.ts:340-405` replaces content and runs `manager.update(Project, {id}, {name, description, type, home*, themesJson})`.
- It calls only `assertImportFits`: no `assertProjectRoom`/`assertImageRoom`.
- It deletes image rows but leaves the files (DS-3).

The only intended caller is desktop sync, which acts as the owner.

Fix:
- `@RequiresAccess('owner')`.
- Add the project and image quotas.
- Delete files whose hash has no remaining rows.
- Emit per-child cache eviction (see AZ-4).

**AZ-4 — Stale child cache + id-only queries (Medium, PLAUSIBLE, M).**

Evidence:
- `entity-project-resolver.ts:241-268` caches `kind:id → projectId` for 300 s, assuming rows never move.
- `access-cache.ts:394-406` evicts only on `*.deleted` events, and `mirror-content` (`project.replaced`) and FK cascades emit none.
- Client ids are reusable, and undo re-creates rows under their old ids.
- Services load by id alone:
  - `elements.service.ts:183,225,242-247`
  - `tables.service.ts:80,97,116`
  - `columns.service.ts:108,116`
  - `indexes.service.ts:107,115`
  - `relationships.service.ts:101`

Attack: the attacker mirrors away an id that is cached against their own project. The victim's undo re-creates it in theirs. Inside 300 s the attacker can then PATCH or DELETE it, and the broadcast goes to the attacker's room.

Fix:
- Every child-service query uses `{ id, projectId }` with the guard-resolved project (defense in depth).
- Evict all of a project's children on `project.replaced`.
- Optionally refuse client ids already seen in another project.

Write the failing test first.

**AZ-11 / AZ-12 (Info).**
- Make inaccessible rows answer 404, as project-scoped tokens already do.
- Check index `columnIds` against the table, and message lifelines against the diagram.
- Mark the owner in presence by the server-derived `isOwner`, not by the display name.

### 4.5 Resource limits and DoS

**DS-2 — Pre-auth large bodies (High, M).**

Evidence:
- `main.ts:23-38,85-97` prefix-mounts these parsers before any guard: 200 MB JSON on import, import-content and mirror-content; 60 MB on images; 41 MB raw (any type); 20 MB on batch and clone; 10 MB on themes.
- `:projectId` matches any string.
- Node's default `requestTimeout` is 300 s.

Attack: 10-20 parallel ≈ 199 MB bodies OOM the single replica with no account. Slow uploads hold the memory for up to 5 minutes each.

Fix: a `large-body-gate` middleware ahead of those parsers that:
- requires a session, API token or server-issued guest cookie;
- for `:projectId` routes, checks the project exists and is writable;
- charges the rate-limit bucket;
- holds a 2-4 slot semaphore (503 otherwise).

Also: a 60 s request timeout on those paths; lower import to about 50 MB, or stream-parse it.

**DS-3 — Disk fill (High, M/L).**

Evidence:
- Guest rotation: `guest-id.ts:43-58`. Per-IP buckets allow imageUpload 240/min × 40 MB (`rate-limit.ts:41-56`).
- mirror-content: AZ-3.
- Files stored before a transaction that then fails are orphaned (`projects.service.ts:238,274,349`).
- Element `runs` take up to 5000 × 50k characters.
- No quotas on columns, indexes, relationships, sequence rows or share links.
- Orphan pruning only runs on upload to that project.
- Abandoned guest projects are never purged.

Fix:
- Server-issued guest ids (RS1.7).
- At most about 20 new guest owners per IP per day.
- Mirror quotas (RS0.4).
- Delete unreferenced files after mirror and after a failed import.
- A per-project content-byte quota.
- Child-row caps.
- A periodic media GC.
- A dormant guest-project purge, using the existing A4 hygiene preview as a dry run.

**DS-4 — Import child rows (High, PLAUSIBLE timings, M).**

Evidence: in `shared/src/project-file/parser.ts`, these are uncapped:
- columns (`:449`)
- indexes and `columnIds` (`:432`)
- `dataType.args` (`:408`, which ignores `MAX_TYPE_ARGS`)
- relationships (`:680`)
- sequence rows (`:687-694`)
- themes (`:708`)

`insertAll` writes everything in one synchronous transaction.

Fix:
- Caps: about 1000 columns per table, 500 indexes, 100 columns per index (64-character ids), 20k relationships, 20k messages, 5k lifelines, 100 themes, and the DTO type-arg limits.
- Count them in `ImportFootprint` and the quotas.
- Yield between chunks, or move imports to a worker. Perf RP1.9 changes the same writers; see the master plan.

**DS-5 — Large reads (High, M).**

Evidence:
- `graph-cache.ts:107` never caches bodies over `maxBytes/4` (16 MB), so they are rebuilt on every non-304 GET.
- `exportProject` → `images.exportForProject` (`images.service.ts:201-206`) reads and base64-encodes every file in memory.

Fix:
- A per-project serialized-size cap (DS-3's content quota).
- Stream the export (base64 streamed from the media store).
- At most one export per project and 1-2 globally.
- Large graphs: a disk cache keyed by revision, owned by perf.

**DS-14 / DS-18 / DS-13 / DS-15 (Low).**
- Check `jsonSize` and counts before per-item theme validation (`theme-validation.ts:44-55`, `slide.dto.ts:394-415`, `parser.ts:146-148`).
- Align the parser limits with the DTOs (message label 10,000 vs 200; lifeline label 255 vs 120; `dataType.args`; `index.columnIds` length; `stagger.joined`).
- Aggregate 4xx/429 into per-minute analytics rows (`analytics-request.ts:117`).
- Reject images over 16k px per side or 100 MP using the shared `imageSize()`.

### 4.6 Realtime, client and content

**DS-8 / AU-12 — Realtime abuse (Medium, M).**

Evidence:
- `realtime.gateway.ts:194` allows 200 sockets per room; 50 per IP (`realtime-limits.ts:14-16`).
- Full roster on join (`:242`), leave (`:275`) and `present` (`:353`, 2/s).
- No handshake limit.
- Cursor and laser are limited per socket only.
- `clientIp` (`realtime-limits.ts:105-117`) takes the right-most XFF even when `TRUST_PROXY_HOPS=0` (self-host, desktop).

Fix:
- Handshake rate limit per IP in `allowRequest`.
- Share one `clientIp()` with REST trust-proxy semantics, IPv6 bucketed by /64.
- Cap VIEW/guest sockets per share token (about 50) and reserve slots for OWNER/EDIT.
- Roster diffs instead of full lists.
- A per-room output budget for cursor, laser and roster. Perf RP3.12's cursor coalescing implements the same per-room tick; see the master plan.

**DS-10 / CL-3 — Live frames (Medium, S/M).**

Evidence:
- `embed-frame.component.ts:50-58`: `allow="clipboard-read; clipboard-write; fullscreen; autoplay"`, `sandbox="… allow-popups-to-escape-sandbox allow-modals allow-downloads allow-same-origin"`.
- A `no-cors` probe `fetch` (`:321`).
- Shared viewers auto-load frames (`embed-frames.service.ts:27-38`).
- Present mode makes them interactive for followers (`slide-media-layer.component.html:21`).
- `isEmbedUrl` correctly rejects non-http(s), and the server never fetches embed URLs, so there is no SSRF.

Fix:
- Drop `clipboard-read`, `allow-popups-to-escape-sandbox`, `allow-modals` and `allow-downloads`, or make them an owner opt-in per element.
- Click-to-load for anyone but the owner, and never auto-load private or localhost URLs for viewers or followers.
- Show the frame host on the frame.
- No probe for frames the viewer didn't add.

**CL-4 / AU-15 — Same-origin embeds and framing (Low/Medium, S).**

Evidence:
- `isEmbedUrl` (`shared/src/embed/index.ts:10-20`) accepts the app and API origins while the sandbox keeps `allow-scripts` + `allow-same-origin`.
- The hosted client has only a meta CSP, which cannot express `frame-ancestors`. Only desktop and self-host send it (`desktop-client.ts:26`).
- On desktop, embed popups go to `shell.openExternal` without a user-gesture check (`desktop/src/main.ts:549-552`).

Fix:
- Refuse embed URLs on the app or API origin, in both the client and `assertEmbedUrl`.
- Send `frame-ancestors 'self'` from the client host. This is free if the API moves same-origin (master plan decision D1).
- Gesture-gate `openExternal`.

**CL-6 / CL-7 / CL-8 — Content robustness (Low, S each).**
- **CL-6:** `slide-render.service.ts:80-95` builds `[data-msg="${part}"]` with only `"` and `\` stripped. A newline throws `SyntaxError` and kills `render()` for the whole deck.
  - Validate `part` as `^(p\d+|diff|[A-Za-z0-9_-]{1,64})$` in `slide.dto.ts` and the parser.
  - Use `CSS.escape` in `hideParagraphs`/`step-animator`.
  - Wrap per-slide renders in try/catch.
- **CL-7:** `shared/src/grid/index.ts:99-104` copies cell `styles` unchecked. `cell-editors.service.ts:66` filters only a leading `url(`, and the value is bound to `[style.background]` (`editor.component.html:993`).
  - Run `isColorValue` in `parseGridData` and in the server when it writes grid elements.
  - Bind `[style.background-color]`.
- **CL-8:** `svg-sanitize.helper.ts:5-46` is a blocklist. Switch it to an allow-list that mirrors the builder's elements and attributes: SVG namespace only, no `<style>`, hrefs limited to `#` and `data:image/`.

**CL-9 — Client state across identities (Info).**
- After sign-out, in-memory caches, `dd.lastProject` and the live-frame opt-out survive (`auth.service.ts:129-135`, `app.component.ts:299-307`).
- Desktop parses project files of up to 250 MB in the renderer (`desktop/src/main.ts:76,197-207`).

Fix:
- Wipe user-scoped caches through the perf pass's `SessionScope` (RP1.22), or `location.reload()` after sign-out.
- Cap desktop files lower, or stream-parse them.

### 4.7 MCP

**DS-6 — Unbounded tool work (Medium/High remote, S).**
- `agent-tools.ts:758,804`: `render_preview` region height is unbounded (10×400 → 2400×96000, 1.2 GB RSS). Clamp the output to 16 MP.
- `sql-import.ts:21`: `\[([^\]]*)\]` is O(n²) on `[[[[` (1.66 s at 80k characters; about 65 s at the 500k cap). Use an `indexOf` tokenizer.
- `layout.ts:197`: cap or grid the O(n²) checks.
- A per-token concurrency limit of 1-2.

**DS-7 — Remote MCP front door (Medium, M).**
- `mcp/src/http.ts:10,21-30,65-75` buffers up to 30 MB and `JSON.parse`s it behind "any non-empty bearer". Verify the token first (with a cache) and cap the pre-auth body at 64 KB.
- Add a concurrency semaphore, a request timeout and per-token buckets.
- All tenants share the MCP host IP on the API side (`rate-limit.ts`). Exempt the MCP's IP from IP buckets and rely on token buckets, or forward a client-IP header the API trusts only from that address.

**DS-17 (Info).** Pin `ipaddr.js` ≥ 2 for `mcp` and add a spec that asserts the version. Block `::/96`. Stdio mode has no SSRF filter by design; `filePath` is confined only with `DEVDESIGNER_IMAGE_ROOT`.

### 4.8 Secrets, logging and hygiene

- **AU-14 / AZ-10:**
  - `instrument.ts:50-61` and the client `sentry.ts:26-35` don't scrub `request.url`/`query_string`/breadcrumbs. `/shared/<token>` and `?code=&state=` leak to Sentry.
  - `logger.config.ts:8-9` scrubs only `/shared/`.
  - `admin-bootstrap.service.ts:66,91` logs emails.
  - Fix: one shared redaction (`/shared/[^/?#]+`, `code|state|token|oauth_code` query parameters) used by pino, server Sentry and client Sentry (`beforeSend` + `beforeBreadcrumb`).
- **AZ-9:** an `@OnEvent(ACCOUNT_DELETED_EVENT)` handler in `SharedWithMeService` that deletes the user's visits.
- **AZ-7 / AU-11 — `/_db`:**
  - `main.ts:53-55` mounts the proxy before helmet, guards and the throttler.
  - It runs read-write unless `DB_ADMIN_READ_ONLY=true` (`scripts/start.sh`), and `db-admin-proxy.ts` forwards cookies.
  - Fix: read-only by default; behind `AdminGuard` (session + admin role) or an IP allowlist; rate-limited; at least 32-character `DB_ADMIN_PASSWORD` in `validateEnv`; strip `Cookie`. Better: expose it only via `railway run` / private networking.
- **AU-7:**

  | Package | Upgrade | Reachable |
  | --- | --- | --- |
  | `engine.io` | to ≥ 6.6.13 | Pre-auth on `/socket.io` |
  | `ws` | to ≥ 8.23 | Pre-auth; also the sync relay client |

  `cross-spawn` (critical) is reachable only in the CLI and stdio client, so it is not exploitable here. typeorm 1.x is a separate major.
- **AU-16 hardening:**
  - `logout-all` should offer to revoke API tokens and pending OAuth codes, and token minting should require a recent sign-in.
  - Persist the `DELETED` session marker, or check that the user exists on first use after a restart.
  - Registration returns 409 for existing emails (enumeration); consider a uniform response once email verification exists.
  - Default `COOKIE_SECURE` to true when `PUBLIC_APP_URL` is https.
  - Drop `email` from the JWT payload.
  - **Rotate the prod `dbd_` token in the local `.mcp.json`.** It is gitignored and was never committed, but the legacy prefix is accepted again, so the token is live (S0.2 is still open).
  - On Linux without a keyring, the desktop token key is stored as plaintext.

---

## 5. Plan (security pass)

### RS0 — Emergency fixes (1-2 days, all S)

These ship before anything else, in the current layout, as small diffs.

- **RS0.1** DS-1 sanitizer: depth counter, nesting and tag caps, `indexOf` `url(` scan, SVG cap about 1 MB, perf spec.
- **RS0.2** AU-7: `npm update socket.io engine.io ws`, then `npm run verify`.
- **RS0.3** AU-3: a sync remote origin change requires a new token, and the stored one is discarded. **[shared: `sync.service.ts` — security first]**
- **RS0.4** AZ-3 + DS-3 (mirror):
  - mirror-content becomes `owner`;
  - `assertProjectRoom` / `assertImageRoom`;
  - delete unreferenced files after the replace;
  - `project.replaced` evicts children from the access cache.
  - **[shared: `projects.service.ts` mirror path — security first]**
- **RS0.5** AU-2 part 1: a `Host` allowlist middleware in `DESKTOP` mode, and socket `allowRequest` requires the app `Origin`. **[shared: `main.ts`]**
- **RS0.6** AZ-7:
  - `/_db` read-only by default;
  - a minimum password length in `validateEnv`;
  - strip `Cookie`;
  - a rate limit (or disable it in prod until RS1 puts it behind `AdminGuard`).
- **RS0.7 (owner, no code)** Rotate the `.mcp.json` prod token. Confirm whether `DB_ADMIN_PASSWORD` is set in Railway.

### RS1 — Identity and sessions (about 1 week)

- **RS1.1** AZ-1: `emailVerifiedAt` + a verification email flow (or, as an interim, link only with a password confirmation); a password-change endpoint; migration + specs. Mirror it in the client auth dialogs.
- **RS1.2** AZ-2: promote only verified emails; boot warning; self-host setup token.
- **RS1.3** AZ-6: OAuth code bound to a nonce cookie; drop the urlencoded parser. **[shared: `main.ts`]**
- **RS1.4** AU-4: `@SessionOnly()` on share-link routes, with a policy spec covering every route that returns credentials.
- **RS1.5** AU-8: backoff keyed by (email, IP /64) plus a per-email cap; a correct password passes a lock that other IPs caused.
- **RS1.6** AU-9:
  - an Origin / `Sec-Fetch-Site` guard for unsafe methods;
  - raw upload limited to media MIME types;
  - put `/_db` behind `AdminGuard`.
  - **[shared: `main.ts`]**
- **RS1.7** AZ-8 + DS-3 (guest rotation):
  - the server mints the guest cookie;
  - `claim-guest` refuses header-only ids;
  - adopt a header id only if it owns projects;
  - per-IP cap on new guest owners;
  - the client stops storing and sending `X-Guest-Id` (this also removes a CORS-preflight trigger for perf PN-1b).
  - **[shared: interceptor + `guest-id.ts` — security owns]**
- **RS1.8** AU-14/AZ-10, AZ-9, AU-16:
  - shared redaction for pino and both Sentry hooks;
  - delete visits on account delete;
  - `logout-all` can revoke tokens;
  - persisted deleted-session check;
  - `COOKIE_SECURE` default;
  - no email in the JWT.
- **RS1.9** AU-2 part 2: a per-launch desktop session secret through Electron (`session.cookies.set` or a preload nonce), then remove the loopback-only `/auth/desktop`.

### RS2 — Resource limits (about 1.5 weeks)

- **RS2.1** DS-2: `large-body-gate` (auth + existence + rate charge + semaphore), short timeout on the large routes, import cap about 50 MB. **[shared: `main.ts`]**
- **RS2.2** DS-3:
  - per-project content-byte quota;
  - child-row caps on columns, indexes, relationships and sequence rows, also applied to batch `creates` when perf RP2.6 adds them;
  - share-link count cap;
  - periodic media GC;
  - dormant guest-project purge.
- **RS2.3** DS-4 + DS-14 + DS-18: parser caps and footprint counts, size-before-items validation, parser/DTO alignment. Writers yield between chunks. **[shared: `shared/src/project-file/parser.ts` and writers — security caps first, perf RP1.9 insert flags after]**
- **RS2.4** DS-5:
  - streamed export;
  - export concurrency limits;
  - the graph-size cap relies on RS2.2's content quota.
  - The large-graph disk cache is perf's (RP5), if still needed after the cap.
- **RS2.5** AZ-4 + AZ-11 + AZ-12:
  - `{ id, projectId }` in every child service;
  - eviction on mirror and FK cascades (failing test first);
  - 404 for inaccessible rows;
  - same-table and same-diagram integrity checks.
  - **[shared: element/table/column/index/relationship/sequence services — security first, then perf RP1.10]**
- **RS2.6** DS-13 (aggregate 4xx analytics) and DS-15 (pixel-dimension cap).

### RS3 — Realtime and client content (about 1 week)

- **RS3.1** DS-8 + AU-12:
  - handshake rate limit;
  - shared `clientIp()` with trust-proxy semantics and /64;
  - per-share-token socket cap with reserved OWNER/EDIT slots;
  - roster diffs;
  - per-room output budget.
  - **[shared: `realtime.gateway.ts`, `realtime-limits.ts` — security owns in this wave; perf's deflate (RP1.11), revision-in-session (RP2.4) and cursor coalescing (RP3.12) follow]**
- **RS3.2** DS-10/CL-3: live-frame permissions trimmed, click-to-load for non-owners, no private-URL auto-load, host label, no probe.
- **RS3.3** CL-4/AU-15: refuse same-origin embeds on the client and server; client host `frame-ancestors`; gesture-gated `openExternal`.
- **RS3.4** CL-6, CL-7, CL-8:
  - `part` validation + `CSS.escape` + per-slide try/catch;
  - grid style validation + `background-color`;
  - allow-list client SVG sanitizer.
  - Mirror every new server validator in `core/sandbox/sandbox-backend.service.ts`, and keep the guide and home seeds parsing (round-1 rule).
- **RS3.5** CL-9: wipe user-scoped client caches on sign-out or user change, using perf RP1.22's `SessionScope`. This is also the privacy contract perf's IndexedDB cache (RP4.2) must follow. If perf RP4.5 goes ahead, security designs the signed media URL here: HMAC over (fileId, principal, expiry ≤ 10 min), verified against access on use.

### RS4 — MCP and desktop hardening (about 1 week)

- **RS4.1** DS-6 + DS-17: render clamp, linear SQL tokenizer, layout-check caps, per-token concurrency, `ipaddr.js` pin + spec, block `::/96`.
- **RS4.2** DS-7:
  - verify the token before reading the body;
  - 64 KB pre-auth cap;
  - semaphore, timeout and per-token buckets;
  - MCP-IP exemption or a trusted forwarded-IP header on the API.
  - **[shared: `mcp/src/http.ts` — security first, then perf RP1.24 gzip and RP6.1 session cache]**
- **RS4.3** AU-13 (https-only remotes), the CL-9 desktop file cap, the AU-16 desktop items (DevTools, env secrets via IPC, Linux keyring warning).
- **RS4.4** AU-10: code signing + fuses + `publisherName`. Needs certificates; schedule it when the owner has them.

### Exit criteria

- PoC specs for DS-1 (nested SVG < 200 ms), AZ-1 (link refused without verification), AU-3, AU-4, AZ-3, AZ-4 and CL-6 pass.
- A policy spec covers `@SessionOnly` and the desktop `Host` check.
- `npm audit --omit=dev` shows no reachable high-severity advisory.
- `npm run verify` is green.

---

## 6. Previous-audit status

**Still holding:**
- H-1 stored XSS (escaping plus DOM sanitizing, PoC specs).
- S1.2 `@IsColor` everywhere except grid JSON (CL-7).
- S2.4 declarative policy on every handler (`access-policy.spec.ts`).
- M-1 no ownerless projects.
- M-2 revocation, cache invalidation and the 5-minute socket re-check.
- M-3 presence validation, 64 KB cap, per-socket buckets, origin check.
- M-4 clone validated.
- M-5 array caps.
- M-6/M-7 SSRF filter and `filePath` checks (DS-17).
- M-8 no email in the roster.
- L-1 server-minted client ids.
- L-3 `tokenVersion` sessions.
- L-5 media served with `CSP: sandbox` + `nosniff`.
- L-6 helmet on the API.
- L-9 hashed + sealed share tokens.
- C-1 JWT secret enforced in prod, HS256 pinned.
- Generic 500s with a request id.
- API tokens: expiry, read scope, project scope, cannot mint tokens.
- Electron: `contextIsolation`, sandbox, sender-checked IPC, http(s)-only `openExternal`.
- Production client CSP (`strict-dynamic` + hashes).

**Partial:**
- H-2: global 2 MB, but the large routes are pre-auth (DS-2).
- H-3: throttler and quotas exist, with the gaps in DS-3, DS-8 and AU-8.
- L-2/S4.3: guest id still in localStorage and the header (AZ-8).
- L-4: generic wording, but 409 still enumerates.
- L-6: the hosted client has no `frame-ancestors` (CL-4).

**New since 2026-11-19:**
- OAuth: AZ-1, AZ-2 promotion paths, AZ-6.
- `mirror-content`: AZ-3, AZ-4 vector, DS-3.
- Desktop server and sync: AU-2, AU-3, AU-13.
- The new allow-list SVG sanitizer: DS-1.
- Live frames: DS-10, CL-4.
- Animation `part`: CL-6.
- Grid styles: CL-7.
- MCP `render_preview`/SQL tools: DS-6.
- Shared-with-me retention: AZ-9.
- Reviewed with nothing to report: user preferences (four booleans), slide DTOs (capped), frame `scrollable`, corner radii, shared-with-me authorization.
