# Decisions

Log the decisions that actually shaped this codebase — at least five real trade-offs, each with what was chosen, what was rejected and why. At least one must be a real reversal. No reversal has been recorded; add **Later reversed:** to the relevant entry when evidence changes a decision and say what changed. Pending entries and revised proposals do not count.

## Decision 1 — MERN

- **Chose:** MongoDB, Express, React, and Node.js.
- **Rejected for this baseline:** Continuing to design against multiple storage/stack options.
- **Why:** The confirmed stack gives schema, transaction and deployment research one concrete target. Versions and topology are still proposals.

## Decision 2 — Preserve the supplied assignment baseline

- **Chose:** Import the eight assignment files unchanged in FM-000, then record workflow and design separately in FM-001.
- **Rejected:** Mix rewritten templates or tooling into the ZIP import.
- **Why:** The original brief is auditable against the archive and Git history shows the actual work sequence.

## Decision 3 — Project-local Graphify with manual AST refresh

- **Chose:** Version the Hermes project skill and references with explicit graph exclusions; refresh the local AST graph manually.
- **Rejected:** A profile-wide install, automatic Git hooks, and semantic or hosted indexing for this increment.
- **Why:** Reviewers can audit the integration without installing hooks, sharing repository data, or committing derived graph output.

## Decision 4 — Pending a real trade-off

Candidates to revisit: transaction-backed timelines and odometer history; resolve constraints and runtime permissions with implementation evidence.

## Decision 5 — Pending a real trade-off

Candidates to revisit: service-cycle identity and date reconciliation under free-tier sleep.
