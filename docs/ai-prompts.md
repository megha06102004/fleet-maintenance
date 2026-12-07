# AI prompts

The opening brief consolidates the original setup and research requests. The Hermes implementation prompts below it are recorded verbatim in dispatch order, with the outcome, verification, and any correction. The assignment requires at least one actual incorrect result and an account of how it was corrected.

## Initial Codex brief — Research, technical design, and orchestration

*Consolidated from the original setup and planning messages.*

> First, study the Fleet Maintenance assignment ZIP and explain the product, all ten required features, and the submission criteria. Treat the original README and Markdown templates as the project's source of truth. Research comparable engineering take-homes that require an AI usage log. Use published briefs and rubrics to identify what reviewers actually assess and what evidence we should preserve for the interview.
>
> I own the project, initiate each phase, and make the product, merge, and release decisions. Codex leads the thinking: research the requirements, compare technical options, surface ambiguous rules, work through edge cases, and document the design and acceptance checks before implementation. Hermes owns implementation, including code changes and tests. I may work directly in Hermes or ask Codex to delegate a scoped task. Codex should independently review the resulting diff and test evidence against the assignment.
>
> Set up a fresh Hermes implementation chat for this workspace. Review the installed settings, skills, tools, and plugins. Verify that Codex can follow a live turn, recover prior work from saved history, and identify the current state by checking the repository. Validate both follow-ups in the main worker chat and separate chats in the same workspace. Keep the task, chat, branch, and changes traceable so work from separate chats stays attributable.
>
> Use MERN. Research a maintainable architecture for MongoDB, Express, React, and Node.js. Resolve correctness risks early, especially concurrent odometer updates, role and assignment checks, service transitions, append-only audit history, and overdue alerts across service cycles. Keep implementation handoffs short and technical, with one outcome at a time. Tie each technical term to a concrete engineering decision and a check I can understand and explain. Implement and verify the core features before tuning performance. Measure query behavior and latency before deciding where indexing or caching is warranted.
>
> Preserve the build sequence in Git. The first commit contains only the original ZIP files, byte for byte. The second establishes versioned agent instructions, project context, assignment documentation, and repo-local Graphify. Use the code graph to navigate and assess impact, then verify findings against source and tests. Build the application in small, verified commits. Start with a private GitHub repository and leave publication and deployment decisions to me. Maintain the original assignment docs as work progresses, and record the exact Hermes implementation prompts used, what they produced, and what we genuinely corrected.

## FM-000 — Establish the assignment baseline

### Prompt

> Verify and import only the eight files from `/mnt/hdd/downloads/takehome-08-fleet-maintenance.zip` byte-for-byte at the Git root. Commit locally.

### What you got

Hermes created the single ZIP-only baseline commit `c8d1fdd`. The ZIP integrity check passed and all eight files matched byte-for-byte in the checkout and commit. Codex independently verified the archive digest and committed tree and pushed that commit to private `main`.

### What you corrected

No incorrect result was recorded for this dispatch.

## FM-001 — Establish agent context and project-local Graphify

### Prompt

> Implement versioned agent context and project-local Graphify per /home/radical/.local/state/fleet-maintenance/FM-001-context.md. Verify discovery and exclusions, update the assignment docs and prompt log, then commit locally.

### What you got

Hermes added versioned agent roles, a ten-goal acceptance map and proposed MERN design context, and integrated Graphify 0.9.54 for local AST refreshes. `graphify update .` built a graph from the documentation-only checkout. A scratch TypeScript fixture produced an AST graph and respected the exclusion rules. `git check-ignore` confirmed that Graphify output stays local and the vendored skill remains trackable. Graphify reported zero installed hooks and no registered merge driver. Codex independently checked the staged scope, documentation links, skill discovery and graph exclusions.

### What you corrected

The installer-generated `AGENTS.md` said a knowledge graph already existed, before the first refresh. It also treated hook-produced output as routine. Hermes replaced those defaults with a conditional graph lookup, manual local AST refresh, and explicit source verification; the vendored skill now identifies the same local-only workflow before its upstream reference material.

