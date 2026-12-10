# Plan

The assignment's roughly 12 hours is a sizing guide, not an elapsed measurement. Record per-session estimates before work and actual elapsed time alongside checks and cuts. No reliable elapsed time was captured for FM-000 or FM-001.

| Increment | Dependency and intended evidence | Status |
| --- | --- | --- |
| FM-000: baseline | Preserve the brief before adding anything; compare ZIP and Git bytes. | Eight-file import verified at `c8d1fdd`. |
| FM-001: repo context and Graphify | Establish ownership, design context and local review tools before app work. | Codex verified the setup scope, documentation links, Hermes skill discovery and Graphify exclusions. The [prompt log](ai-prompts.md) records the implementation and review. |
| FM-002: workspace and HTTP health | Pin Node/npm and the root lockfile before persistence work. Check both workspaces, the Vite proxy and same-origin production. | Hermes verified both paths. Codex independently ran a locked install, typecheck, build and all three smoke checks from a clean snapshot. Chrome rendered live API status through `npm run dev` and `npm start`, and displayed the error state with a simulated HTTP 503. |
| FM-003: MongoDB parity | Verify the local database version and writable replica-set primary before building persistence features. | Native MongoDB 8.0.34 passed users migration, index and validation checks, and cross-collection commit/rollback. Compose config passed; container startup was not exercised. The local Graphify AST refresh included the migration source and excluded generated output. |
| FM-004: API contract | Define public health and the validation response before adding protected endpoints. | Codex validated the official OpenAPI schema and independently reran the locked install, typecheck, build, and four smoke checks on a clean snapshot. The health guard passed with an added path and method in a disposable spec. Graphify was refreshed locally. |
| FM-005: reproducible CI | Run the existing checks from a locked install before adding business features; isolate the CI database and volume. | Hermes ran the suite and Codex repeated it from a clean Git snapshot. Locked install, lint, typecheck, build, four HTTP smoke checks, and four native replica-set checks passed. Codex verified both lint coverage probes. Workflow and Compose configuration validation passed. Hosted CI passed after the MongoDB 8.0.38 compatibility repair in `2b38f46`. |
| FM-006: sign-in and runtime sessions | Establish identity before protected fleet routes; verify both roles, CSRF, expiry, and revocation on the replica set. | Hermes verified auth through Vite, including restart and database outage. Codex repeated the locked install, lint, typecheck, build, four smoke and eight MongoDB checks from a clean Git snapshot. Configured Vite and built Express both passed independent session checks. |
| FM-007: authorization foundation | Resolve identity from the session and restrict record access before adding public fleet routes. | Hermes verified manager permissions, technician isolation, visible unassignment on the next fixture request, and rejection after logout. Codex repeated the clean suite and checked BSON predicates and the unchanged HTTP contract. Fleet routes will wire in this policy in later increments. |
| FM-008: manager vehicle API | Add paged fleet reads, validated edits, and an archive/restore lifecycle before odometer and service history. | Hermes and Codex verified manager permissions, concurrent registration uniqueness, cursor pagination, BSON types, and idempotent archive/restore on MongoDB 8.0.38. A synthetic linked record survived archive and restore. |
| FM-009: odometer updates and history | Add an atomic monotonic write and append-only reading history before service thresholds. | Hermes verified conditional increases, equal and lower readings, concurrent writes, and rollback of a genuine increase plus initial create on MongoDB 8.0.38. The distance unit name and initial service baselines remain open. |
| FM-010: append-only service timeline | Store typed events and collection-scoped privileges before service-record routes. | Hermes verified caller-supplied order, transactional append and rollback, inactive-session rejection, and authenticated denial of update, delete, and drop. CI skips the authenticated proof unless `MONGODB_AUTH_TEST_URI` is set. |
| FM-011: service creation and vehicle history | Add a manager create and paged history with one transactional audit event before assignments and transitions. | Hermes verified role enforcement, archived-vehicle history, mounted-route error codes, and record/event rollback on MongoDB 8.0.38. |
| FM-012: technician assignments | Add a unique technician-record relation, scoped visibility, and version-guarded description edits. | Hermes and Codex verified concurrent retries, stale edit rejection after unassignment, transactional rollback, and both resume regressions. The clean suite passed all 21 MongoDB checks with the authenticated fixture. |
| FM-013: booking and start | Add manager booking and assigned-technician start as two explicit lifecycle transitions. | Hermes and Codex verified atomic booking, rollback, illegal transitions, and start retry after unassignment. The clean suite passed all 22 MongoDB checks with the authenticated fixture enabled. |
| FM-014: service completion | Complete assigned work and atomically reset both vehicle service baselines. | Hermes and Codex verified rollback, concurrent completion conflicts, and preservation of newer odometer readings. The clean run passed 22 MongoDB checks with the authenticated fixture. |
| FM-015: due reconciliation | Generate one preventive record per eligible cycle and preserve the effective due time. | Hermes and Codex verified threshold equality, concurrent triggers, startup catch-up, and rollback. All 27 MongoDB checks passed with the authenticated fixture. |
| FM-016: scoped service-record queries | Verify description search, filter intersections, sort order, pagination, and scoped totals. | Hermes and Codex verified filter intersections, deterministic ties, legacy cursors, and role-scoped totals. All 30 MongoDB checks passed with the authenticated runtime role enabled. |
| FM-017: odometer CSV import | Verify bounded preflight, sequential partial success, retries, and atomic row rollback against MongoDB. | Hermes and Codex verified exact upload limits, independent row outcomes, audit rollback, and concurrent PATCH. All 33 MongoDB checks passed with the authenticated runtime role. |
| FM-018: service-history export | Stream authorized history including archived and dangling records. | Hermes and Codex verified deterministic output, formula-like text escaping, backpressure, cursor cleanup, and failure before and after headers. All 37 MongoDB checks passed with the authenticated runtime role. |
| FM-019: overdue alerts | Check grace boundaries, scoped dismissal, and consistent list and badge totals. | Hermes passed the focused tests. Codex verified 40 MongoDB checks with the restricted role and a later alert after real lifecycle completion. |
| FM-020: dashboard | Verify fleet metrics, UTC week boundaries, and eight weeks of completions. | Hermes and Codex verified snapshot consistency, distinct active-vehicle counts, technician paging, and eight UTC weeks. All 43 MongoDB checks passed with the authenticated runtime role. |
| FM-021: signed-in React shell | Verify browser session restore, role navigation, sign-out, and manager badge. | Codex verified both roles at desktop and mobile widths in Chrome, the 43-check MongoDB suite, and four HTTP smoke tests. |
| FM-022: manager fleet screen | Verify cursor paging, archived history, vehicle edits, and mixed CSV results. | Hermes and Codex verified both roles in Chrome. The clean snapshot passed four smoke tests and 43 MongoDB checks. |
| FM-023A: timeline API and notes | Verify pagination, concurrency, unassignment, and rollback. | Hermes and Codex verified the scoped timeline through mounted routes. All 46 MongoDB checks passed with the authenticated runtime role. |
| FM-023: service work queue | Verify URL filters, role controls, assignments, timeline notes, and both roles in Chrome. | Hermes verified both roles, reload, back, the page 1000 cap, and booking refresh. Codex independently checked server paging, role workflows, assignments and notes in Chrome. The clean snapshot passed four smoke tests and all 46 MongoDB checks with the authenticated fixture. |
| FM-024: dashboard, alerts, and export | Verify the accessible eight-week chart, paginated dismissal, badge refresh, and streamed CSV in Chrome. | Hermes and Codex verified zero and nonzero weeks, page reconciliation after 204 and stale 404, badge and overdue-vehicle counts, streamed CSV, and technician fallback. Codex also verified a later alert cycle and concurrent arrival on a page with one remaining row. Each clean run passed four smoke tests and all 46 MongoDB checks with the authenticated fixture. |
| FM-025: demo seed and browser evidence | Verify both roles, the idempotent seed, and all ten goals on a disposable replica set. | Hermes completed the CLI and browser journey. Codex independently verified concurrent first seeds, idempotent reruns, collision rollback, and both roles in Chrome with the restricted runtime role. The final snapshot passed four smoke tests and 50 MongoDB checks. |
| FM-026: readiness and correlated logs | Keep liveness independent of MongoDB. Add a bounded primary ping and one redacted request record for API failures and early disconnects. | Hermes verified the request and response lifecycle. Codex independently verified the restricted MongoDB role, cold and connected outages, recovery, and request-ID redaction. The final snapshot passed four smoke tests, 55 MongoDB tests, and the Playwright journey. |
| FM-027: read-path baselines | Measure the authenticated service list and dashboard at 1× and 100× without tuning. | Hermes and Codex measured both scales. The list scanned 102,000 records at 100×. Two small dashboard runs had medians of 10.6 and 28.2 seconds, and the technician lookup explain exceeded its eight-second budget. FM-028 is the next measured improvement. |
| FM-028: technician assignment rollup | Keep the dashboard snapshot, role scope, and page bounds. Replace the nested assignment lookup only if a measured plan is faster. | Hermes rejected an array lookup because it can exceed the per-lookup memory limit. A coalesced lookup and unwind was faster than the pipeline page and used `assignments_technician_record` and `_id_`. Hermes and Codex verified the dashboard and reran both scales. The worker's 100× diagnostic median fell from 10.6 seconds to 5.6 seconds. The independent pair had a 5.57-second median. FM-029 and FM-030 remain conditional pending evidence about repeated reads. |
| FM-031: local release rehearsal | Rehearse migration, the restricted runtime role, idempotent demo seed, and both-role smoke on a disposable replica set. Document the free-host recipe without provisioning it. | Hermes ran the locked install, four smoke checks, and the Playwright journey on MongoDB 8.0.38. A disposable demo database proved least-privilege denials, a repeated seed, and both roles through the built API. |
| FM-031: Oracle deployment | Serve the same-origin build from the verified Oracle VM. Keep MongoDB private and authenticated. Verify public readiness and both seed roles before recording the URL. | The runtime URI uses the Compose `mongo` service and `authSource=fleet_demo`. Public `GET /api/v1/ready` returned ready. Both seeded roles signed in at `https://undergod.taile60cea.ts.net:8443`. Funnel was already allowed, so no tailnet policy or DNS change was required. Codex independently verified both roles and a service cycle through the public URL before repository publication. |
| Split host, not cut over | Prepare Vercel, a systemd Oracle API, and Atlas least-privilege steps without touching the live demo. | The rewrite targets unused Funnel port 10000. The unit binds `127.0.0.1:3011` as `fleet-split`. The Atlas steps are superseded by the PostgreSQL baseline. Nothing was installed or enabled. |
| PostgreSQL baseline | Replace the Atlas plan with relational constraints and a Prisma Migrate baseline. Leave the live demo unchanged. | Prisma 7.10.1 applied the baseline and the foundation checks to a disposable PostgreSQL 16 loopback database. A repeat deploy found nothing pending. The driver packages are pinned. The API and the public demo still use MongoDB. |
| PostgreSQL auth | Add Prisma user and session access without changing cookies, CSRF, revocation, or the live demo. | The store is opt-in. `createAuthRuntime` still opens MongoDB. A fixture test signed in both roles, revoked one of two sessions, and left the expired row in place. |

