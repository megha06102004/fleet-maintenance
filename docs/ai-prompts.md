# AI prompts

The opening brief consolidates the original setup and research requests. The Hermes implementation prompts below are recorded verbatim in dispatch order. I’m writing the outcomes and corrections as Codex, from what I observed while guiding Hermes, checking its work, and rerunning the relevant tests.

## Initial Codex brief — Research, technical design, and orchestration

This consolidated brief restates the initial Codex instructions from several user messages. The implementation prompts that follow record the actual handoffs in sequence.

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

### What I got

Hermes returned a clean checkout and a single baseline commit, `c8d1fdd`. I checked the SHA-256 of the ZIP, listed the first commit’s tree, and compared all eight Git blobs byte for byte with the archive. I then pushed the verified commit to Megha’s private repository and confirmed that GitHub’s `main` pointed to the same commit.

### What I corrected and how

The first result passed the file count, byte comparison, and commit count checks as delivered.

## FM-001 — Establish agent context and project-local Graphify

### Prompt

> Implement versioned agent context and project-local Graphify per /home/radical/.local/state/fleet-maintenance/FM-001-context.md. Verify discovery and exclusions, update the assignment docs and prompt log, then commit locally.

### What I got

Hermes returned the versioned agent instructions, a map of the ten goals, the proposed MERN design, and Graphify 0.9.54 wired into the checkout. I checked that the documentation links resolved and the diff stayed within the setup scope. I ran Graphify on a scratch TypeScript fixture and confirmed that it indexed the source and skipped the `.env`, vendored skill, and worktree inputs. I used `git check-ignore` to verify that generated graphs stay local.

### What I corrected and how

I found that the installer’s `AGENTS.md` assumed a graph already existed and described automatic refreshes. That was misleading on a fresh checkout. Hermes changed the instructions to use `graphify update .` for manual local refreshes and to check the source directly when the graph is absent or stale. I verified the exclusions and confirmed that the checkout had no Graphify Git hooks.

### Interactive follow-up prompt

> Resume FM-001 from the partial branch using this interactive session. Log this follow-up and the one-shot approval interruption, then verify and commit locally.

### What I encountered and how I recovered

I saw the one-shot run block a documentation lookup that piped output to `python3 -c`. Hermes recovered by consulting its installed documentation and CLI. The same run later detached at the approval gate for `AGENTS.md`. I reattached, read the proposed file, and approved that single write through the gateway. Hermes resumed the setup and reran the checks. The profile’s approval settings stayed in place.

### Verification follow-up prompt

> Correct FM-001 verification provenance: Codex enabled checkout trust during setup and approved the AGENTS.md write. Log this correction and amend only the unpushed setup commit.

### What I corrected and how

The first write-up said checkout trust already existed. I had enabled it during FM-001 after reviewing the project skill. I checked `hermes skills list --enabled-only` and confirmed that Graphify appeared as an enabled project skill. Hermes corrected the write-up, and I integrated the setup and review notes as commit `3dc875a` so `main` kept one setup commit after the ZIP baseline.

## FM-002 — TypeScript MERN foundation

### Prompt

> Scaffold the TypeScript MERN modular monolith per /home/radical/.local/state/fleet-maintenance/FM-002-context.md. Pin the runtime and lockfile, verify the React-to-Express health slice, and commit locally.

### What I got

Hermes built the React and Express workspaces with Node 24.23.0, npm 11.21.3, and one lockfile. I reviewed the relative `/api/v1/health` request and checked that both the Vite proxy and production Express server used the same response contract. After the fixes below, I ran `npm ci`, typecheck, and all three smoke checks from a fresh copy of the committed tree. In headless Chrome I verified that `npm run dev` and `npm start` both rendered the live API status. I also checked that the React page displayed an error when a fixture returned HTTP 503.

### Review prompt

> Fix dependency ownership: declare Vite where the development launcher imports it. Log this review prompt and rerun the locked install and smoke checks.

### What I corrected and how

I spotted an undeclared dependency in the root launcher. It imported Vite while only the web workspace declared it, and npm hoisting hid the problem. I asked Hermes to declare Vite where the launcher imports it. Hermes reproduced the missing declaration with an assertion, added the root dependency, and refreshed the lockfile. I also reproduced a connection refusal through the normal `npm run dev` entry point. Hermes traced it to Node watch restarting when Vite removed its temporary bundled config and switched to Vite’s native config loader. I reran the normal entry points in Chrome and confirmed they worked. The clean install also preserved the updated lockfile.

## FM-003 — MongoDB replica-set parity

### Prompt

> Add MongoDB replica-set parity and idempotent validator/index migrations per /home/radical/.local/state/fleet-maintenance/FM-003-context.md. Prove transaction commit and rollback, then commit locally.

### What I got

Hermes returned a MongoDB 8.0.34 Compose fixture, the official Node driver, and a separate `users` migration command. I checked the Compose model for a loopback-only port, pinned image, replica-set initializer, and named volume. With the Docker daemon inactive, I started a temporary native MongoDB 8.0.34 replica set on loopback and confirmed it had a writable primary. In a clean snapshot, I repeated `npm ci`, typecheck, the HTTP smoke suite, and the MongoDB integration suite. The database checks verified fresh creation, existing-collection migration, safe reruns, validator and index enforcement, and commit and rollback across two collections. I verified that the lockfile hash stayed the same.

### What I corrected and how

I saw the first integration run pass the transaction cases and fail the migration cases before the runner existed. I also saw the driver warn that the test client’s `timeoutMS` setting had no effect. Hermes implemented the runner, replaced that setting with server-selection and socket limits, and reran the suite. I separately seeded two duplicate email rows and reproduced a failed unique-index build. I checked that both rows were preserved and the validator was already active. After I removed the duplicate in the disposable test database, two migration reruns succeeded and a new duplicate insert was rejected. That verified recovery after a partial migration.

## FM-004 — Versioned HTTP API contract

### Prompt

> Define the OpenAPI v1 contract and Zod request validation per /home/radical/.local/state/fleet-maintenance/FM-004-context.md. Verify the health response and RFC 9457 validation error, then commit locally.

### What I got

Hermes returned an OpenAPI 3.1.1 document and a Zod validator for the public health route. I validated the document against the OpenAPI Initiative schema and reran the locked install, typecheck, build, and four smoke checks from a clean committed snapshot. I confirmed the same `no-store` JSON success and RFC 9457 `INVALID_QUERY` response through the Vite proxy and production Express. The checks also covered a bare `?`, bodyless HEAD responses, and the existing JSON 404 behavior.

### Review prompt

> Scope the contract smoke assertions to health so future OpenAPI paths and methods can be added. Record this review prompt and rerun smoke.

### What I corrected and how

I saw the first smoke run receive HTTP 200 for a query the new contract rejected. Hermes wired Zod validation into the route and returned a fixed HTTP 400 problem response for that case. I also noticed that the first smoke guard enumerated every OpenAPI path and method, which would make future API additions fail the health check. I asked Hermes to scope the assertions to the health GET operation. I added a separate path and a HEAD operation to a disposable copy of the spec, validated it again, and confirmed all four smoke checks still passed.

## FM-005 — Reproducible CI and lint

### Prompt

> Add least-privilege CI and an ESLint flat config per /home/radical/.local/state/fleet-maintenance/FM-005-context.md. Verify lint, typecheck, HTTP smoke and replica-set integration from a clean checkout, then commit locally.

### What I got

Hermes added a read-only GitHub Actions workflow, pinned both actions by commit, and configured an isolated MongoDB Compose project for each run attempt. I checked both pins against the official release tags and ran `actionlint` and Compose configuration validation. From a clean copy of the reviewed Git tree, I reran the locked install, lint, typecheck, production build, four HTTP smoke checks, and four MongoDB checks. The lockfile hash stayed the same. I used a native MongoDB 8.0.34 replica set because the local Docker daemon was inactive. The GitHub-hosted run and container lifecycle still need verification. I refreshed the local Graphify AST index after the lint config changed.

### Review prompt

> Close the ESLint glob coverage gap: lint missed an invalid API .test.ts and web .mjs in a clean snapshot. Cover app and script JS/TS by workspace, verify both probes fail lint, and amend the local CI commit with this prompt.

### What I corrected and how

The original lint command passed with two deliberately invalid files in a disposable checkout. The TypeScript glob missed a new API test, and the JavaScript rules skipped a new web module. I asked Hermes to apply its rules by workspace. I repeated the probes on the revised Git tree and confirmed that ESLint rejected the TypeScript file for an unused variable and the JavaScript module for an undefined function. The clean tree passed lint.

## FM-006 — Argon2id sign-in and revocable cookie sessions

### Prompt

> Implement Argon2id sign-in and revocable MongoDB cookie sessions per /home/radical/.local/state/fleet-maintenance/FM-006-context.md. Verify both roles, CSRF rejection, server-side expiry, and logout against the replica set, then commit locally.

### What I got

Hermes added email/password sign-in, current-session lookup, logout, and a repeatable MongoDB session migration. I validated the OpenAPI document and reran the locked install, lint, typecheck, build, four HTTP smoke checks, and all eight MongoDB suite results from a clean Git snapshot. I also tested with auth configured through both the Vite proxy and built Express. I confirmed that MongoDB stores a digest of the cookie token, a role change takes effect on the next session read, and a deleted user loses access. I disabled the TTL monitor on a disposable MongoDB fixture and verified that an expired session was rejected while its record still existed. I confirmed that replaying the logged-out cookie failed and another session remained valid.

npm warned about the Argon2 dependency's unlisted install script. The native module loaded and verified passwords on the local Node 24.23.0 run. A hosted CI run remains pending. I checked that the refreshed local Graphify index included the auth routes and excluded generated files.

### Review prompt

> Enforce same-origin auth through Vite too: disable its default loopback CORS and assert a cross-origin preflight receives no Access-Control-Allow-Origin. Record this prompt and rerun the auth integration suite.

### What I corrected and how

I sent a preflight from a different loopback origin and saw Vite's default CORS middleware return an allow-origin header. I asked Hermes to disable Vite CORS and add the preflight check to the auth integration suite. I reran the probe through the proxy and confirmed the header was absent. I also saw the restart test fail on the dev process's SIGTERM exit code. Hermes moved API and MongoDB cleanup into Vite's awaited close hook and updated the test to expect Vite's exit code.

## FM-007 — Session-backed authorization and assignment scope

### Prompt

> Implement deny-by-default authorization with session-backed principals and assignment-scoped service access per /home/radical/.local/state/fleet-maintenance/FM-007-context.md. Verify manager permissions and cross-technician isolation on MongoDB, then commit locally.

### What I got

