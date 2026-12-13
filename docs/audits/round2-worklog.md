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
