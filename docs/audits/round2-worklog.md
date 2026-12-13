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