Hermes extracted the session guard and added explicit manager capabilities and technician assignment scopes. I confirmed that the existing public API contract stayed byte-for-byte identical. From a clean Git snapshot, I reran the locked install, lint, typecheck, build, four smoke checks, and all eleven results in the MongoDB suite. With real cookies and test-only routes, the suite verified that each technician saw only assigned records in detail, list, and count responses. Removal took effect on the next request, and a revoked session received 401. My separate MongoDB check verified shared assignments and confirmed that a string-valued ID did not match a BSON ID. I also reran the configured sign-in checks through Vite and built Express and checked the refreshed Graphify index.

### Review prompt

> Make assignment predicates fail closed: separate list scope from exact-record matching and reject missing IDs or invalid scopes at runtime. Record this prompt and verify both rejection cases.

### What I corrected and how

I saw the first filter helper return a query for a denied scope and treat a missing record ID as a list lookup. I asked Hermes to separate the two predicates and require BSON IDs. I reran the checks with denied and malformed scopes, a missing record ID, and a string-valued record ID. Each invalid input was rejected before a filter was returned.

## FM-008 — Manager vehicle lifecycle

### Prompt

> Implement manager-only vehicle endpoints with soft deletion and a unique normalized registration per /home/radical/.local/state/fleet-maintenance/FM-008-context.md. Verify archive visibility, idempotent restore, and authorization on MongoDB, then commit locally.

### What I got

Hermes added manager-only vehicle create, list, detail, edit, archive, and restore routes. I reran the locked install, lint, typecheck, build, four HTTP smoke checks, and all thirteen MongoDB tests from a clean Git snapshot. I validated the new OpenAPI routes and confirmed the existing path definitions and reusable schemas stayed unchanged. My separate test on the built API verified manager and technician permissions, cursor pagination, BSON numeric types at the largest safe JSON integer, and exactly one winner for concurrent creates with the same normalized registration. I verified that archive hid the vehicle from the default list, kept its registration reserved, and preserved a linked fixture record. Repeated archive and restore requests returned the same timestamps.

## FM-005 — Hosted CI follow-up

### Prompt

> Fix hosted CI's MongoDB kernel incompatibility by repinning the replica-set fixture to 8.0.38 per /home/radical/.local/state/fleet-maintenance/FM-005-hosted-fix-context.md. Commit the isolated CI repair before resuming FM-008.

### What I corrected and how