## Actual cuts and deferred work

No time-driven cuts recorded. FM-001 explicitly deferred app scaffolding, framework installation, runtime services, CI, remote changes, and deployment. Stretch goals come after the required goals. Record later cuts, impact and the reason rather than counting deferred work as done.

FM-002 was estimated at 10–15 minutes for implementation and review. Local tool timestamps cover about six minutes from the first runtime probe to the passing browser and smoke checks; that excludes final documentation and independent review.

FM-005 was estimated at 10–15 minutes for implementation and review. About 7 minutes elapsed from the Hermes handoff through Codex verification, including the lint coverage correction. No time-driven cuts were made.

FM-006 was estimated at 25–35 minutes for implementation and independent review. About 14 minutes elapsed from the Hermes handoff through verification, including the Vite CORS correction. No time-driven cuts were made.

FM-007 was estimated at 15–25 minutes for implementation and independent review. About 6 minutes elapsed from the Hermes handoff through verification. No time-driven cuts were made.

FM-008 was estimated at 20–30 minutes for implementation and independent review. About 13 minutes elapsed from the Hermes handoff through verification, including the hosted CI repair.

FM-009 was estimated at 20–30 minutes for implementation and independent review. About 13 minutes elapsed from Hermes handoff through independent verification. The clean snapshot and independent rollback, overlap, legacy-row and authorization checks passed. No time-driven cuts were made.