### Interactive follow-up prompt

> Resume FM-001 from the partial branch using this interactive session. Log this follow-up and the one-shot approval interruption, then verify and commit locally.

### Interruption and recovery

In the one-shot run (`-q`), Hermes blocked a documentation lookup that piped the response into `python3 -c`. Its approval guard flagged inline script execution, and no interactive approver was available. The blocked command did not run. Hermes checked the installed Hermes documentation and CLI instead, and left approval settings unchanged.

The one-shot client also detached when Hermes required approval to write the protected `AGENTS.md`. Codex reviewed the proposed file and approved that write once through the gateway. Hermes then completed the setup and reran the discovery and exclusion checks.

### Verification follow-up prompt

> Correct FM-001 verification provenance: Codex enabled checkout trust during setup and approved the AGENTS.md write. Log this correction and amend only the unpushed setup commit.

### Outcome

The first account attributed skill discovery to pre-existing checkout trust. Codex had enabled trust for this checkout during FM-001 and verified that Hermes listed Graphify as an enabled project skill. Hermes corrected the account on the local task branch. Codex integrated the setup and review notes together so `main` retains a single FM-001 commit after the ZIP baseline.

## FM-002 — TypeScript MERN foundation

### Prompt

> Scaffold the TypeScript MERN modular monolith per /home/radical/.local/state/fleet-maintenance/FM-002-context.md. Pin the runtime and lockfile, verify the React-to-Express health slice, and commit locally.

### What you got

Hermes created the npm workspaces, pinned Node 24.23.0 and npm 11.21.3, and implemented the React-to-Express health flow through the Vite proxy and same-origin Express production server. This is transport liveness, not a database check. The HTTP smoke was initially red with the app entrypoints absent. After implementation, both HTTP paths returned the same JSON 200 and JSON 404 contracts. A headless Chrome run verified loading, the real health response, and the message shown for an intercepted HTTP 503 in both modes. The local Graphify AST refresh was part of the verification; independent Codex review is pending.

### Review prompt

> Fix dependency ownership: declare Vite where the development launcher imports it. Log this review prompt and rerun the locked install and smoke checks.

### What you corrected

The initial root launcher resolved Vite only because npm hoisted the web workspace's dependency. Hermes added a failing ownership assertion, then declared Vite directly in the root and kept the same pin in the web workspace, which also uses it. The browser check also exposed a restart loop: Node watch treated the deletion of Vite's bundled temporary config as a source change. The dev launcher now uses Vite's native config loader. After the corrections, `npm ci` left the refreshed lockfile unchanged, `npm run typecheck` and the build passed, and `npm run smoke` passed all three checks. Both browser runs passed on retry.

## FM-003 — MongoDB replica-set parity

### Prompt

> Add MongoDB replica-set parity and idempotent validator/index migrations per /home/radical/.local/state/fleet-maintenance/FM-003-context.md. Prove transaction commit and rollback, then commit locally.

### What you got

Hermes added the MongoDB 8.0.34 Compose fixture, pinned the official Node driver at 7.10.0, and added a separate `users` migration command. The integration suite passed against the native MongoDB 8.0.34 writable `rs0` primary at `127.0.0.1:37117`. It covered fresh creation, existing-collection migration, partial-application recovery, repeat runs, and rejection of bad roles, field types, and duplicate emails. It verified atomic commit and rollback across two collections and cleaned up its generated test database. Codex repeated the locked install, typecheck, HTTP smoke suite, MongoDB integration suite, and Compose configuration check from a clean committed snapshot. The lockfile hash stayed the same. Docker was inactive, so live transaction verification used the native replica set.

### What you corrected

The initial integration run proved transaction commit and rollback but failed the migration cases before the runner existed. That run also showed the pinned driver warning that `timeoutMS` had no effect; Hermes removed it and used server-selection and socket limits for the test client. All migration and transaction checks passed after implementation.
