# Decisions

The decisions below follow the build in order. Decision 1 records the switch from MongoDB to PostgreSQL, and Decision 5 records the MongoDB image change after hosted CI.

## Decision 1 — MERN

- **Chose:** MongoDB, Express, React, and Node.js.
- **Rejected for this baseline:** Continuing to design against multiple storage/stack options.
- **Why:** The confirmed stack gives schema, transaction and deployment research one concrete target. FM-002 pinned the application toolchain; MongoDB and deployment topology are still proposals.
- **Later reversed:** PostgreSQL with Prisma replaced MongoDB for the reviewer deployment. I was more comfortable maintaining SQL, and foreign keys and unique constraints fit vehicles, service records, and technician assignments. Decisions 33–44 record the migration, parity checks, and cutover.

## Decision 2 — Preserve the supplied assignment baseline

- **Chose:** Import the eight assignment files unchanged in FM-000, then record workflow and design separately in FM-001.
- **Rejected:** Mix rewritten templates or tooling into the ZIP import.
- **Why:** The original brief is auditable against the archive and Git history shows the actual work sequence.

## Decision 3 — Project-local Graphify with manual AST refresh

- **Chose:** Version the Hermes project skill and references with explicit graph exclusions; refresh the local AST graph manually.
- **Rejected:** A profile-wide install, automatic Git hooks, and semantic or hosted indexing for this increment.
- **Why:** Reviewers can audit the integration without installing hooks, sharing repository data, or committing derived graph output.

## Decision 4 — TypeScript modular monolith with one production origin

- **Chose:** Separate React/Vite and Express workspaces in one codebase, with Express serving the compiled client and API from one origin and Vite proxying API calls locally.
- **Rejected:** Independent frontend and backend production origins or separate domain services for the first slice.
- **Why:** A single origin avoids cross-origin setup and keeps the same relative client URL in both modes. Workspace boundaries separate browser and server tooling. Domain modules can grow inside the API without separate deploys.

## Decision 5 — Pin the runtime and workspace install

