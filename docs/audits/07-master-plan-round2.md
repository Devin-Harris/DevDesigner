# Master plan, round 2: sequencing security and performance

This file sets the **order and ownership** of the two round-2 passes, so each can run separately without undoing the other's work. Findings, evidence and step details are in the audits:

| # | Audit | Overall | Plan |
| - | ----- | ------- | ---- |
| 05 | [Security, round 2](05-security-round2.md) | **High**: one anonymous critical DoS (DS-1); OAuth/desktop takeover chains; resource exhaustion | RS0-RS4 |
| 06 | [Performance, round 2](06-performance-round2.md) | Slide views and themed copies re-opened whole-canvas cascades; chatty desktop sync and MCP; startup waterfall | RP0-RP6 |

Step ids: `RS1.3` is security step 1.3, `RP2.4` is performance step 2.4.

## Answer: which pass goes first

**Security goes first, but not all of it.**
- **RS0 (1-2 days)** goes before any other code change: DS-1 lets anyone take the server down today.
- **RS1 and RS2** own the server's front door (`main.ts`, guest identity, the import parser, child services, mirror).
- Perf work that doesn't touch those files runs **in parallel** from day one. That covers all client rendering and most MCP token work.
- Perf work on contested server files waits for the security step that owns the file.

Why this order:
1. **Severity.** DS-1 (critical, anonymous) and the takeover chains (AZ-1, AU-2→AU-3) are live exposures. Nothing in the perf audit is a correctness or data-loss emergency, except PN-4 and PR-5, which are perf-owned one-liners scheduled in Wave 1.
2. **Shape changes come from security.** Several security fixes change *what* a request is allowed to do:
   - guest ids become server-issued;
   - large bodies are gated;
   - child services query `{id, projectId}`;
   - import caps;
   - mirror becomes owner-only with quotas;
   - per-room realtime budgets.

   Perf steps in the same code (dropping `X-Guest-Id` for preflights, import insert flags, removing project reads in creates, batch `creates`, cursor coalescing, the mirror rewrite) must be built on the new shape, not optimized ahead of it.
3. **The biggest perceived-speed wins don't conflict at all.** Client rendering (RP1.17-1.19, RP3.x) and MCP output and tokens (most of RP1.24, RP6.2-6.4) share no files with security, so users feel improvements during the security pass.

## Guiding rules

