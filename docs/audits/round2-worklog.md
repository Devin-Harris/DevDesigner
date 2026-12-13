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
