# AI prompts

This log covers the exact Codex-recommended Hermes implementation prompts actually dispatched, in order. Codex also assists with research and design; those conversations are not reproduced here. For each significant prompt, record what was asked, what was returned, and any correction. The assignment requires at least one actual incorrect result and what was done about it; record genuine examples, not invented ones. If no AI is used, state that and describe the process instead.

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