1. **Small, urgent security fixes ship first, in the current layout.** Perf refactors carry them forward.
2. **One owner per contested file per wave** (table below). The second pass rebases onto the first and keeps its specs green.
3. **Build shared pieces once:**
   - `SessionScope` (perf builds, security wipes).
   - `clientIp()` (security).
   - The per-room realtime tick (security budget, perf coalescing on top).
   - The batch `creates` section (perf builds, security's quotas and ref checks apply).
   - Signed media URLs (security designs, perf uses).
4. **Every new server validator gets its client sandbox mirror** in `core/sandbox/sandbox-backend.service.ts`, and the guide and home seeds must still parse. This is the round-1 rule and still applies.
5. **Migrations rule.** Desktop builds run migrations. Every schema change (perf index migration RP1.1, RS1.1 `emailVerifiedAt`, RP5.1 theme split, RS2.2 counters) ships as a migration, never `synchronize`.
6. **Keep export/import in sync.** RS2.3 parser caps, RP5.1 `themesJson` split and RP6.3 deck imports all touch the project-file format. Keep the parser and writer in sync and round-trip the home and guide seeds.
7. **Measure before claiming.** RP0 runs before any perf change. Security PoC specs land with, or before, their fixes.

## Merged and deduplicated items

| Item | Appears in | Owner | Decision |
| ---- | ---------- | ----- | -------- |
| Drop `X-Guest-Id` / server-issued guest id | AZ-8, DS-3, PN-1(b) | **Security** RS1.7 | Perf's preflight win for GETs comes free once the header is gone. Perf RP1.5 only adds CORS `maxAge` and `X-Client-Id` on writes only. |
| `mirror-content` | AZ-3, DS-3, AZ-4, PS-1 | **Security** RS0.4 first (owner, quotas, file cleanup, eviction) | Perf RP5.2 later rewrites desktop mirroring (ETag'd graph + missing media) on the secured route. |
| Sync remote update | AU-3, PS-1, PS-16, PN-13 | **Security** RS0.3 (`updateRemote` only) | Perf RP1.12 (forward `If-None-Match`, `goLive` skip, client polling) touches other functions in the same file and goes after RS0.3. |
| `main.ts` | RS0.5, RS1.3, RS1.6, RS2.1; RP1.5, RP1.13 | **Security**, Waves 0-2 | Perf's two one-liners (CORS `maxAge`, compression before static) go in after RS2.1 merges, or are handed to security to include. |
| Import parser + writers | DS-4, DS-14, DS-18, PS-6, PM-1 | **Security** RS2.3 (caps) first | Perf RP1.9 (`updateEntity(false)`, chunking) and RP6.3 (one-import decks) after. A full 10-slide deck with layouts must stay well under the new caps; add that as a spec. |
| Child services (elements, tables, columns, indexes, relationships, sequence) | AZ-4, PS-13, PS-7 | **Security** RS2.5 (`{id, projectId}`) first | Perf RP1.10 (drop full project reads, id-only delete loads) on top. Both edit the same `find` calls. |
| Batch service | PS-7, PM-6, PN-8, DS-3 | **Perf** RP2.6/RP2.9 | Batch `creates` must call the same DTO validation, `assertRefsInProject` and RS2.2 child-row and content-byte quotas. **Security reviews the PR.** Schedule after RS2.2. |
| Realtime gateway + limits | DS-8, AU-12, PS-9, PN-5, PN-17 | **Security** RS3.1 first | RS3.1 builds the per-room tick and budget. Perf then adds deflate options (RP1.11), revision in `session` (RP2.4) and cursor coalescing on the tick (RP3.12). |
| Graph cache | PS-4, DS-5 | **Perf** RP1.2 (eviction fix) | Security RS2.4 only streams exports and relies on RS2.2's size quota. A large-graph disk cache, if still needed, is perf (RP5). |
| SVG sanitizer + media store | DS-1, PS-11, DS-15 | **Security** RS0.1 first | Perf RP1.14 (pass the sha, drop read-backs) after. |
| API-token verify cache | PS-14, AU-16 | **Perf** RP1.15 | Every revoke path (single, logout-all from RS1.8, account delete, expiry) must invalidate the cache. Security reviews. Land after RS1.8. |
| `SessionScope` + IndexedDB privacy | PN-14, CL-9, RP4.2 | **Perf** RP1.22 builds the signal | Security RS3.5 adds the wipe-on-identity-change contract. Perf RP4.2 (IndexedDB) is blocked on RS3.5. |
| Signed media URLs | PN-12, RP4.5 | **Security** RS3.5 designs | Perf RP4.5 implements streaming and Range on top. Optional; skip both if video streaming isn't needed. |
| MCP HTTP front door | DS-7, DS-6, PM-2, PM-15 | **Security** RS4.1/RS4.2 first | Perf RP6.1 (session cache keyed by the **verified** token hash) and RP1.24's gzip go after. |
| `/_db` sidecar | AZ-7, PS-15 | **Security** RS0.6 / RS1.6 | Read-only by default also removes PS-15's write-lock freeze. |
| Embed frames | DS-10, CL-3, CL-4 | **Security** RS3.2/RS3.3 | No perf steps there. |

## Owner decisions needed before the relevant wave

- **D1, before Wave 4: same-origin API on the hosted web build.** The client host proxies `/api` to the API service.
  - *Security:* no third-party cookies (`SameSite=None; Partitioned` goes away), real `frame-ancestors`/HSTS headers on the client (CL-4), simpler CSRF story (AU-9).
  - *Performance:* no CORS preflights at all (PN-1c).
  - *Cost:* Railway config and a proxy.
  - **Recommended.** If yes, it becomes perf step RP4.6, with security reviewing the cookie and CORS changes.
- **D2, before RS1.1: email verification.** Needs an email-sending provider. The interim alternative is "link only after password confirmation", which needs no provider.
- **D3, before RS4.4: code-signing certificates** for Windows and macOS.
- **D4, before RP6.4: MCP tool consolidation without aliases.** The plan prefers no aliases plus a CHANGELOG note; prompts and evals that name removed tools would break.

## Waves

Two branches, one per pass, as the user requested separate passes: `audit/security-r2` and `audit/perf-r2`. The contested-file table says which branch may touch a file in each wave. Rebase the perf branch onto security at each wave boundary. Record each wave in [CHANGELOG.md](CHANGELOG.md) under a "Round 2" heading.

### Wave 0: today (1-2 days)

| Track | Steps |
| ----- | ----- |
| Security | **RS0.1-RS0.6** (sanitizer, dependency bump, sync token, mirror, desktop Host check, `/_db`), then RS0.7 (owner: rotate the `.mcp.json` token, check `DB_ADMIN_PASSWORD`) |
| Perf | **RP0** measurement only (harness, counters, event-loop gauge*). *The gauge touches `health.controller.ts` only. |

**Exit:**
- The DS-1 PoC spec passes.
- `npm audit --omit=dev` is clean for reachable advisories.
- The RP0 baseline is recorded in 06-performance-round2.md.

### Wave 1: identity + uncontested perf quick wins (about 1 week)

| Track | Steps |
| ----- | ----- |
| Security | RS1.1-RS1.9 (owns `main.ts`, `identity/**`, `guest-id.ts`, the share-token interceptor, `sharing.controller.ts`, `desktop/src/**`) |
| Perf, client | RP1.17 (render one-liners), RP1.18 (thumbnail hoist + picture mode), **RP1.19 (history reset)**, **RP1.20 (staged project id)**, RP1.21, RP1.22 (`SessionScope`), RP1.23 |
| Perf, server (uncontested) | RP1.1 (index migration), RP1.2 (graph cache), RP1.3 (shared visits), RP1.4 (project list), RP1.16 (pragmas) |
| Perf, MCP | RP1.24, **except** anything in `mcp/src/http.ts` |

**Exit:**
- AZ-1/AZ-6/AU-4 specs pass.
- The desktop session no longer trusts loopback alone.
- RP0 scenarios re-run, with numbers recorded for RP1.17-1.19.

### Wave 2: limits + client write path and rendering (about 1.5-2 weeks)

| Track | Steps |
| ----- | ----- |
| Security | RS2.1-RS2.6 (owns the import parser and writers, the child services, `quota.service.ts`, `images.service.ts`, `main.ts`) |
| Perf, client | RP2.1 (`deleteItems`), RP2.2 (client half: group/zIndex staging, `duplicateTable` → clone, restores → clone, sequence starter), RP2.3 (durability), RP3.1-RP3.9 (rendering structure, one at a time, harness after each) |
| Perf, server | After RS2.5 merges: RP1.10. After RS2.3 merges: RP1.9. After RS2.1 merges: RP1.5, RP1.13. After RS0.1 merged: RP1.14. After RS0.3 merged: RP1.12. After RS1.8 merged: RP1.15 (security reviews). |

**Exit:**
- DS-2/DS-3/DS-4 specs pass: pre-auth 413/401 on large routes, quotas on mirror and guests, parser caps.
- The AZ-4 failing test now passes.
- Delete-30-items = 1 request.
- Drag frame on the big deck shows 0 `zoomedItems` recomputes.

### Wave 3: realtime + client content + server write path (about 1.5 weeks)

| Track | Steps |
| ----- | ----- |
| Security | RS3.1 (owns `realtime.gateway.ts` / `realtime-limits.ts`), RS3.2-RS3.5 |
| Perf | After RS3.1: RP1.11 (deflate), RP2.4 (revision resync), RP3.12 (cursor coalescing on the room tick). After RS2.2: RP2.6 (batch `creates`, security review) and the server half of RP2.2. RP2.8, RP2.9. RP3.10 (present), RP3.11 (morph). |

**Exit:**
- Handshake/roster/room-budget specs pass.
- CL-6 malformed `part` renders.
- Batch `creates` respects child-row quotas.
- Reconnect test passes.

### Wave 4: MCP/desktop hardening + load and caching (about 2 weeks)

| Track | Steps |
| ----- | ----- |
| Security | RS4.1-RS4.3 (owns `mcp/src/http.ts`, `sql-import.ts`, render clamps, desktop items); RS4.4 when certificates exist (D3) |
| Perf | After RS4.2: RP6.1 (MCP session cache) and the `http.ts` part of RP1.24. RP6.2 (journal), RP6.3 (one-import decks; after RS2.3 caps), RP6.4 (consolidation; D4). RP4.1 (startup), RP4.3 (projects dialog), RP4.4 (bundle). After RS3.5: RP4.2 (IndexedDB), RP4.5 (media). RP4.6 if D1 = yes. |

### Wave 5: server structure (about 1.5 weeks, perf only)

- RP5.1 (`themesJson` split; migration; export/import parity).
- RP5.2 (desktop sync incremental mirror, on the secured mirror route).
- RP5.3 (per-record themes, `slidePatch`, sparse order).
- RP6.5 (optional local MCP graph model).

## Contested-file ownership

| File / area | Wave 0 | Wave 1 | Wave 2 | Wave 3 | Wave 4-5 |
| ----------- | ------ | ------ | ------ | ------ | -------- |
| `server/src/main.ts` | Sec RS0.5 | Sec RS1.3/1.6 | Sec RS2.1, then Perf RP1.5/1.13 | — | Perf RP4.6 (if D1) |
| `identity/auth/**`, `guest-id.ts`, share-token interceptor | — | **Sec** | — | — | — |
| `identity/auth/api-token.service.ts` | — | Sec RS1.8 | Perf RP1.15 (Sec review) | — | — |
| `platform/sync/sync.service.ts` | Sec RS0.3 | — | Perf RP1.12 | — | Perf RP5.2 |
| `projects/projects/projects.service.ts` (mirror/import/export) | Sec RS0.4 | — | Sec RS2.3/2.4 | — | Perf RP5.1/5.2 |
| `shared/src/project-file/*`, writers | — | — | Sec RS2.3, then Perf RP1.9 | — | Perf RP5.1, RP6.3 |
| Child services (elements/tables/columns/indexes/relationships/sequence) | — | — | Sec RS2.5, then Perf RP1.10 | Perf RP2.2 server half | — |
| `projects/batch/*` | — | — | — | Perf RP2.6/2.9 (Sec review) | — |
| `platform/quotas/*` | — | Sec RS1.7 (guest cap) | Sec RS2.2 | — | — |
| `images.service.ts`, `svg-sanitizer.ts`, `fs-media-store.ts` | Sec RS0.1 | — | Sec RS2.6, Perf RP1.14 (different functions) | — | Perf RP4.5 |
| `platform/graph-cache/*` | — | Perf RP1.2 | — | — | Perf RP5 (if needed) |
| `collaboration/access/*` | Sec RS0.4 (eviction) | — | Sec RS2.5 | — | — |
| `platform/realtime/*` | Sec RS0.5 (origin) | — | — | Sec RS3.1, then Perf RP1.11/2.4/3.12 | — |
| `client/.../embed-frame/*`, `embed-frames.service.ts` | — | — | — | **Sec** RS3.2/3.3 | — |
| `client/.../slides/services/slide-render.service.ts` | — | Perf RP1.18 | Perf RP3.4 | Sec RS3.4 (`hideParagraphs` only), Perf RP3.10 | — |
| `client/.../state/project/**` | — | Perf RP1.19/1.20 | Perf RP2.1-2.3 | Perf RP2.4 | — |
| `client/.../services/canvas-view*.ts`, render helpers, snap, draw tool | — | Perf RP1.17 | Perf RP3.x | — | — |
| `client/src/app/core/session` (`SessionScope`) | — | Perf RP1.22 | — | Sec RS3.5 (wipe calls) | Perf RP4.2 |
| `client/src/app/app.config.ts`, bundle | — | — | — | — | Perf RP4.4 |
| `mcp/src/http.ts` | — | — | — | — | Sec RS4.2, then Perf RP6.1/RP1.24 |
| `mcp/src/*-tools.ts`, `journal.ts`, `api.ts`, `render.ts` | — | Perf RP1.24 | — | — | Sec RS4.1 (render clamp, SQL tokenizer), then Perf RP6.2-6.4 |
| `desktop/src/**` | — | Sec RS1.9 | — | — | Sec RS4.3/4.4 |

## Rough timeline (one developer)

| Wave | Security | Performance |
| ---- | -------- | ----------- |
| 0 | 1-2 days | ½-1 day (measure) |
| 1 | ~1 week | ~1 week (parallel) |
| 2 | ~1.5 weeks | ~2 weeks (parallel) |
| 3 | ~1 week | ~1.5 weeks |
| 4 | ~1 week | ~2 weeks |
| 5 | — | ~1.5 weeks |

With one developer working the two tracks one after the other, that is about 13-15 weeks. Interleaved as above, with the parallel perf work done in Waves 1-2, it is about 8-10 weeks.

**Stopping points:**
- **Wave 0** closes the anonymous critical and the token-leak chain.
- **Wave 2** closes every High and delivers the biggest editor speedups (slide views, shape-view memo, snapping, thumbnails, deletes, durability).
- Everything after that is defense in depth, load time, and MCP token and server savings.