After I pushed the earlier increments, GitHub Actions run `47994084888` passed install, lint, typecheck, and HTTP smoke, then MongoDB 8.0.34 exited with `SERVER-121912`. I checked the MongoDB release notes and the official image tag. Hermes updated the Compose pin and test expectations to 8.0.38 in a separate worktree. I verified the Compose configuration and writable native replica set, pushed `2b38f46`, and watched hosted run `47994877271` pass MongoDB startup, integration tests, and volume cleanup. [Passing CI run](https://github.com/megha06102004/fleet-maintenance/actions/runs/47994877271)

## FM-008 — Integration follow-up

### Prompt

> Integrate FM-008 onto the green CI repair 2b38f46, align the vehicle test to MongoDB 8.0.38 on port 37118, and rerun the clean suite. Preserve both commits and record this prompt in dispatch order.

### What I corrected and how

The vehicle work started on the earlier fixture, so I asked Hermes to replay it over the CI repair and rerun the suite on MongoDB 8.0.38. Hermes preserved both prompt entries when their documentation edits overlapped and kept the vehicle change in its own commit. I checked that the vehicle commit is based on the green CI revision and that Graphify indexed the vehicle modules. I recorded the odometer edit and service-history endpoint work in their later milestones.

## FM-009 — Odometer updates and history

### Prompt

> Implement monotonic odometer edits with a conditional MongoDB update and transactional reading history per /home/radical/.local/state/fleet-maintenance/FM-009-context.md. Verify concurrent writes and rollback on the replica set, then commit locally.

### What I got

Hermes added odometer edits to the manager PATCH and a repeatable migration for reading history. I reran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 14 MongoDB checks from a clean Git snapshot. I validated the OpenAPI changes and confirmed the existing health and sign-in contracts stayed intact. On the built API, I checked that overlapping increases left the highest reading, equal retries created no duplicate history, and a lower reading rejected the entire edit, including metadata. I also verified that an older vehicle without history accepted its next increase and that manager and technician permissions held.

### Review prompt

> Prove rollback with a genuine increase on a separate vehicle after forcing the history insert to fail. Rely on the driver's transaction retries and remove the redundant in-snapshot retry loop.

### What I corrected and how

The first rollback test attempted to lower a vehicle that was already at the maximum, so the request stopped before the history insert. I asked Hermes to use a separate vehicle and remove the retry loop inside the transaction snapshot. In my independent check, I forced the history insert to fail during a valid increase and during vehicle creation. Both vehicle writes rolled back. I checked that Graphify indexed the odometer module and that generated graph files remained local.

## FM-010 — Append-only service timeline

### Prompt

> Implement the append-only service timeline store with typed events and collection-scoped MongoDB privileges per /home/radical/.local/state/fleet-maintenance/FM-010-context.md. Verify ordering, transactional append, and denied edits with an authenticated runtime principal, then commit locally.

### What I got

Hermes added the service-event migration, ordered timeline reads, and a collection-scoped MongoDB role. I reran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 17 MongoDB checks from a clean Git snapshot. I also provisioned the restricted role twice, then used it with the built API for sign-in, vehicle creation, odometer history, and logout. On the authenticated replica set I verified ordered reads, rollback, and MongoDB's denial of event updates, deletes, and collection drops. The public API contract stayed byte-for-byte identical. The authenticated permission test runs locally when its fixture is configured.

### Review prompt

> Require an active caller transaction for every timeline append and type event details as a discriminated union. Verify an inactive session cannot write an event and record this review prompt.

### What I corrected and how

I reproduced an append using a MongoDB session that had no active transaction. I asked Hermes to require an active transaction and tie each event type to its own details in TypeScript. I reran the inactive-session case and confirmed no event was written. I also verified the new store and runtime role in the refreshed local Graphify index.

## FM-011 — Service creation and vehicle history

### Prompt

> Implement manager service-record creation and paged vehicle history with a transactional audit event per /home/radical/.local/state/fleet-maintenance/FM-011-context.md. Verify role enforcement, archive visibility, and record/event rollback on MongoDB, then commit locally.

### What I got

Hermes added manager service creation, record detail, and paged vehicle history. I verified through the built API that creation committed the record and one sequence-1 event naming the signed-in manager. I forced the event insert to fail and checked that neither the record nor the event persisted. I tested two vehicles, verified descending cursor pagination and manager access to archived history, and confirmed the technician requests were denied. The restricted MongoDB role supported the new routes, and MongoDB rejected service-record updates and deletes under that role.

I reran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 19 MongoDB checks from a clean snapshot with the authenticated fixture enabled. I checked the OpenAPI schema and confirmed that the existing route and component definitions stayed intact. Graphify indexed the new service modules.

### Review prompt

> Correct malformed path decoding in service detail to return INVALID_SERVICE_ID while vehicle history keeps INVALID_VEHICLE_ID. Add focused mounted-route checks and record this review prompt.

### What I corrected and how

I sent a malformed encoded ID to the new service detail route and got the vehicle-ID problem code. I asked Hermes to return the correct resource's error on each route. I reran both cases through the built API and confirmed detail returned `INVALID_SERVICE_ID` and vehicle history returned `INVALID_VEHICLE_ID`. I also saw the new MongoDB validator reject synthetic rows from earlier vehicle and authorization tests. Hermes updated those fixtures to use the new service-record shape, preserving their original assertions about archive and assignment isolation.

## FM-012 — Technician assignments

### Prompt

> Implement compound-unique technician assignments with atomic timeline events and version-guarded description edits per /home/radical/.local/state/fleet-maintenance/FM-012-context.md. Verify visibility, idempotent retries, and concurrent unassignment, then commit locally.

### What I got

Hermes added manager-only assignment changes, scoped service detail and list, and description edits for currently assigned technicians. I ran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 21 MongoDB checks from a clean snapshot with the authenticated fixture enabled. On the built API I verified cursor pagination across vehicles, one audit event for concurrent duplicate additions, and stable record and event state when an assignment was repeated. I forced a timeline insert to fail and confirmed that the removal rolled back. I also held a removal transaction while the technician's edit reached the shared service record. After the removal committed, the edit returned 404 and the description stayed unchanged.

### Resume prompt

> Resume FM-012 per /home/radical/.local/state/fleet-maintenance/FM-012-resume-context.md. Fix missing-record unassignment and post-join pagination, verify the complete suite, and commit locally.

### What I corrected and how

Grok 4.7 returned HTTP 402 during the first run. I preserved Hermes's changes and verified GPT-6.2-sol after the human switched models. I had reproduced a 204 when deleting an assignment from a nonexistent record, and a case where dangling assignments hid a valid page. I asked Hermes to check the parent first and apply the page limit after joining to service records. I reran both cases and confirmed a 404 for the missing parent and the expected visible records across both pages. The record and its assignment event now share the successful database update time. I validated the OpenAPI additions and checked that Graphify indexed the assignment module.

## FM-013 — Booking and start

### Prompt

> Implement the guarded Due → Booked → In Service transitions as an explicit state machine per /home/radical/.local/state/fleet-maintenance/FM-013-context.md. Verify atomic booking, assigned-technician start, and illegal transition conflicts, then commit locally.

### What I got

Hermes added manager booking and assigned-technician start. Booking commits the schedule, any new technician assignment, and the timeline entries in one transaction. I reran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 22 MongoDB checks from a clean snapshot. The lifecycle suite covered start after concurrent unassignment. In a separate run through the built API with the restricted MongoDB role, I verified one winner for concurrent bookings and starts, checked the schedule and audit actors, and forced the status-event insert to fail. The record, schedule, new assignment, and earlier event in that transaction all rolled back.

### Review prompt

> Map malformed booking JSON to INVALID_BOOKING while preserving existing create and edit error contracts. Add a mounted-route regression test and record this prompt.

### What I corrected and how

I reproduced a booking request with malformed JSON that returned the service creation error. I asked Hermes to give booking a route-local error mapper. I verified that booking now returns `INVALID_BOOKING` and that create and edit still return `INVALID_SERVICE` for malformed JSON. I validated the OpenAPI document and confirmed that its existing route declarations stayed intact. I refreshed Graphify and checked the lifecycle module was indexed. Hermes hit HTTP 429 after staging its changes. I matched the staged tree to the independently verified snapshot and made the local commit.

## FM-014 — Atomic service completion

### Prompt

> Implement version-guarded service completion and atomic baseline reset per /home/radical/.local/state/fleet-maintenance/FM-014-context.md. Verify rollback, concurrent completions, and preservation of newer odometer readings, then commit locally.

### What I got

Hermes added completion for assigned technicians. I independently verified that an older service reading resets the maintenance baselines while preserving the newer current odometer. A completion that advances the odometer adds a reading with the service time and technician. Concurrent requests for the same record produced one completion, and concurrent completions for the same vehicle preserved the newer baselines.

I forced the status-event insert to fail and verified that the service record, both baselines, current odometer, and reading history stayed intact. The restricted MongoDB role passed through the built API. The clean snapshot passed lint, typecheck, build, four HTTP smoke checks, all 22 MongoDB checks, and OpenAPI validation. I verified that Graphify indexed the lifecycle code locally.

### What I corrected and how

The first mounted test received two 404 responses because the completion route had not been wired. Once Hermes added the route and tested it with the assigned technician, the same-record race returned one 200 and one 409. I repeated that race through the built API.

## FM-015 — Idempotent due reconciliation

### Prompt

> Implement idempotent due-service reconciliation with a unique cycle key and transactional audit per /home/radical/.local/state/fleet-maintenance/FM-015-context.md. Verify threshold equality, catch-up, and concurrent triggers on MongoDB, then commit locally.

### What I got

Hermes implemented automatic preventive service records and verified all 27 MongoDB checks. I repeated the locked install, lint, typecheck, build, four smoke checks, and all 27 MongoDB checks from a clean Git snapshot with the authenticated fixture enabled. I validated the OpenAPI document and verified that existing endpoint definitions were preserved. Graphify indexed the reconciler and the catch-up worker.

Through the built API with the restricted runtime role, I verified exact mileage equality, coexistence with manually created work, and a new cycle after completion. I forced the system audit insert to fail and verified that the reading, vehicle update, and Due record all rolled back. Five simultaneous date checks produced one record. The production process caught up on startup and preserved the original due time. An archived vehicle produced no record until restore.

### What I corrected and how

The first mounted test reached the mileage threshold before Hermes had wired the reconciliation call. I repeated the request after Hermes added that call and verified the Due record and its sequence-one system event. The authenticated local fixture also stopped during the full suite. I restarted it and reran verification. Hermes's CLI run ended after implementation checks, so I recorded the independent evidence and committed the verified tree locally.

## FM-016 — Scoped service-record search

### Prompt

> Implement role-scoped service-record search and deterministic pagination per /home/radical/.local/state/fleet-maintenance/FM-016-context.md. Verify scoped totals, filter intersections, and stable ties on MongoDB, then commit locally.

### What I got

Hermes extended the service-record list with literal description search, intersecting filters, three sorts, and numbered pages. Through the built API with the restricted MongoDB role, I verified that a shared assignment appears once, hidden assignments contribute nothing to the total, and unassignment updates both results and counts. I checked exact sort ties, both directions for missing schedules, literal punctuation in the search term, empty pages with a nonzero total, and the original cursor response.

Hermes and I each ran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 30 MongoDB checks with the authenticated fixture. I validated OpenAPI and confirmed that the other operations and existing shared components stayed intact. I verified the new search and query parser in the refreshed local Graphify index.

### What I corrected and how

The first mounted tests returned `INVALID_SERVICE_QUERY` because the route still accepted only cursor parameters. I reran those cases after Hermes wired in the query parser. My independent fixture also expected the co-assigned record to keep the same position after unassignment. The existing write updates that record's `updatedAt`, so it moves to the first position in the other technician's results. I corrected the fixture and repeated the run.

## FM-017 — Odometer CSV import

### Prompt

> Implement bounded odometer CSV ingestion with per-row partial success per /home/radical/.local/state/fleet-maintenance/FM-017-context.md. Reuse the transactional monotonic write path and verify file-order retries and rollback on MongoDB, then commit locally.

### What I got

Hermes added manager-only CSV intake with a file-level format check and independent transactions for each valid row. I verified through the built API and restricted MongoDB role that malformed files write nothing, valid rows commit despite rejected rows, and replaying an equal reading adds no history. At the exact mileage threshold, a successful row creates the preventive record and its audit event. I forced the audit to fail and confirmed that the row left no new mileage, reading, or service record. A later row still committed. A concurrent PATCH and import preserved monotonic mileage and produced one preventive record.

Hermes and I each ran the locked install, lint, typecheck, build, four HTTP smoke checks, and all 33 MongoDB checks with the authenticated fixture. OpenAPI validation passed, and I confirmed the existing endpoints and shared schemas kept their contracts. The local Graphify index included the CSV parser and row writer.

### Resume prompt

> Resume FM-017 per /home/radical/.local/state/fleet-maintenance/FM-017-resume-context.md. Wire manager CSV intake to transaction-scoped registration lookup, then verify bounded uploads, per-row rollback, and concurrent PATCH before committing locally.

### What I corrected and how

The first mounted test returned 404 before the intake route existed. Hermes then hit HTTP 429, leaving the parser and test drafts in place. I resumed the same session and asked Hermes to match registration in the conditional write transaction. The mounted tests verified that an old registration stops matching after a rename and targets the new vehicle once that registration is reused. I independently verified valid uploads at 64 KiB and rejection before writes when a chunked upload exceeds the cap.

## FM-018 — Streaming service-history CSV

### Prompt

> Implement manager-only service-history CSV streaming with cursor backpressure per /home/radical/.local/state/fleet-maintenance/FM-018-context.md. Verify spreadsheet-safe escaping, archived history, and disconnect cleanup, then commit locally.

### What I got

Hermes added a manager-only download covering all service records, including archived vehicles and records whose vehicle link is missing. I used the built API with the restricted MongoDB role to verify the empty export, 123 records in deterministic order across several cursor batches, UTC and optional dates, quoted multiline cells, formula-like text, and role denials. I verified that a storage denial on the first cursor read returned a JSON problem before attachment headers were sent.

I repeated the locked install, lint, typecheck, build, four smoke checks, and all 37 MongoDB checks with the authenticated fixture. The mounted tests verified that a stalled client disconnect killed the cursor without fetching another batch, and that losing the cursor after headers interrupted the download. I validated OpenAPI and confirmed the prior API operations were preserved. I checked the exporter in the refreshed local Graphify index.

### What I corrected and how

The first mounted test ran before the export route existed. After Hermes wired the route, the format and backpressure tests passed. A separate error-boundary test originally assumed MongoDB would reject the index hint against a view, but it returned the view successfully. Hermes changed the fixture to produce a real aggregate error. I also exercised the first-read error independently with a MongoDB principal that could read sessions and users but had no export collection grants.

## FM-019 — Overdue grace and cycle dismissal

### Prompt

> Implement overdue alerts with snapshot-consistent totals and idempotent cycle dismissal per /home/radical/.local/state/fleet-maintenance/FM-019-context.md. Verify grace boundaries, concurrent dismissal, and reappearance next cycle, then commit locally.

### What I got

Hermes added the manager overdue list and dismissal endpoints. The list and badge count use one snapshot. Through the built API and restricted runtime role, I checked the exact grace boundary and one millisecond after it, archived and ineligible records, pagination, and simultaneous dismissal requests. All of the requests returned 204 and stored one dismissal. I booked, started, and completed the old record and verified that the next preventive cycle could raise a new alert.

A clean Git snapshot passed the locked install, lint, typecheck, build, four smoke tests, and all 40 MongoDB checks with the authenticated fixture. I validated OpenAPI and confirmed the existing operation definitions and schemas were preserved. I refreshed the local Graphify index.

### What I corrected and how

Hermes hit HTTP 429 after its focused tests passed and before it committed. My first full run found an old test assertion that still expected the runtime role to be denied read access to the new dismissals collection. I removed that assertion and verified that the runtime role could read and insert dismissals while MongoDB still denied updates, deletes, and drops. I reran the full suite, completed the documentation, and committed Hermes's verified implementation locally.

## FM-020 — Snapshot dashboard metrics

### Prompt

> Implement the manager dashboard API with snapshot-consistent fleet aggregates and eight UTC week buckets per /home/radical/.local/state/fleet-maintenance/FM-020-context.md. Verify distinct vehicle counts, assignment totals, and week boundaries, then commit locally.

### What I got

Hermes added the manager dashboard API. I verified that it counted distinct active vehicles even with overlapping work, preserved archived service history in record totals, and kept dismissed alerts in the dashboard's overdue count. The built API returned eight Monday-start UTC weeks with zeros for empty weeks. I verified the earliest included instant, the new year, and the request cutoff. Technician pages kept their total on an empty page and included technicians with no assignments.

I reran the locked install, lint, typecheck, build, four HTTP smoke tests, and all 43 MongoDB checks with the authenticated runtime role. The authenticated integration test observed that the dashboard commands shared one snapshot transaction. I checked OpenAPI and the prior operation contracts, and verified that Graphify indexed the report.

### What I corrected and how

The first mounted test returned 404 because the dashboard route had not been wired. I reran it after Hermes mounted the handler, then independently checked the report through the built API. The first request used the existing role grants.

## FM-021 — React session and role navigation

### Prompt

> Implement the React session bootstrap and role-aware navigation per /home/radical/.local/state/fleet-maintenance/FM-021-context.md. Verify HttpOnly cookie rehydration, unauthorized route fallback, and the manager overdue badge, then commit locally.

### What I got

Hermes added sign-in, cookie-based session restoration, sign-out, and role-aware navigation. I exercised the built React shell in Chrome with real manager and technician sessions against the restricted MongoDB runtime role. I verified invalid credentials, password field clearing, reload, sign-out failure and retry, revocation on focus, a technician's direct link to manager alerts, and the absence of manager data requests after technician sign-in. The manager badge showed three alerts with a page size of one and recovered after a simulated outage. I inspected the desktop sign-in and manager views and the technician view at 360 pixels.

The clean snapshot passed the locked install, lint, typecheck, build, four smoke tests, and all 43 MongoDB checks with the authenticated fixture. The OpenAPI and database role contracts stayed intact. I verified that Graphify indexed the browser session and shell modules.

### What I corrected and how

The first clean build found TypeScript extensions in Vite imports. Hermes switched to extensionless imports, then corrected the development smoke test to follow the session module while the production test still checked the bundle. My first badge check read the parent link's joined text and missed the count. I switched it to the badge's accessibility label and reran Chrome. Hermes also added the count to the alert link's accessible name.

## FM-022 — Manager vehicle workflows

### Prompt

> Connect the manager vehicle workflows as a React vertical slice per /home/radical/.local/state/fleet-maintenance/FM-022-context.md. Verify cursor pagination, archived history, and mixed CSV results in Chrome, then commit locally.

### What I got

Hermes connected the manager's fleet list, vehicle forms, archive and restore actions, service history, and CSV import to the existing APIs. Through the built application in Chrome, I crossed the 25-row fleet page boundary, visited vehicle details directly, checked history after archive, and confirmed restore. I created a vehicle, verified the server rejected a lower odometer without clearing the draft, then saved a higher reading. A raw CSV upload returned one updated, one unchanged, and one rejected row. I verified the persisted mileage, the 360 px layout, and technician fallback from a manager deep link without fleet requests.

Hermes separately verified pagination of 26 history records and the duplicate-registration error in Chrome. I ran the locked install, lint, typecheck, build, four HTTP smoke tests, and all 43 MongoDB checks with the restricted runtime fixture. The OpenAPI contract stayed byte-for-byte intact, and I refreshed Graphify locally.

### What I corrected and how

I adjusted the browser check to use the editor already visible on the detail page. I also reloaded the active list on page one after archiving, so pagination could not hide the archived row and make the test pass by accident. Hermes hit HTTP 429 after its browser checks and before committing. I matched the staged source to my passing snapshot, finished the assignment docs, and made the local commit.

## FM-023A — Scoped timeline API

### Prompt

> Expose a role-scoped timeline and transactional append-only notes per /home/radical/.local/state/fleet-maintenance/FM-023A-context.md. Verify sequence pagination, concurrent writes, unassignment, and rollback, then commit locally.

### What I got

Hermes added sequence-paged service history and append-only notes for managers and assigned technicians. I tested the built API with the restricted MongoDB role. An archived vehicle kept its history, unassigned technicians received 404, and concurrent notes received distinct sequences. I verified that pagination preserved a gap from a description edit. A 2,000-code-point note passed even with escaped Unicode, while invalid UTF-8 and overlong notes were rejected. Forcing the audit insert to fail rolled back the service version and timestamp. Unassignment stopped the technician from reading or appending afterward.

Hermes's mounted race test also held a note request after its authorization read. Unassignment committed first, and the transaction retry rejected the stale request. I repeated the locked install, lint, typecheck, build, four smoke tests, and all 46 MongoDB checks with the authenticated fixture. I verified both OpenAPI additions and the existing contracts, and checked that Graphify indexed the timeline service.

### What I corrected and how

The first focused test returned 404 before the timeline route was mounted. The first clean run then found an unused field in a legacy-record test fixture. Hermes changed the fixture to project out that field at the database, and I reran the clean snapshot. I also narrowed my cache-header assertion to the supported endpoints after checking that an unsupported note edit returns the standard route-level 404.

## FM-023 — Service work queue

### Prompt

> Build the React service queue with URL-backed filters and role-scoped lifecycle controls per /home/radical/.local/state/fleet-maintenance/FM-023-context.md. Wire assignments and append-only timeline, verify both roles in Chrome, then commit locally.

### Review prompts

> Fix the service queue’s URL and navigation consistency before committing. Restore the selected technician after reload or directory paging, cap Next at the API’s page 1000, and prevent mutation callbacks after navigation aborts their response body.

> Fix async form mutation teardown before committing. I reproduced a 200 booking that never refreshed because React clears event.currentTarget after dispatch. Capture the form synchronously in booking and completion, and clear the mounted form’s busy state after navigation aborts its write.

### Hermes implementation

Hermes connected the manager and technician service queues to the existing APIs. Filters, page, and the selected record stay in the role-specific hash. Managers create, assign, and book; assigned technicians edit, start, and complete. Both roles read the sequence timeline and append notes. A confirmed write refreshes the queue; an aborted response body does not, and a still-mounted form clears its busy state. Booking and completion capture the form before the request returns.

Chrome checked both roles, including cross-vehicle technician scope, deep-link reload, back, the page 1000 cap, a restored technician filter, booking refresh, start, completion, notes, and the 360 px layout. Technicians did not call the vehicle or dashboard endpoints. The locked install, lint, typecheck, build, four smoke tests, and all 46 MongoDB checks passed with the authenticated fixture. OpenAPI was unchanged. Graphify 0.9.54 refreshed the local AST graph to 797 nodes, 1523 edges, and 51 communities. Independent review is separate.

### What I got

Hermes connected the manager and technician queues to the existing Express routes. In Chrome with the restricted MongoDB runtime role, I opened work on two vehicles through the same technician queue and confirmed that unassigned work stayed out of the results. I verified server-side search, numbered pages, back and reload, and the selected technician after reload. As manager, I created a record and added and removed an assignment, then booked another record. As technician, I changed its description, started it, and completed it. I checked the stored completion, odometer and three lifecycle events. I also appended a note, read it as the assigned technician, and checked the layout at 360 pixels.

I ran the locked install, lint, typecheck, build, four smoke tests, and all 46 MongoDB checks from a clean snapshot with the authenticated fixture. I matched the source to the reviewed tree, verified that the OpenAPI contract and lockfile matched the baseline byte for byte, and confirmed that Graphify 0.9.54 indexed the queue source after the local refresh.

### What I corrected and how

My first Chrome check selected a hidden status filter option. After I scoped the check to rendered content, I reproduced a successful booking response that never refreshed the screen. I traced it to the asynchronous form callback reading React's cleared currentTarget. Hermes captured the form while the handler was running and made the matching completion repair. I also asked Hermes to restore the technician filter from the hash, stop pagination at the API limit, and settle the form state when navigation aborts a write.

## FM-024 — Dashboard, alerts, and history download

### Prompt

> Connect the manager reporting UI per /home/radical/.local/state/fleet-maintenance/FM-024-context.md. Verify the accessible eight-week chart, paginated alert dismissal with badge refresh, and streamed CSV download in Chrome, then commit locally.

### Review prompts

> Reconcile alert pagination from the refreshed server result after dismissal. Keep the page if it still has rows, and after 204 or stale 404 move an empty out-of-range page to the last populated page while preserving the announcement and badge refresh.

### Hermes implementation

Hermes mounted the manager dashboard and alerts on the existing hash routes and linked service-history export from the dashboard. The chart repeats the server's eight UTC weeks beside an equivalent table, including an all-zero week and the current partial week. Dismissal reloads the current alert page and the badge. The page stays when that result still has rows. An empty out-of-range page moves to the last populated page, and the status announcement remains. A technician hash falls back without calling the manager endpoints.

Chrome checked both roles, the zero and nonzero charts, a page that still had rows, last-row dismissal, a stale 404 on an empty out-of-range page, the badge against the overdue-vehicle metric, the streamed CSV filename and header, and the 360 px layout. The locked install, lint, typecheck, build, four smoke tests, and all 46 MongoDB checks passed with the authenticated fixture. OpenAPI was unchanged. Graphify 0.9.54 refreshed the local AST graph to 834 nodes, 1614 edges, and 58 communities at 2026-12-09T18:28:35Z. Independent review is separate.

### What I got

Hermes connected the manager dashboard, alerts and CSV download. In Chrome against the restricted MongoDB runtime role, I checked four headline counts, an eight-row weekly table with real and all-zero data, and the second page of 26 technicians. I dismissed the only alert on page two and saw the badge fall from 26 to 25 while the dashboard still counted 26 overdue vehicles. I verified a later cycle raised a fresh alert. When another manager action made that alert ineligible, I confirmed the 404 refreshed the list and returned to the last populated page. I also created an alert during a dismissal and verified the page stayed open. The native download produced `service-history.csv` with the expected header and 28 data rows. Technician visits to manager URLs returned to assigned work without loading reports. Both manager screens fit at 360 pixels.

I repeated the locked install, lint, typecheck, build, four smoke tests and all 46 MongoDB checks with the authenticated fixture. The first baseline run timed out during a CSV upload test. The full suite passed against the final snapshot, which matched the committed source. I also verified the unchanged OpenAPI and lockfile and checked that Graphify indexed the reporting modules.

### What I corrected and how

My first CSV assertion missed the endpoint's quotes around text fields. I matched the documented CSV format and verified the file from Chrome. I also found that dismissal moved back based on the old page contents. I asked Hermes to use the refreshed server page after a 204 or a stale 404, then verified both cases and confirmed that concurrent arrivals preserve a still-populated page.

## FM-025 — Demo seed and browser evidence

### Prompt

> Add an idempotent demo seed and isolated Playwright journeys per /home/radical/.local/state/fleet-maintenance/FM-025-context.md. Verify both roles on a disposable MongoDB replica set, map evidence to all ten README goals, then commit locally.

### Review prompts

> Fix demo history referential consistency. A fresh seed failed because event IDs use record suffix plus sequence and collide across records. Encode the pair without collisions, and ensure completed records have ordered lifecycle events and each vehicle odometer matches its latest reading.

> Harden demo seed target validation at the write boundary. Reject a non-demo database from the exported seed function, fail closed on reserved record IDs with mismatched vehicles, and sanitize MongoClient constructor failures so malformed URIs cannot reach stderr.

### What I got

Hermes drafted the seed command and focused seed tests. Grok 4.7 reached the xAI spending limit before Hermes added the browser journeys or committed the increment. The FM-024 baseline passed four smoke tests and 46 MongoDB checks.

### What I corrected and how

I identified overlapping timeline event IDs and asked Hermes to encode the record and sequence independently. Hermes also added target and collision checks. I traced the first CLI failure to a TypeScript parameter property before the command reached the database. The clean build reproduced the same problem under the repository's erasable syntax setting. I changed only that syntax in a disposable snapshot. That build and the independent seed checks passed, including atomic conflict handling and preserving exercised data on reruns. Those changes were pending when Grok reached its spending limit.

### Review prompts

> Resume FM-025 from the saved worktree and checkpoint. Fix the seed CLI’s strip-only TypeScript error, complete the isolated Playwright journeys and ten-goal evidence, then verify and commit locally.

> Make the ten-goal Playwright journey deterministic at the app boundary. Use the existing injected overdue clock and targeted reconciliation to prove the later cycle after a valid completion, and verify navigation, form entry points, and asynchronous assertions against the rendered UI.

> Scope browser assertions to the relevant form or record detail. The clean lint run flagged browser globals in the Node test, and unscoped status locators match several queue rows. Use lint-safe viewport evaluation and web-first assertions against the selected record.

> Refresh the technician queue after the manager booking commits. The independent run timed out on the assigned record because clicking the current hash can leave the same cached list mounted. Reload the technician page and await the scoped record before starting work.

### Hermes implementation

Hermes replaced the seed command's parameter property with an ordinary field so Node's strip-only loader and the erasable TypeScript build can run it. The seed still refuses a non-demo database, preserves exercised rows, and encodes event ids without collisions. The Playwright journey signs in both roles against a fresh owned database, injects one overdue clock, and reconciles only the completed vehicle at that clock. Form and status assertions stay on the open form or selected record. After booking commits, the technician page reloads and waits for that record before start.

Chrome checked login and reload, role fallback, vehicle create/edit/archive/restore, description edit, assignment changes, server filters and page 2, book/start/complete with both baselines, mixed CSV import, the streamed download, the eight-week table, a note with no edit control, dismissal, and the later alert cycle. The locked lint, typecheck, build, four smoke tests, and all 50 MongoDB checks passed with the authenticated fixture. OpenAPI was unchanged. Graphify 0.9.54 refreshed the local AST graph to 895 nodes, 1722 edges, and 62 communities at 2026-12-09T19:51:09Z. Independent review is separate.

### Independent verification

I seeded two separately migrated databases with the same UTC anchor and compared the stored fixture data with password hashes excluded. I verified both role passwords, concurrent first seeds and repeats, ordered completed-service events, and agreement between each vehicle's current and latest logged odometer. I removed an assignment and edited a record before reseeding. Both changes persisted. Identity and vehicle-link conflicts left each database unchanged, and the CLI rejected a non-demo target and missing or malformed inputs.

I ran the committed Playwright journey from a clean snapshot in Chrome against the restricted MongoDB runtime role. The manager and technician followed their own logged-in flows and I matched the checks to the ten assignment goals. The test advanced the existing overdue clock past the new interval and grace period and used the real reconciliation path to verify alert recurrence.

The final snapshot passed a locked install, lint, typecheck, build, four HTTP smoke tests, all 50 MongoDB tests and the browser journey. I verified that only the Playwright dev dependency and its core package were added to the locked dependency graph. The OpenAPI contract matched the FM-024 baseline. Graphify 0.9.54 indexed the seed and browser sources after the local refresh.

### Browser corrections

My first clean lint run found browser globals in the Node test. The initial Chrome run also showed that a fresh assignment was absent from an already-open technician queue. I asked Hermes to use lint-safe browser evaluation, scope each assertion to the active form or record, and explicitly reload the technician after booking. The revised run verified the assignment before starting work and completed the full workflow.

## FM-026 — Readiness and correlated logs

### Prompt

> Add bounded database readiness and request correlation per /home/radical/.local/state/fleet-maintenance/FM-026-context.md. Verify liveness during a MongoDB outage, sanitized structured logs, and request IDs across API responses, then commit locally.

### Review prompts

> Tie readiness cancellation to ServerResponse close. IncomingMessage close can mean the request was fully read. Keep the probe active until the deadline or response disconnect, and verify that a completed request body still receives its readiness result.

> Correct request log severity based on evidence from the Chrome regression. Log an early client close without a sent 5xx at info, keep sent 5xx at error, and verify one correlated record per request before amending the local FM-026 commit.

### Hermes implementation

Hermes added public `GET` and `HEAD /api/v1/ready` beside liveness. The probe uses the existing runtime database and a read-only primary ping. Driver 7.10 command options accept `AbortSignal`, not `maxTimeMS`, so the 1500 ms deadline races that signal. Cancellation follows `ServerResponse` close before the response finishes. A fully read request body no longer cancels the probe. Missing configuration, timeout, and probe errors share one `NOT_READY` problem. API responses carry a server-generated `X-Request-ID` and ignore a client value. A sent 5xx is one `error` record. An early client close without a sent 5xx is one `info` record. Unexpected errors use `INTERNAL_ERROR` and do not echo the thrown message.

A completed request body still received `{ "status": "ready" }` after the incoming message closed. A stalled disposable listener returned `NOT_READY` in about 1.5 seconds while `/api/v1/health` stayed `ok`. The restricted `fleetRuntime` role answered the primary ping on a disposable database. Request IDs differed across health, readiness, HEAD, and the API 404, and the client-supplied ID was ignored. The failure and disconnect records contained the request ID and static route template, not the thrown URI or query. A sent 500 stayed one `error` record. A client close before headers, and a close after a sent 200, each stayed one `info` record. Lint passed. Graphify 0.9.54 refreshed the local AST graph to 931 nodes, 1785 edges, and 63 communities. Independent review is separate.

### Independent verification

I used the provisioned MongoDB runtime role through a loopback proxy. I confirmed the configured app reported ready, then withheld MongoDB traffic. A connected probe failed immediately and a cold probe returned 503 at the 1.5-second deadline. Liveness stayed at 200, and readiness recovered on the same listener once I restored traffic. A simulated MongoDB reply after the deadline stayed a 503 with one log. I checked bodyless HEAD responses and unique server IDs on success, invalid query, API 404 and readiness failures. The 503 log matched its response ID and excluded the test markers in request data and MongoDB configuration. A client disconnect cancelled the probe and produced one structured log.

I ran a locked install, lint, typecheck, build, four smoke checks, 55 MongoDB tests with the authenticated fixture, and the existing Playwright journey. I verified that the OpenAPI additions preserved the prior response contracts and that the lockfile was unchanged. Graphify 0.9.54 indexed readiness and request correlation after the local refresh.

### What I corrected and how

I asked Hermes to use the response close event to cancel readiness. The incoming request close event also fires when Node finishes reading a request, so it can cancel a valid probe. The mounted regression verified that a fully consumed request still receives its readiness response. My independent disconnect fixture initially failed at app startup because it lacked the collection method used by the auth router. I supplied that method and reran the check. The Chrome regression exposed ordinary browser navigation logging at error severity. I asked Hermes to record those closes at info and reserve error for a sent 5xx. I checked both levels in the final regression.

## FM-027 — Read-path baselines

### Prompt

> Benchmark the authenticated service-list and dashboard read paths with k6 per /home/radical/.local/state/fleet-maintenance/FM-027-context.md. Capture per-workload p95, failure rate, and MongoDB execution plans at 1× and 100×, then commit the local baseline.

### Review prompts

> Finish FM-027 from the saved benchmark draft. Bound the 100× dashboard failure sample and executionStats, preserve successful latency separately from failure time, and make workload selection and caps effective before documenting and committing the observed baseline.

> Isolate the k6 subprocess environment. Pass only its local benchmark inputs and required process settings so inherited K6 options or output exporters cannot override workload caps or send metrics elsewhere.

> Fix benchmark evidence fidelity. k6 2.0.0 rejects --no-summary. Preserve BSON ObjectIds in captured commands for executionStats and read lookup counters from the stage envelope so the plans reflect the actual scoped aggregation.

> Remove the prefix-wide database cleanup before running the benchmark again. Verify the exact fresh database is empty before setup, clean only resources owned by this invocation even if setup fails, and enforce unique scales plus a one-or-two-pass cap.

> Finish the benchmark fixture ownership guard. Mark the verified fresh database as owned before migration can partially write, and enforce the loopback origin in the k6 entry point. Verify the two guards and amend FM-027 locally.

### Hermes implementation

Hermes added `apps/api/perf/run.mjs` and a capped k6 workload. The child process receives only the benchmark inputs, `PATH`, a scratch `HOME`, and `K6_NO_USAGE_REPORT`. Inherited `K6_ITERATIONS=9999`, `K6_VUS=50`, and `K6_OUT=cloud` did not change the 50-sample runs. The runner marks a verified empty database as owned before migration, then drops only that database, role, and user. k6 rejects any origin other than `http://127.0.0.1` with a numeric port.

On 2026-12-10 the 1× list p95 was 13 ms in both passes and the dashboard p95 was 146 ms and 160 ms, all HTTP 200. At 100× the list p95 was 641 ms and 697 ms. Both diagnostic dashboard requests succeeded. Their sample median was 10,562 ms. The list plan collection-scans 102,000 documents and sorts. The 100× technician-lookup explain exceeded 8 seconds and is missing. That points to FM-028, not a cache. Graphify 0.9.54 refreshed the local AST graph to 980 nodes, 1876 edges, and 63 communities.

### Independent verification

I reran the same 1× and 100× matrix against the restricted MongoDB role. The list p95 was 13–16 ms at 1× and 642–694 ms at 100×. The 1× dashboard p95 was 136–149 ms. Both 100× dashboard requests returned 200, with a median of 28.2 seconds across that pair. The two-request runs show substantial variation and are too small to establish a dashboard p95. I reproduced the list collection scan and blocking sort and the missing 100× technician lookup plan under the eight-second explain limit.

The clean snapshot passed the locked install, lint, typecheck, build, four smoke tests, 55 MongoDB tests, and the Playwright journey. After the final guard changes, I reran lint, proved that an interrupted migration drops only its own partial database, verified that the k6 workload rejects an alternate origin, and completed eight measured 1× requests with the guarded source. I verified that the application, API contract, and lockfile matched the FM-026 baseline.

### What I corrected and how

The first gateway run ended with a benchmark still sampling and no commit. After resuming, I verified that k6 2.0.0 rejects the draft flag, then asked Hermes to preserve BSON values in captured commands and read lookup counters from the enclosing stages. I also found that an early draft deleted one synthetic benchmark database left by the earlier run. Hermes removed the prefix-wide cleanup. I verified that a separately owned benchmark database survives a later failed run while that run cleans its own incomplete setup.

## FM-028 — Technician assignment rollup

### Prompt

> Tune the measured dashboard assignment rollup per /home/radical/.local/state/fleet-maintenance/FM-028-context.md. Compare executionStats and the 1×/100× k6 baseline while preserving snapshot, role scope and pagination, then commit locally.

### Review prompts

> Replace the in-Node ranking draft with bounded MongoDB pagination inside the existing snapshot. Compare the technician-rooted equality lookup against the baseline or another bounded shape, and keep the baseline if executionStats and latency do not justify the change.

> Reject array-based rollups: consecutive equality lookups can hit MongoDB's per-lookup memory limit for a heavily assigned technician. Verify a coalesced $lookup/$unwind plus $group with bounded facets, or retain the baseline, and describe index use from executionStats.

### Hermes implementation

Hermes streams each technician's assignments through a coalesced lookup and unwind, probes the service record by `_id`, then groups, sorts, and limits the page in the snapshot. The array form was faster but can buffer every assignment for one technician. `$unionWith` cannot run in that transaction. No index or grant was added.

At 100× the coalesced assignment lookup's `executionStats` name `assignments_technician_record` (127,001 keys and documents) and the service-record probe names `_id_` (102,000 keys and documents). The users cursor is still a collection scan. That page took 4,487 ms against 8,713 ms for the pipeline lookup, and the pages matched, including a zero-count technician and a dangling assignment. The k6 anchor was `2026-12-10T08:14:59.438Z`. Dashboard p50/p95 was 69/86 ms and 68/85 ms at 1×, all HTTP 200. The two 100× diagnostic requests were HTTP 200, with p50 5,593 ms and p95 5,623 ms. That pair is still too small for a stable p95. The executed users stages are a collection scan, two lookups, group, sort, and facet. Graphify 0.9.54 refreshed the local AST graph to 989 nodes, 1,885 edges, and 67 communities.

### Independent verification

I reran the 1× and 100× workloads from the exact committed source with the restricted MongoDB role. Dashboard p95 was 85 ms and 80 ms at 1×, compared with my FM-027 range of 136–149 ms. Both 100× dashboard requests returned HTTP 200, with a 5.57-second median. The earlier pair had a 28.2-second median and the worker's baseline pair had a 10.6-second median. These small samples establish local observations. The 100× users plan completed inside the eight-second cap. I captured the actual dashboard command and verified on a separate 100× fixture that its assignment lookup included the unwind and that both lookups used the reported indexes. The 100× service list still examined all 102,000 rows and used a blocking sort.

The snapshot passed the locked install, lint, typecheck, build, four smoke tests, 55 MongoDB tests, and the Playwright journey for both roles. I compared the complete baseline and tuned responses on the same MongoDB fixture for pages one, two, and a page beyond the end. The responses matched with shared assignments, missing service records, non-technician or missing users, a zero-count technician, and tied counts. Graphify 0.9.54 re-extracted the local code graph and confirmed that the reviewed source had the same topology as the worker's refresh.

### What I corrected and how

I found that the first draft fetched and ranked the entire technician population in Node. I asked Hermes to keep ranking and pagination in MongoDB. The second draft did that but accumulated all of a technician's assignments and record documents in lookup arrays. I asked Hermes to test a coalesced unwind so MongoDB could stream the assignments at high fan-out. Hermes measured the coalesced form against the original, then kept it after it returned matching pages and improved the bounded local benchmark.

## FM-031 — Local release rehearsal

### Prompt

> Prepare FM-031 from 77e7988. Rehearse migration, least-privilege runtime access, idempotent demo seeding, and both-role smoke against a disposable local replica set, then update the submission draft and release docs with verified evidence. Preserve the application and leave live fields pending until hosting is authorized and observed.

### Review prompts

> Use the FM-031 context at /home/radical/.local/state/fleet-maintenance/FM-031-context.md and its authenticated loopback fixture via FM-031-auth-test.env in the same directory. Codex owns those MongoDB processes, so clean up only your disposable database resources.

> For the Atlas Free deployment recipe, map the existing runtime grants through Atlas custom database roles. Atlas rolls back roles created with database commands, so distinguish hosted provisioning from the local provisioning rehearsal.

### Hermes implementation

Hermes did not change application behavior. From `77e7988`, `npm ci` and `npm run smoke` passed four checks. A disposable `fleet_demo_<32 hex>` database on the authenticated loopback fixture, MongoDB 8.0.38, was empty before it was marked owned. Migration, a repeated self-managed `db:provision-role`, and one runtime user limited to `fleetRuntime` completed. That user could find `users`. Dropping the database, updating `serviceEvents`, inserting a user, and dropping `serviceEvents` each returned MongoDB code 13. Two demo seeds left 2 users and 3 vehicles, and the manager password hash did not change. The built API on that runtime connection returned health 200, both role sign-ins, manager vehicles and dashboard 200, technician vehicles 403, and the technician service list 200. Cleanup dropped only that database, its users, and its roles. The Playwright journey then passed. No password, connection string, or fixture was written to Git.

The release notes map those same grants to Atlas `FIND`, `INSERT`, `UPDATE`, and `REMOVE` actions on one demo database. They tell the operator not to run `db:provision-role` against Atlas, because Atlas rolls back `createRole` and `updateRole`. The public repository URL, live URL, hosted role, hosted seed, and demo passwords remain pending.

### Review prompts

> Deploy the FM-031 build to the verified Oracle VM per the updated release context. Use a private authenticated MongoDB replica set, keep React and Express same-origin, and verify readiness and both seed roles. Report the HTTPS ingress prerequisite if public access requires a tailnet policy or DNS change.

> The app container sees MongoDB at 127.0.0.1 and returns readiness 503. Set its runtime URI to the Compose mongo service and the runtime user's authSource, then recheck primary readiness before enabling public HTTPS.

> Finalize the Oracle release documents using the verified public HTTPS origin and the completed live role smoke. Write only the two synthetic login passwords into SUBMISSION.md, keep infrastructure credentials private, and leave GitHub visibility changes to Codex.

### What changed

Hermes deployed the current snapshot on the Oracle VM without changing application code or existing listeners. MongoDB 8.0.38 is a private authenticated replica set. The app uses `mongo:27017` and `authSource=fleet_demo`. Express and the React build share `https://undergod.taile60cea.ts.net:8443`. Funnel was already allowed, so no tailnet policy or DNS change was required. Public readiness returned ready. Both seeded roles signed in through that origin. Only those two login passwords were written into `SUBMISSION.md`. Infrastructure credentials stayed on the VM. Git was not pushed.

### Independent verification and correction

I ran lint, typecheck, build, four smoke tests, 55 MongoDB tests, and the both-role Playwright journey against a clean Git snapshot. The first run shared the working directory with a dependency install and lost a MongoDB module during one integration test. The isolated run passed.

I found that the app container's initial MongoDB URI pointed at its own loopback interface. Hermes corrected the URI to use the Compose MongoDB service and the runtime account's authentication database. I independently verified the public readiness endpoint, secure session cookies, manager dashboard access, technician vehicle denial, and one complete service lifecycle. I archived the smoke-test vehicle afterward. An initial HTTPS connection timed out. The successful readiness response took about 1.5 seconds.

## Split hosting — Vercel, Oracle, and Atlas

### Prompt

> Prepare parallel no-Docker hosting per /home/radical/.local/state/fleet-maintenance/split-hosting-context.md. Add a Vercel same-origin API rewrite, isolated Oracle systemd deployment and Atlas least-privilege provisioning steps. Verify the local build and leave the current demo untouched.

### Hermes implementation

Hermes added `vercel.json`, `deploy/split/fleet-api.service`, and `deploy/split/README.md`. The rewrite sends `/api/v1/:path*` to Funnel port 10000, which was allowed and unused. The live demo remains on port 8443. The systemd unit uses account `fleet-split`, directory `/opt/fleet-split`, and `127.0.0.1:3011`. Atlas steps require a fresh database, the custom `fleetRuntime` role, a separate migration principal, and allowlist `84.235.252.145/32`. No provider was logged into, no unit was installed, and Funnel was not changed. `node --test scripts/split-hosting.test.mjs` and `npm run build` passed. Graphify 0.9.54 refreshed the local AST graph to 1,016 nodes, 1,911 edges, and 77 communities.

## PostgreSQL and Prisma

### Prompt

> Replace the Atlas plan with PostgreSQL and Prisma ORM per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Start with relational constraints, a Prisma Migrate baseline and an ordered API parity plan. Record the SQL familiarity rationale and verify locally without touching the live demo.

### Review prompt

> Use the native PostgreSQL 16 loopback fixture via /home/radical/.local/state/fleet-maintenance/postgresql-prisma-fixture.env. Verify Prisma migrate deploy and a repeat against its disposable database. Codex owns the server; leave it running and keep its URI out of Git and output.

### Hermes implementation

The maintainer knows SQL better than MongoDB and needs to maintain the schema directly, so Atlas is no longer the planned database. Prisma 7.10.1 and `@prisma/client` 7.10.1 are pinned. The baseline keeps 24-hex public ids, UTC timestamps, safe-integer bounds, one active preventive record, and append-only grants. `prisma migrate deploy` applied that baseline to the disposable loopback fixture, and the repeat reported no pending migrations. The server was left running. The live demo was not changed, and the fixture URI was not written to Git. Graphify 0.9.54 refreshed the local AST graph to 1,031 nodes, 1,926 edges, and 74 communities. The SQL migration was not parsed because the SQL grammar package is not installed.

### Completion prompt

> Complete the PostgreSQL and Prisma foundation described in /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Verify the schema and repeatable migrations against the isolated local PostgreSQL fixture, update the exact AI prompt log and project docs, then commit this scoped increment locally. Leave the existing MongoDB demo and public deployment untouched.

### Hermes implementation

The first baseline commit left the stored email length, label text, due-write fence, preventive cycle length, and event technician reference short of the OpenAPI and MongoDB invariants. A second migration adds those checks and the technician foreign key. `@prisma/adapter-pg` 7.10.1 and `pg` 8.23.1 are pinned and not imported. `prisma validate` passed. `prisma migrate deploy` applied `20261210184500_foundation_checks`, and the repeat reported no pending migrations. Both migration names are recorded as finished. The runtime role still has no update or delete grant on timeline or mileage tables. The public demo was not changed, and the fixture URI was not written to Git. Graphify 0.9.54 refreshed the local AST graph to 1,039 nodes, 1,934 edges, and 76 communities. The SQL migrations were not parsed because the SQL grammar package is not installed.

### Auth prompt

> Implement the PostgreSQL/Prisma auth slice from /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md: add Prisma-backed user and session access while preserving the 24-hex IDs, cookies, CSRF checks, revocation, and existing API responses. Keep other features and the live MongoDB demo unchanged, verify auth against the PostgreSQL fixture, update the prompt log, and commit locally.

### Hermes implementation

Login, session lookup, and logout go through an account store. The MongoDB implementation is the default, and `createAuthRuntime` does not read a PostgreSQL URL. The Prisma store is used only when a caller passes it. It keeps 24-hex ids, the same cookie, CSRF header, and problem responses. The first write stored the session expiry 5.5 hours early because the host time zone was applied to a naive timestamp. The pool now sets `TimeZone=UTC`. The fixture test then signed in both roles, rejected a forged origin, revoked one of two sessions, left an expired session stored, and could not delete a user who still had a session. No fixture rows remained. Typecheck and the auth lint passed. Graphify 0.9.54 refreshed the local AST graph to 1,059 nodes, 1,974 edges, and 79 communities. The public demo was not changed.

### Vehicle prompt

> Migrate vehicle reads and writes plus odometer history to Prisma/PostgreSQL per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Preserve authorization, 24-hex IDs, pagination, archive behavior, monotonic concurrent odometer updates, and atomic reading history; keep the MongoDB demo live, test both stores, update the prompt log, and commit locally.

### Hermes implementation

Vehicle list, detail, create, edit, archive, and odometer history go through a fleet store. The MongoDB implementation remains the default and still calls the previous queries, including preventive due reconciliation. `createAuthRuntime` does not select the PostgreSQL store. The Prisma store locks the vehicle row and writes a higher reading with its history in one transaction. It does not create due records. The fixture test proved manager authorization, 24-hex ids, cursor pages, idempotent archive, a registration race, and concurrent increases that finished at 40. A missing actor rolled the vehicle and reading writes back. No fixture rows remained. No local MongoDB replica set was listening, so the existing MongoDB vehicle suite was not rerun. Graphify 0.9.54 refreshed the local AST graph to 1,086 nodes, 2,037 edges, and 77 communities. The public demo was not changed.

### Service prompt

> Migrate service-record storage, assignments, and timeline events to Prisma/PostgreSQL per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Preserve assignment scope, unique technician-record pairs, stable history pagination, and append-only event semantics. Keep lifecycle transitions and the live MongoDB demo unchanged; add focused PostgreSQL parity tests, update the prompt log, and commit locally.

### Hermes implementation

Manual service records, assignments, and timeline events go through a work store. The MongoDB implementation remains the default. `createAuthRuntime` does not select PostgreSQL. Booking, start, and completion still call the MongoDB lifecycle functions. The fixture test proved technician scope, one assignment pair under a concurrent assign, newest-first history, sequence cursors, and an unchanged created event after unassign and a note. A missing actor rolled the record and event back. A booking request still used the MongoDB path and returned 500. No fixture rows remained. Graphify 0.9.54 refreshed the local AST graph to 1,119 nodes, 2,092 edges, and 82 communities. The public demo was not changed.

### Lint fix

> Fix the lint error in apps/api/test/services-postgres.test.mjs by removing or using the unused other variable. Then rerun lint, typecheck, and the PostgreSQL service test against the local fixture. Update the prompt log with the result and amend the current commit. Keep this change scoped to the service-store increment.

The unused second-technician login was removed. That account is still inserted and used for the concurrent assignment. `npm run lint` and `npm run typecheck` passed. The PostgreSQL service test passed again. Booking still returned 500 because lifecycle remains on MongoDB.

### Lifecycle prompt

> Migrate service booking, start, completion, and due-cycle reconciliation to Prisma/PostgreSQL per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Preserve version checks, assignment authorization, monotonic odometers, atomic vehicle-baseline and timeline updates, and bounded retries for transaction conflicts. Keep MongoDB as the default, test both implementations, update the prompt log, and commit locally.

### Hermes implementation

Booking, start, completion, and due-cycle reconciliation go through the opt-in work and fleet stores. The MongoDB implementations remain the default, and `createAuthRuntime` does not select PostgreSQL. Each PostgreSQL write uses one transaction. A serialization failure, a deadlock, or either preventive unique index is retried at most three times outside the callback. The fixture test booked, started, and completed one record, rejected a repeated book, an unassigned start, a future completion, and both baseline regressions, and left the stored odometer unchanged on those rejections. Completion wrote the baseline and one service-completion reading together. Two concurrent due reconciliations created one cycle, and an increased reading created the mileage cycle in the same transaction. The retry helper stopped after three conflicts. No fixture rows remained. No local MongoDB replica set was listening, so the existing MongoDB suite was not rerun. `npm run lint` and `npm run typecheck` passed. Graphify 0.9.54 refreshed the local AST graph to 1,138 nodes, 2,130 edges, and 91 communities. The two SQL migrations were not parsed because `tree_sitter_sql` is not installed. The public demo was not changed.

### Read prompt

> Migrate service search, CSV export, alerts, and dashboard reads to Prisma/PostgreSQL per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Preserve role scope, substring search, stable pagination, CSV streaming, snapshot-consistent dashboard results, and alert dismissal semantics. Keep MongoDB as the default, test both paths on their database fixtures, update the prompt log, and commit locally.

### Hermes implementation

Search, CSV export, overdue alerts, dismissal, and dashboard reads go through an opt-in insight store. The MongoDB functions remain the default, and `createAuthRuntime` does not select PostgreSQL. Search escapes `%`, `_`, and `\` before a case-insensitive substring match. Null schedules sort last in either direction, and equal keys still break on descending id. CSV rows stream in id order from one repeatable-read transaction. Dashboard counts share that isolation too. A second dismissal returns success and keeps the first actor and time. The fixture test proved technician scope, a literal percent and underscore search, null-schedule order, CSV id order and formula quoting, one dismissal with an unchanged record, and a dashboard overdue count that still includes the dismissed alert. No fixture rows remained. `MONGODB_TEST_URI` was unset and no local MongoDB replica set was listening, so the existing MongoDB search, export, alert, and dashboard tests were not rerun. `npm run lint` and `npm run typecheck` passed. Graphify 0.9.54 refreshed the local AST graph to 1,169 nodes, 2,204 edges, and 82 communities. The two SQL migrations were not parsed because `tree_sitter_sql` is not installed. The public demo was not changed.

### Startup prompt

> Integrate PostgreSQL and Prisma into API startup per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Add explicit PostgreSQL migration, least-privilege runtime provisioning, and synthetic demo-seed commands; select PostgreSQL only when its configuration is explicit and preserve the MongoDB default. Verify the full API and browser suite against PostgreSQL, update the prompt log, and commit locally. Keep the public MongoDB demo unchanged.

### Hermes implementation

`npm start` and `npm run dev` open PostgreSQL only when `FLEET_STORE=postgresql` is set with `APP_ORIGIN` and `DATABASE_URL`. `createAuthRuntime` still ignores `DATABASE_URL`, so an inherited URL cannot switch the MongoDB path. The new commands are `db:migrate:pg`, `db:provision-role:pg`, and `db:seed-demo:pg`. They do not run at startup and do not print the URI or passwords. The login role `fleet_app` inherits `fleet_runtime` and is not a superuser. The seed refuses any database whose name is not `fleet_demo` or `fleet_demo_<suffix>`, and a second run preserves the password hashes. A disposable demo database received the migrations twice. Its runtime role could read users and could not update events or insert a user. Readiness returned ready. The browser journey signed in both roles, edited an assigned record, dismissed an alert, booked and completed service, created a vehicle, imported an odometer CSV, and downloaded history. The PostgreSQL auth, vehicle, service, and insight tests passed. No local MongoDB replica set was listening, so the MongoDB API suite was not rerun. `npm run lint` and `npm run typecheck` passed. Graphify 0.9.54 refreshed the local AST graph to 1,207 nodes, 2,305 edges, and 81 communities. The public demo was not changed.

### Rehearsal prompt

> Prepare the PostgreSQL cutover rehearsal per /home/radical/.local/state/fleet-maintenance/postgresql-prisma-context.md. Document and script a fresh PostgreSQL database setup, migration, least-privilege runtime role, seed, and rollback to MongoDB. Verify the complete API and browser suite on PostgreSQL and the MongoDB regression suite, report parity gaps, update the prompt log, and commit locally. Do not change production configuration or the live demo.

### Hermes implementation

`npm run db:rehearse:pg --workspace @fleet/api` creates only a loopback `fleet_demo_<32 hex>` database, applies the Prisma migrations twice, creates `fleet_app_<suffix>` with the `fleet_runtime` grants, and seeds synthetic identities. It prints the rollback steps and does not print the URI or passwords. `--drop` removes only that database and role. Unsetting `FLEET_STORE` leaves `createAuthRuntime` on the MongoDB path; a present `DATABASE_URL` does not select PostgreSQL. The PostgreSQL auth, vehicle, service, insight, startup, and browser checks passed. A disposable MongoDB 8.0.38 replica set passed 57 API checks, and the browser journey passed with the restricted runtime role. The gaps are dangling ids, session deletion, validator-style rollback probes, and the browser checks for notes, archive and restore, search filters, page 2, and the mobile viewport. `npm run lint` and `npm run typecheck` passed. Graphify 0.9.54 refreshed the local AST graph to 1,233 nodes, 2,366 edges, and 87 communities. The two SQL migrations were not parsed because `tree_sitter_sql` is not installed. Production configuration and the public demo were not changed.

### Release parity prompt

> Close the documented PostgreSQL browser parity gaps and prepare the release docs. Cover notes, unassignment, search filters, page two, archive and restore, mobile, and the next due alert on the native fixture. Refresh the AI prompt log, architecture, schema, decisions, plan, and Oracle/Vercel runbook. Review SUBMISSION.md against the live release. Commit locally and keep the current demo running. Use /home/radical/.local/state/fleet-maintenance/postgresql-release-parity-context.md.

### Hermes implementation

The PostgreSQL browser journey now covers notes, unassignment, search filters, page two, archive and restore, the mobile viewport, and the next due alert. The insight fixture uses its own database so a concurrent writer cannot change the technician total. `@prisma/client`, `@prisma/adapter-pg`, and `pg` are runtime dependencies. `npm run build` runs `prisma generate` before compiling. `npm ci --omit=dev` installed those packages but did not generate the client, so the import failed. Staging still uses a full install and build. The live URL returned ready. No Vercel project or hosted PostgreSQL account is connected. `npm run lint` and `npm run typecheck` passed. Graphify 0.9.54 refreshed the local AST graph to 1,246 nodes, 2,393 edges, and 92 communities. The two SQL migrations were not parsed because `tree_sitter_sql` is not installed. The public demo was not changed.

### Cleanup prompt

> Fix partial rehearsal cleanup in the same release preparation increment. If migration, role provisioning, or seeding fails before rehearse returns, clean up only the database and role created by that invocation. Verify cleanup with a failing seed and preserve unrelated fixture resources. Record the exact prompt and result.

### Hermes implementation

A failed seed now drops only the database and role that invocation created. An unrelated rehearsal-shaped database and role remained. The fixture database remained.

### Isolation prompt

> The clean PostgreSQL test files run together failed insights line 159 with a technician total of 3 instead of 2. Isolate the insights fixture database from concurrent test writers, verify the complete PostgreSQL test batch with default concurrency, and document that result in the exact prompt log.

### Hermes implementation

The insight test creates and drops its own database. The technician total is no longer read from the shared fixture. The PostgreSQL files passed together at the default test concurrency: 13 passed, 0 failed.

### Role prompt

> The rehearsal's generated role name must use create-only provisioning. The regular provisioning helper alters an existing role and the draft cleanup could drop it on a collision. Create and grant within one SQL transaction, track role ownership only after success, and preserve an existing role on collision. Record the exact prompt and verification.

### Hermes implementation

The rehearsal creates its role and grants in one transaction. Ownership is recorded only after commit. A colliding name left the existing role's password and grants unchanged, and the cleanup dropped only the new database.

### Lint prompt

> My clean snapshot flags unused ids and users in insights-postgres.test.mjs and browser globals in postgres-startup.test.mjs. Use the existing MongoDB browser test's lint-safe viewport pattern. Remove the prompt log's extra EOF blank line and rerun the final checks.

### Independent verification

The first clean checkout run exposed a shared dashboard fixture, and the insight test passed when run serially. The review of the follow-up patch also found unused test variables and browser globals. After Hermes fixed both issues, I ran a locked install, lint, build, and all 13 PostgreSQL tests at default concurrency. All passed, including the browser journey, failed-seed cleanup, role collision, and built server startup. The tested code and lockfile matched the committed version. The reviewer URL returned HTTP 200.

### Staging prompt

> Deploy commit 22ac093 to parallel PostgreSQL staging per /home/radical/.local/state/fleet-maintenance/postgresql-staging-context.md. Use native PostgreSQL and systemd on Oracle and the Vercel same-origin rewrite. Verify both roles, a service cycle and CSV, and record the staging evidence in the prompt log and project docs. Preserve the public reviewer URL and demo.

### Audit prompt

> Check the Prisma dependency audit before proposing cutover. npm reports GHSA-7589-6fvf-x4pw in effect via Prisma CLI, including the omit-dev graph. Verify whether the built server loads that dependency and record the evidence. Keep the reviewed staging application source stable and flag any required package fix for its own verified increment.

### Hermes implementation

Commit `22ac093` is running as `fleet-split-api.service` on `127.0.0.1:3011`. Native PostgreSQL 16.16 listens only on `127.0.0.1:5432`. Funnel port 10000 proxies that listener. Vercel project `fleet-maintenance-pg-staging` has no Git connection. Its stable origin is `https://fleet-maintenance-pg-staging.vercel.app`. Through that origin, readiness returned 200, both roles signed in, the session cookie had no Domain attribute, the manager vehicle list returned 200, the technician vehicle request returned 403, a disposable vehicle moved due to booked to in service to completed, and CSV import returned 1 updated and 1 rejected. The export included that registration. The reviewer URL `https://undergod.taile60cea.ts.net:8443/api/v1/ready` returned 200 before and after. `npm audit` reports GHSA-7589-6fvf-x4pw through `effect@3.20.0`, `@prisma/config@7.10.1`, and Prisma CLI `7.10.1`, including an `npm ci --omit=dev` graph. The built server import walk does not load those modules. No package or application source was changed. Cutover was not proposed.

### Independent staging verification

I checked the Vercel home page and readiness endpoint, then signed in and reloaded in Chrome as both roles. I independently exercised the full service lifecycle through the Vercel API and archived the synthetic vehicle afterward. The MongoDB reviewer readiness endpoint still returned HTTP 200.

### Advisory prompt

> Fix GHSA-7589-6fvf-x4pw in the Prisma dependency graph. Use a compatible patched Effect release and the narrowest package change, regenerate the lockfile, and verify clean npm audits, Prisma generation, migration, API, and browser parity on the native fixture. Check Neon migration and restricted-role compatibility, record evidence and exact prompt, and commit locally. Use /home/radical/.local/state/fleet-maintenance/postgresql-audit-release-context.md.

### Hermes implementation

Prisma `7.10.1` remains the latest stable 7 release and still declares `effect@3.20.0`. Prisma 8 is a release candidate, so it was not used. The root `overrides` entry forces only `@prisma/config` to `effect@3.22.1`, the first patched release. The lockfile change is that package's version, tarball, and integrity. `npm audit` reports no vulnerabilities. `npm ls effect` reports `effect@3.22.1 overridden`. Prisma Client generation succeeded. `prisma migrate deploy` ran twice on the native fixture and found nothing pending. Lint, typecheck, and build passed. The 13 PostgreSQL fixture tests passed together at the default concurrency, including the browser journey, restricted-role startup, and rehearsal cleanup. No Neon account is authenticated, so the migration was not applied to Neon. Neon documents that the owner has `CREATEROLE` through `neon_superuser`, that a SQL-created role does not inherit that membership, and that the pooled host does not keep session state. A Neon migration must use the owner on the direct TLS host. The runtime connection must be a separate `fleet_app` role on a direct TLS host because the pool sets `TimeZone=UTC`. Oracle staging remains commit `22ac093`. The reviewer demo was not changed.

### Neon cutover prompt

> Fix clean-checkout Prisma generation before typecheck. Deploy the audited PostgreSQL build with Neon Free using /home/radical/.local/state/fleet-maintenance/postgresql-neon-cutover-context.md. Verify the restricted Neon role and the Vercel browser and API flows, then update the required Markdown files, exact AI prompt log, and SUBMISSION.md with measured release evidence. Commit locally and preserve the existing reviewer demo.

### Hermes implementation

The API workspace typecheck script is now `prisma generate && tsc --noEmit`. A separate snapshot passed `npm ci`, lint, that typecheck, four smoke checks, and all 13 PostgreSQL fixture tests. `npm audit` reported no vulnerabilities. With `DATABASE_URL` unset, the MongoDB test glob loaded the PostgreSQL files and skipped the database tests; two assertions that do not connect still passed. The Neon owner applied both migrations on the direct host with `sslmode=verify-full`. A second deploy found nothing pending. The client used TLS 1.3 and an authorized certificate. `fleet_app` is not a member of `neon_superuser`. It could select users and received SQLSTATE `42501` for a user insert and for `serviceEvents` update and delete. The seed reused the existing staging reviewer passwords. Oracle kept the previous tree and environment, then restarted only `fleet-split-api.service`. The process URL user is `fleet_app` on a direct `ap-southeast-1.aws.neon.tech` host. The first local ready request after restart failed to connect; the next returned 200. The first observed public ready took 2.269 seconds, and a later one took 1.340 seconds. No idle Neon suspend was waited for, and the project suspend timeout is 0, so this is not a cold-wake measurement. Vercel home, CSS, and JavaScript returned 200. The HTML still referenced `index-BQbKRaqB.css` and `index-B2Rl_CSh.js`, so no new Vercel deployment was made. Through that origin, both roles signed in, the session cookie had no Domain attribute, reload kept the manager session, a technician vehicle request returned 403, search for Overdue due records returned one row, and the browser applied those filters. A disposable vehicle moved due to booked to in service to completed. CSV import returned 1 updated and 1 rejected, and the export included that registration. The vehicle was then archived. It was present on Neon and absent from the loopback database. `https://undergod.taile60cea.ts.net:8443/api/v1/ready` returned 200 before and after. GitHub Actions was not run.

### Independent release verification

I verified both npm audit modes reported zero vulnerabilities. The first clean checkout caught that typecheck needed Prisma Client generation. After Hermes fixed the typecheck command, a second locked install passed lint, typecheck, build, four smoke tests and all 13 PostgreSQL checks together. I verified the Oracle server's API package and lockfile matched that checkout. I confirmed the Neon runtime role uses TLS and has neither Neon admin membership nor permission to create users or edit service events. Both demo roles signed in and survived a reload in Chrome. My first CSV test read the counts from the wrong response field. I fixed the test to read the documented top-level counters and verified the live service cycle, CSV row results, and streamed export. The reviewer credentials matched the real seed, and the previous MongoDB demo returned HTTP 200.

## Interactive UI follow-ups

These prompts were given in the live Hermes session after the Neon cutover. They were not written here when the work was done. They are recorded now, verbatim, in the order they were sent. The outcomes are what that session committed and deployed. This is not a separate Codex review.

### Prompt

> now the ui looks very basic like and not good at all like the gaps are uneven, the ui is not responsive and the ui feels like ai like . i want you to use @url:`https://coss.com/ui` to redesign the ui of my complete website and also use @url:`https://github.com/nutlope/hallmark` as well to remove ai slop like things and also like see which features can be better designed and like fix my website to look professional aand clean . it lookss very basic currently

### Prompt

> allright i have submitted the url and github now

### Prompt

> its saying email or password is incorrect when i am trying to sign in

### Prompt

> ok first push now then instead of top navbar make the pages as tab layout with a sidebar and there are still some gap issues and all so fix that and add ssome loading skeleton and like little caching to make it more professional and think of more things like this that we can add

### Prompt

> see the text feels congested still now as well , use some ui skills from online or search online properly and improve the text ui to make it look professional. and then also the side bar looks very much ai like so use the component library i suggested for all the components and for coloring you can use blue shades of color, search online that which color is used for corporate or professsional apps and then do that and improve the ui much better and also like some pages feels little empty sometims . add charts and like think of more features we can add to further improve the app and overall user experience

### Prompt

> can you use tailwind as well why are we not using it

### Prompt

> signout page and other things are also overflowing and i told you to add different charts as well like pie chart and other graphs and all to make app look more professional , fix everything

### Prompt

> make the sidebar fixed its scrolling when i am scrolling tab view .

### Prompt

> improve this ui . use a timeline component and improve notes ui

### What was produced

The interface commits on `main` are `6aef7cf`, `b39717b`, `1b16b51`, `faf16ca`, `8728ea9`, `39bc6cd`, and `c5b7243`. Navigation is a navy sidebar of page links, pinned to the viewport on a wide screen and stacked above the page on a narrow one. Interactive blue is `#0f62fe`. Tailwind 4.3.5 is installed in the web workspace. The dashboard donut, line, and columns use only counts that page already loaded. The service timeline is a vertical rail with labeled rows. The note field is full width, with the character count and Add note under it. Those names were left as the tests use them. Each of those UI commits was deployed to `https://fleet-maintenance-pg-staging.vercel.app`. The prompt-log omission itself was not caught until the next message asked whether the prompts were being saved.


## Today’s Work

### Prompt

> Build Today's Work per /home/radical/.local/state/fleet-maintenance/todays-work-context.md. Add bounded, role-scoped manager and technician queues with UTC booking boundaries and links to service details. Preserve the submitted logins, verify the workflows locally, log this prompt, and commit the feature.

### Prompt

> Tighten the Today UI copy to a short UTC label and useful empty states. In PostgreSQL keep enum comparisons index-friendly so the existing preventive due partial index remains eligible. Bound the MongoDB unassigned lookup without materializing all assignments for each record. Record the exact follow-up in the log.

### Prompt

> Tie the technician Today widget to Queue's mutation revision as well as navigation, so completing a record in place refreshes today's rows without reloading. Verify that refresh alongside role scoping and detail links. Record the exact prompt.

### What was produced

Hermes drafted the endpoint and UI before Grok stopped with HTTP 402. The two follow-up prompts were queued. Codex took over implementation at the user's request. I repaired the PostgreSQL test fixture to respect its one-open-preventive-record constraint, corrected its imports and wired the PostgreSQL work store so deep links went through the real backend. I verified the indexed due predicate, role scope, UTC cutoffs, and the manager and technician browser flows. The technician widget now refreshes after an in-place service change.