- **Chose:** Node 24 LTS (`24.23.0`), npm `11.21.3`, exact engine checks, and one npm workspace lockfile installed with `npm ci`.
- **Rejected:** Floating Node/npm versions and per-app lockfiles.
- **Why:** The pinned runtime supports Vite 8 and Express 5; one root resolution makes scripted verification reproducible. Runtime upgrades require updating the pin and rerunning both workspace checks. See the [Node release schedule](https://nodejs.org/en/about/previous-releases), [Vite requirements](https://vite.dev/guide/), and [Express 5 migration guide](https://expressjs.com/en/guide/migrating-5/).
- **Later reversed:** The first database pin was the official MongoDB 8.0.34 image, verified on a native loopback replica set. Hosted run `47994084888` passed install, lint, typecheck, and HTTP smoke, then that image exited with `SERVER-121912` on a Linux 6.19+ kernel. The pin and test expectation moved to 8.0.38. Hosted run `47994877271` passed MongoDB startup, integration tests, and volume cleanup. The Oracle deployment uses that reversed pin.

## Decision 6 — Small, checked-in HTTP contract with route-local validation

- **Chose:** OpenAPI 3.1.1 JSON for implemented routes, Zod at the health route boundary, and RFC 9457 for validation errors and future protected-route errors.
- **Rejected:** A generator, global query parsing changes, or documenting hypothetical protected routes before their implementation.
- **Why:** The live smoke checks detect drift in the health operation without blocking new paths or methods. A fixed problem detail avoids echoing client input, and future clients can distinguish missing authentication (401) from insufficient permission (403).

## Decision 7 — Opaque sessions with server-side revocation

- **Chose:** Independent opaque cookies backed by a MongoDB digest record, an absolute lifetime, and current user lookup on every session read. Use a custom request header plus exact configured-origin checks for login and logout.
- **Rejected:** Self-contained bearer tokens, TTL as the expiry check, and trusting an origin derived from forwarded request headers.
- **Why:** The server can revoke a single session immediately and apply role changes without waiting for a token to expire. The fixed origin and disabled CORS keep the browser transport same-origin in development and production.

## Decision 8 — Explicit capabilities and normalized assignment scope

- **Chose:** Resolve the current principal from the session, list confirmed capabilities, and bind assigned service access to the technician's BSON ID. Keep separate list and exact-record assignment predicates.
- **Rejected:** Implicit manager wildcard, technician access from role alone, and treating an omitted record ID or scope as permission to broaden a lookup.
- **Why:** Direct reads and list totals must share the same visibility boundary. With normalized assignments, future writes must also coordinate with assignment edits on the same versioned service record; an isolated snapshot read cannot prevent a concurrent unassignment.

## Decision 9 — Archive vehicles without releasing their registration

- **Chose:** Store a nullable archive timestamp and enforce canonical registration uniqueness across all vehicles. Hide archived rows in the default list; keep them readable and editable by manager ID lookup.
- **Rejected:** Hard deletion or a partial unique index that allows another vehicle to reuse an archived registration.
- **Why:** The vehicle ID and its references stay intact. Restore cannot conflict with a registration reused while archived, and retries already in the requested state do not rewrite timestamps.

## Decision 10 — Conditional odometer update with transactional history

- **Chose:** Increase the stored BSON long only when it is less than the proposed reading, and append the manual reading in the same snapshot transaction. Rely on the Node driver's `withTransaction` retries. Equal readings write no history.
- **Rejected:** An in-callback retry loop, an unconditional snapshot write, and fabricating readings for vehicles created before the history collection existed.
- **Why:** The predicate decides the committed order. A failed history insert rolls the vehicle write back, and a retried callback must not duplicate work from inside one snapshot. The current snapshot stays authoritative when no reading was recorded.

## Decision 11 — Append-only timeline with a collection-scoped runtime role

- **Chose:** Require an active caller transaction for every timeline append, accept only a discriminated event union, and grant the runtime role exact collection actions with no inherited roles. A separate admin CLI provisions the role.
- **Rejected:** Allocating sequence with a count or maximum, allowing an inactive session to write, built-in database roles, and creating the role during application startup.
- **Why:** The future service mutation can append history in the same transaction that advances the record version. The database, not the absence of an HTTP route, denies update, delete, and drop. Atlas must apply the same action list through its own role UI or API.

## Decision 12 — Manual service creation before lifecycle rules

- **Chose:** Create a due record and its sequence-1 event in one caller transaction, and allow that create on an archived vehicle. Page history by descending record ID. Keep technician reads denied.
- **Rejected:** Inferring a service threshold, adding due dates or assignments, and using a count to choose the first timeline sequence.
- **Why:** Archive currently changes listing only, and no approved rule blocks a manual record. The transaction keeps the record and audit event together without mutating the vehicle. Transition and assignment rules stay deferred.

## Decision 13 — Serialize assignments and description edits on the service record

- **Chose:** Normalize technician membership with one unique pair, and advance the shared service record version in the same transaction as each membership change or description edit. Use the successful database write time for assignment and event timestamps.
- **Rejected:** Independent membership and description writes, request-start timestamps, and paging assignment IDs before verifying the joined record exists.
- **Why:** A stale edit must retry against current membership. Duplicate target-state requests produce no extra audit events, and missing joined records do not hide valid pages.

## Decision 14 — Explicit booking and start actions

- **Chose:** A manager can book only Due records; a currently assigned technician can start only scheduled Booked records. Booking keeps existing assignments and adds the selected technician when needed.
- **Rejected:** Generic status edits, manager start, and automatic rescheduling when the last technician is removed.
- **Why:** Dedicated actions make authorization and illegal moves explicit. The shared version fence orders start against unassignment and preserves the audit trail. Completion permissions, baselines, and active-work removal policy are still open.

## Decision 15 — Preserve current odometer while resetting service baselines

- **Chose:** Let an assigned technician complete In Service work, resetting both baselines in the same transaction as the completion and audit event. A completion increases the current odometer only when its reading is higher.
- **Rejected:** Overwriting the current odometer with the service reading or backfilling baselines on older vehicles.
- **Why:** Actual completion can precede a newer reading. Retrying against the same vehicle row prevents either baseline from regressing under concurrent completions without discarding newer mileage.

## Decision 16 — Generate one preventive record per cycle

- **Chose:** Use a stable registration-cycle key, the persisted baseline pair for legacy completions, and the completing service record ID for new cycles. Keep an existing active preventive record even if manual work changes the baseline; enforce both cycle uniqueness and one active preventive per vehicle in MongoDB. Manual records remain independent.
- **Rejected:** Treating every Due record as preventive, deriving all cycle keys from the baseline values, adding a public job trigger, or using reconciliation time for known threshold crossings.
- **Why:** Equal-valued completions can still be distinct cycles. Same-row transaction writes and unique indexes make catch-up safe across processes; storing effective due time prevents downtime from restarting a future overdue grace clock.

## Decision 17 — Count and page the same scoped search

- **Chose:** Keep the existing cursor contract for unchanged callers and opt into numbered pages when a search parameter is present. Compute matches and totals from one scoped MongoDB snapshot. Break ties by descending record ID, with absent schedules always last.
- **Rejected:** Replacing the cursor response, accepting user-supplied regular expressions, or counting assignment rows instead of service records.
- **Why:** A separate or unscoped total can disclose hidden work. A unique tie-breaker prevents unstable ordering within unchanged data; numbered pages can still shift after a mutation.

## Decision 18 — Preflight the file, then commit rows independently

- **Chose:** Reject structural CSV errors before making any writes. For a valid file, process logical records in order, matching registrations inside the same transaction used by odometer PATCH.
- **Rejected:** Guessing record boundaries after broken quoting, resolving a registration once outside the transaction, or wrapping the entire file in one transaction.
- **Why:** A malformed quote can hide later record boundaries, while a bad data row has a known boundary and should not block other rows. Independent atomic writes preserve the monotonic mileage rule and keep the reading and any due audit together.

## Decision 19 — Stream manager exports without buffering history

- **Chose:** Stream one ordered aggregation with a vehicle left join, advance only when HTTP accepts data, and close the cursor when a download ends. Neutralize formula-like free text before CSV quoting.
- **Rejected:** Loading all records before responding, dropping historical records with missing vehicles, or appending JSON after sending CSV bytes.
- **Why:** Batching and backpressure bound memory. Historical records should remain visible, and a broken download must not appear to be a complete export. Spreadsheet protection changes the exported cell text, not the stored record.

## Decision 20 — Dismiss alerts for one preventive cycle

- **Chose:** Start with seven elapsed UTC days of grace and use a strict cutoff. Store a fleet-wide dismissal keyed by the preventive service-record ID.
- **Rejected:** Starting grace at reconciliation time or suppressing future alerts by vehicle ID.
- **Why:** Downtime should preserve the original due date. Each service cycle needs its own alert, and badge and list must agree when a dismissal overlaps a read.

## Decision 21 — Separate vehicle state from historical record totals

- **Chose:** Count distinct active vehicles for fleet headlines, all persisted records for status reporting, and current valid assignments for each technician. Use one snapshot and one clock for the entire report, with Monday-start UTC weeks.
- **Rejected:** Counting alert dismissals as a maintenance state change or grouping completions by edit time.
- **Why:** Dismissing an alert does not service a vehicle, and a later edit must not move a completed job between reporting weeks. Archived or dangling service history still belongs in record metrics.

## Decision 22 — Rehydrate the session from the server

- **Chose:** Let the browser manage the HttpOnly cookie; derive the shell and its hash allowlist from the server-verified identity. Use the alert API's total and distinguish an unavailable badge from zero.
- **Rejected:** Persisting credentials, tokens, or roles in browser storage; treating navigation visibility as authorization; showing signed-out UI before a logout is confirmed.
- **Why:** Reload and revocation must reflect server state. Hash routes work with both existing origins without rewrites, and truthful failure states let the user recover.

## Decision 23 — Keep fleet pagination and CSV results server-backed

- **Chose:** Use saved cursors to navigate bounded fleet and history pages, and refresh affected reads after a successful mutation. Render the CSV report exactly as the server classified each row.
- **Rejected:** Loading the entire fleet into the browser or inferring row outcomes from the HTTP status alone.
- **Why:** The server owns archive visibility, odometer monotonicity, and partial success. Explicit revalidation keeps browser state aligned with those rules.

## Decision 24 — Order append-only notes with service-record writes

- **Chose:** Use current record visibility for timeline reads and notes. Read the timeline and its scope in one snapshot, and allocate note sequences through the existing version fence.
- **Rejected:** Counting events to allocate sequences, filling timeline gaps, or editing notes after submission.
- **Why:** Concurrent notes and assignment changes have one write order, and a failed append must leave no timestamp or version change. Gaps are legitimate when a write had no corresponding event.

## Decision 25 — Keep the service queue on the server page contract

- **Chose:** Store filters and the selected record in the role-specific hash, always request numbered pages, and cap navigation at page 1000. Restore a selected technician from that URL even when the current directory page does not include them. Refresh only after a response body is fully read; clear a still-mounted form if navigation aborts the write.
- **Rejected:** Loading every vehicle or technician into the browser, treating a hidden filter option as the lifecycle status, or resetting the form from `event.currentTarget` after the submit handler returns.
- **Why:** The server owns scope, totals, and the page limit. The hash has to survive reload and back without a second client-side dataset, and an aborted body is not confirmation that the write committed.

## Decision 26 — Reconcile alert pages from the refreshed list

- **Chose:** After a 204 or 404 dismissal, reload the current alert page and the badge. Keep that page when the refreshed result still has rows. If it is empty and past the last populated page, replace the hash with that page and leave the status announcement in place.
- **Rejected:** Stepping back from the row count the browser had before the response, or leaving an empty out-of-range page because the dismissal was stale.
- **Why:** Booking, archive, or another dismissal can change the page between render and response. Only the refreshed server total says whether the current page is still in range.

## Decision 27 — Preserve exercised demo data

- **Chose:** Seed missing demo identities in one transaction, with stable ids and a dedicated `fleet_demo` database name. A later run keeps existing records, baselines, timeline rows, and password hashes. The browser suite injects one overdue clock and reconciles only the completed vehicle at that clock.
- **Rejected:** Resetting the demo database on every run, inventing a second user identity, or backdating a completion against the wall clock so a fleet-wide catch-up happens to look overdue.
- **Why:** A demo that people have already used must not lose that work, and a browser proof has to follow the same clock the mounted app uses.

## Decision 28 — Keep liveness free of the database

- **Chose:** Leave `GET /api/v1/health` as a process check. Add `GET /api/v1/ready` as a 1500 ms primary ping on the existing runtime role, cancelled by the response closing before it finishes or by that deadline.
- **Rejected:** Treating `IncomingMessage` close as a client disconnect, changing the application-wide socket timeout, or reporting ready from a cached probe.
- **Why:** A completed request body also closes the incoming message. Readiness has to finish for that request, while a disconnected response or a stalled primary must not hold the check open. Driver 7.10's command options expose `AbortSignal`, not `maxTimeMS`.

## Decision 29 — Measure the read path before tuning it

- **Chose:** Record loopback k6 latency and the emitted aggregate plans before adding an index or a cache. Keep successful percentiles separate from failure time. Cap the 100× dashboard at two observations and each explain at 8 seconds.
- **Rejected:** Treating a client timeout as p95, cleaning every `fleet_perf_*` database, or adding a cache because the 100× list is slower.
- **Why:** The service list collection-scans the records and then sorts. The technician lookup is the dashboard stage whose 100× plan did not finish inside the explain budget. FM-028 can target those plans. FM-029 and FM-030 wait until a later measurement shows repeated identical reads dominating after that work.

## Decision 30 — Stream technician counts inside the snapshot

- **Chose:** Keep the dashboard snapshot and bound the technician page with `$sort` and `$facet`. Coalesce the assignment lookup with `$unwind`, then probe each streamed service record and `$group` the counts. The 100× `executionStats` name `assignments_technician_record` and `_id_`.
- **Rejected:** Buffering every assignment or service record for one technician in a lookup array, ranking the page in application memory, `$unionWith` inside the snapshot, and a new index. The array form was faster but can hit the per-lookup memory limit.
- **Why:** On the same disposable 100× data, the pipeline page took 8.7 seconds and its explain took 10.2 seconds. The coalesced page took 4.5 seconds and its explain took 5.2 seconds, with the same counts. k6 dashboard p95 fell from 146–160 ms to 85–86 ms at 1×. Both 100× diagnostic requests returned 200, with a 5.6-second median against the earlier 10.6-second median. The description scan is unchanged. This choice stays reversible if a later measurement shows the coalesced page is no longer faster or exceeds the lookup limit.

## Decision 31 — Do not send local role commands to Atlas

- **Chose:** Keep the free-host recipe unprovisioned. Map `fleetRuntime` to an Atlas custom database role with the same collection actions and no inherited roles. Use a separate migration principal for schema and seed, and put only the runtime user in the web service.
- **Rejected:** Running `db:provision-role` against Atlas, treating the loopback `createRole` rehearsal as hosted proof, and splitting the browser onto a second origin.
- **Why:** Atlas rolls back roles created with database commands. The local rehearsal proved those commands on self-managed MongoDB 8.0.38 and then dropped only that database. No Atlas project or Render service was created. The later Oracle deployment is a separate observed host, not an Atlas role command.
- **Later reversed:** The maintainer knows SQL better than MongoDB and needs to read and change the schema directly. Atlas provisioning is superseded by PostgreSQL and Prisma Migrate. The live MongoDB demo remains until that replacement is independently verified.

## Decision 32 — Host the same-origin build on one Oracle VM

- **Chose:** Run MongoDB 8.0.38 as a private authenticated single-node replica set on the Oracle VM, and serve React and Express from one process at `https://undergod.taile60cea.ts.net:8443`. The runtime user authenticates with `authSource=fleet_demo`. Tailscale Funnel proxies only `127.0.0.1:3010`.
- **Rejected:** Publishing the database port, splitting the browser onto another origin, and changing tailnet policy. Funnel was already allowed on ports 443, 8443, and 10000.
- **Why:** The public readiness check returned `{"status":"ready"}`. Both seeded roles signed in through that HTTPS origin. One VM disk is the durability limit: the volume survives a container restart, not loss of the machine.

## Decision 33 — Keep MongoDB running while the SQL schema is verified

- **Chose:** Add a PostgreSQL baseline the maintainer can read and change, and leave the API on MongoDB. Public ids stay 24 lowercase hex characters. Timestamps stay UTC. Integers stay inside the JSON safe range. One vehicle keeps one active preventive record. `fleet_runtime` gets the same table privileges as `fleetRuntime`, and timeline and mileage tables accept select and insert only.
- **Rejected:** Switching the public demo in this increment, editing the applied baseline after deploy, and wiring Prisma into Express before the adapter increments exist.
- **Why:** The maintainer knows SQL better than MongoDB. The live deployment stays until that replacement is independently verified. Prisma Migrate applied both foundation migrations to a disposable loopback database, and a repeat found nothing pending.

## Decision 34 — Add PostgreSQL auth without selecting it

- **Chose:** Keep login, session lookup, and logout on one account store. The MongoDB store remains the default. A PostgreSQL store is used only when a caller passes it. Session writes use UTC so the stored instant matches the JavaScript clock.
- **Rejected:** Reading `DATABASE_URL` inside `createAuthRuntime`, and replacing vehicle, service, alert, or dashboard access in the same change.
- **Why:** The public demo must keep using MongoDB. The fixture test proved both roles, cookie attributes, CSRF rejection, revocation of one session, and expiry without deleting the row. A user with an open session cannot be deleted, which is stricter than MongoDB and already planned.

## Decision 35 — Add PostgreSQL vehicles without selecting them

- **Chose:** Put vehicle list, detail, create, edit, archive, and odometer history behind the same store interface. MongoDB remains the default and still reconciles preventive due dates. The PostgreSQL store locks the vehicle row, writes a higher reading and its history in one transaction, and does not call the MongoDB due worker.
- **Rejected:** Reading a PostgreSQL URL from `createAuthRuntime`, and moving service, alert, or dashboard queries in the same change.
- **Why:** The public demo must keep using MongoDB. The fixture test proved manager authorization, cursor pagination, idempotent archive, a registration race, and concurrent increases that finished at the highest reading. A failed history insert rolled the vehicle write back. No local MongoDB replica set was listening, so that suite was not rerun.

## Decision 36 — Add PostgreSQL service records without lifecycle

- **Chose:** Put manual service records, assignment pairs, and timeline events behind an opt-in store. MongoDB remains the default. Booking, start, and completion still call the MongoDB lifecycle functions.
- **Rejected:** Reimplementing lifecycle transitions in this increment, and selecting the PostgreSQL store from `createAuthRuntime`.
- **Why:** Assignment scope, one pair per technician and record, newest-first history, and append-only events can move without changing a status transition. The fixture test proved those seams. A booking request still reached the MongoDB path and failed closed.

## Decision 37 — Add PostgreSQL lifecycle without selecting it

- **Chose:** Put booking, start, completion, and due-cycle reconciliation on the opt-in work and fleet stores. MongoDB remains the default. Each write uses one transaction. A serialization failure, a deadlock, or either preventive unique index is retried at most three times, and the retry wraps the transaction instead of looping inside it.
- **Rejected:** Reading a PostgreSQL URL from `createAuthRuntime`, and moving search, alerts, or the dashboard in the same change.
- **Why:** The public demo must keep using MongoDB. The fixture test proved the version check, the assignment check, a monotonic completion baseline, and one due cycle when two reconciliations raced. No local MongoDB replica set was listening, so that suite was not rerun.

## Decision 38 — Add PostgreSQL reads without selecting them

- **Chose:** Put service search, CSV export, overdue alerts, dismissal, and dashboard reads on one opt-in insight store. MongoDB remains the default. Search escapes `%`, `_`, and `\` before `ILIKE`. Null schedules sort last in either direction. Dashboard reads share one repeatable-read transaction. A repeated dismissal keeps the first actor and time.
- **Rejected:** Reading a PostgreSQL URL from `createAuthRuntime`, and copying the live demo database in the same change.
- **Why:** The public demo must keep using MongoDB. The fixture test proved role scope, wildcard escaping, CSV order, one dismissal, and a dashboard overdue count that still includes a dismissed alert. No local MongoDB replica set was listening, so that suite was not rerun.

## Decision 39 — Select PostgreSQL only by an explicit startup flag

- **Chose:** Keep MongoDB as the process default. `createAuthRuntime` does not read `DATABASE_URL`. `npm start` and `npm run dev` open PostgreSQL only when `FLEET_STORE=postgresql` is set with `APP_ORIGIN` and `DATABASE_URL`. Migration, the `fleet_app` login role, and the synthetic seed are separate commands and do not run at startup.
- **Rejected:** Switching whenever `DATABASE_URL` is present, because tests and the smoke launcher inherit that variable. Also rejected copying the live demo database and changing the public MongoDB deployment.
- **Why:** The public demo must keep using MongoDB. A disposable demo database proved the role boundary, an idempotent seed, readiness, and the browser journey through both roles. No local MongoDB replica set was listening, so the MongoDB API suite was not rerun.

## Decision 40 — Rehearse cutover only on a disposable database

- **Chose:** Add `db:rehearse:pg` for a fresh `fleet_demo_<32 hex>` database, two migration passes, a `fleet_app_<suffix>` login role, and a synthetic seed. Rollback is unsetting `FLEET_STORE` and restoring the MongoDB settings. `--drop` removes only the rehearsal database and role. The public demo configuration stays on MongoDB.
- **Rejected:** Pointing the rehearsal at the live database, dropping the live MongoDB service, and treating the shorter PostgreSQL browser journey as full parity.
- **Why:** The disposable rehearsal proved readiness and the role boundary. The PostgreSQL API and browser checks passed. A disposable MongoDB 8.0.38 replica set passed 57 API checks, and its browser journey passed with the restricted role. Timeline notes, archive and restore, search filters, page 2, and the mobile viewport are still proven only on MongoDB.

## Decision 41 — Close browser parity without switching the live demo

- **Chose:** Extend the PostgreSQL browser journey to notes, unassignment, search filters, page two, archive and restore, the mobile viewport, and the next due alert. Give the insight fixture its own database. Create a rehearsal role in one transaction, and drop that role only after the create commits. Keep the public demo on MongoDB.
- **Rejected:** Altering an existing role when the generated name collides, sharing the insight fixture with concurrent writers, and installing the Oracle or Vercel staging layout.
- **Why:** The browser journey passed those checks on a disposable database. A colliding role kept its password and grants. A failed seed removed only its own database and role. The live URL still returned ready. No Vercel project or hosted PostgreSQL account is connected.

## Decision 42 — Stage PostgreSQL beside the reviewer demo

- **Chose:** Install commit `22ac093` as a separate Oracle systemd service and a separate Vercel project. Use native PostgreSQL 16 on loopback, distinct SCRAM migration and runtime roles, and a fresh synthetic seed. Leave the 8443 reviewer URL, its MongoDB stack, and its submission credentials unchanged.
- **Rejected:** Changing the reviewed application source to silence GHSA-7589-6fvf-x4pw, and treating the staging URL as the reviewer deployment.
- **Why:** The built server imports `@prisma/client`, `@prisma/adapter-pg`, and `pg`. It does not import `effect`, `@prisma/config`, or the Prisma CLI. `npm audit` still reports GHSA-7589-6fvf-x4pw through `effect@3.20.0` because the Prisma CLI is present, including in an `npm ci --omit=dev` graph. That package fix needs its own verified increment. Staging readiness, both roles, a service cycle, and CSV were observed on the staging origin. The reviewer URL returned ready before and after.

## Decision 43 — Patch the Prisma CLI advisory without changing the running demos

- **Chose:** Keep Prisma `7.10.1` and override only the `effect` dependency of `@prisma/config` to `3.22.1`. Leave Oracle staging on commit `22ac093` and leave the reviewer demo on MongoDB.
- **Rejected:** A Prisma 8 release candidate, `npm audit fix --force`, and applying this lockfile to either public origin before independent review.
- **Why:** Prisma `7.10.1` is the latest stable 7 release and still declares `effect@3.20.0`. GHSA-7589-6fvf-x4pw is fixed in Effect `3.22.1`. The nested override changes one resolved package. `npm audit` then reports no vulnerabilities. Prisma generation, a repeat migration deploy, and the 13 PostgreSQL fixture tests passed, including the browser journey and the restricted role. No Neon account is authenticated, so the baseline was not applied there. Neon documents that the project owner has `CREATEROLE` through `neon_superuser`, that a role created by SQL does not inherit that membership, and that the pooled host does not keep session state. A later Neon migration must use the owner on the direct TLS host. The runtime connection must be a separate `fleet_app` role, also on a direct TLS host, because the pool sets `TimeZone=UTC`.

## Decision 44 — Serve the public staging API from Neon Free

- **Chose:** Apply the audited migrations to the Neon Free project `fleet-maintenance` in Singapore with the owner on the direct `verify-full` URL. Run the public API as SQL-created `fleet_app`, which does not inherit `neon_superuser`. Keep the previous Oracle build and native PostgreSQL environment for rollback. Leave the 8443 MongoDB demo running.
- **Rejected:** A pooled runtime URL, connecting the API as the Neon owner, a new Vercel project, and changing the 8443 route.
- **Why:** The owner applied both migrations and a repeat deploy found nothing pending. `fleet_app` could read `users` and could not write `users` or mutate `serviceEvents`. The process environment names the direct Neon host. A disposable vehicle created through the Vercel origin was present on Neon and absent from the loopback PostgreSQL database. The Vercel HTML and CSS hashes were unchanged, so no new frontend deployment was required.

## Decision 45 — Add actionable work summaries to both role views

Use existing service eligibility and UTC reporting policy to group work on the dashboard and technician queue. Keep exact category totals and bound returned rows at five, with links to the existing service details. Keep the overdue workload independent of alert dismissal, which is a notification preference.

## Decision 46 — Keep demo enrichment opt-in and repeatable

Add fixture rows in a single transaction against the dedicated demo database. Verify and lock the two seeded accounts to serialize concurrent enrichment runs. Keep those accounts read-only in the command. Stable IDs preserve edits on rerun and a registration conflict rolls back the batch. Dates use the first run’s clock, so a booking seeded for today ages like any other appointment.

## Decision 47 — Use recognizable synthetic fleet data and readable record labels

Use stable, clearly marked sample registrations with realistic vehicle models, work descriptions, odometer readings and service history. Keep existing accounts, service records and append-only events intact. Attach the registration to authorized service reads and use its human-readable label in the queue.