FM-010 was estimated at 25–35 minutes for implementation and independent review. Roughly 9 minutes elapsed from Hermes handoff through the independent clean run. The restricted role also passed the built API's sign-in, vehicle creation, odometer edit, and logout. No time-driven cuts were made.

FM-011 was estimated at 20–30 minutes for implementation and independent review. About 9 minutes elapsed from Hermes handoff through independent review. The clean suite, authenticated role, and forced creation-event rollback passed. No time-driven cuts were made.

FM-012 was estimated at 25–35 minutes. About 13 minutes elapsed across the initial worker run and the resumed implementation and review, excluding the pause for the model switch. No time-driven cuts were made.

FM-013 was estimated at 20–30 minutes. The Hermes run lasted about 10 minutes before it hit the provider limit. Codex verified the staged implementation separately. No time-driven cuts were made.

FM-014 was estimated at 25–35 minutes. About 7 minutes elapsed from Hermes handoff through independent verification.

FM-015 was estimated at 25–35 minutes. About 13 minutes elapsed from the Hermes handoff through independent review, including the authenticated fixture restart.

FM-016 was estimated at 25–35 minutes for implementation and review. About 8 minutes elapsed from Hermes handoff through independent verification.

FM-017 was estimated at 25–35 minutes. The initial Hermes run ended after about three minutes at the provider limit. The resumed implementation and independent verification took about seven minutes, excluding the pause between runs.

FM-018 was estimated at 25–35 minutes. About 8 minutes elapsed from the Hermes handoff through independent verification.

FM-019 was estimated at 25–35 minutes. Hermes passed the focused tests before the provider limit interrupted its run. Independent verification and documentation resumed in the next session.

FM-022 was estimated at 25–35 minutes. Hermes reported the provider limit after about six minutes of work and browser verification. Codex finished the documentation and committed the reviewed snapshot on resumption.

FM-023 was estimated at 30–45 minutes. About 30 minutes elapsed from the Hermes handoff through the final independent checks, including session compaction and the booking callback correction.

FM-024 was estimated at 25–40 minutes. About 16 minutes elapsed from the Hermes handoff through its local implementation commit and the passing independent checks, including session compaction and the alert pagination correction.

FM-025 was estimated at 30–45 minutes. About 28 minutes elapsed across the first handoff and the resumed work through final independent verification, excluding the pause for the provider limit. The resumed work fixed the seed CLI and verified the Chrome journey for both roles.

FM-026 was estimated at 20–30 minutes. About 21 minutes elapsed from the Hermes handoff through the final independent suite, including the readiness cancellation and log severity corrections.

FM-027 was estimated at 25–40 minutes. Active handoff and verification windows took roughly 45 minutes, excluding the overnight pause. The first run stopped with a benchmark pending, and the resumed run verified the measurements and fixture cleanup.

FM-028 took roughly 25 minutes from handoff through independent regression and benchmark verification, including two reviews of how the lookup handled large technician workloads.
