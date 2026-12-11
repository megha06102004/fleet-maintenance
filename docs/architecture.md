# Architecture

## Implemented foundation

MERN (MongoDB, Express, React, Node.js) is confirmed. FM-002 implements the HTTP foundation. FM-003 adds a MongoDB development fixture and a separately invoked migration; HTTP startup and liveness still do not connect to MongoDB. The [project context](project-context.md) tracks requirements and open product rules.

npm workspaces separate `apps/web` (React/Vite) and `apps/api` (Express 5); both use TypeScript and share the root lockfile. The development browser sends a relative `GET /api/v1/health` to Vite, which proxies `/api` to Express. In the built path Express serves both the React build and API on one origin. Express returns HTTP 200 with `{"status":"ok"}` and marks the result non-cacheable; unknown routes under `/api` return a JSON 404. The screen shows loading, the live API status, or a readable error. This is HTTP liveness only. `GET /api/v1/ready` is a separate readiness check: it pings the configured primary and does not run during liveness or startup.

## HTTP API v1 contract

The [OpenAPI 3.1.1 description](openapi-v1.json) documents the implemented public `GET /api/v1/health`. Its server base is `/`, with the full versioned path on the operation. Express also supports `HEAD` on the same route: the same status and headers, without a body.

The operation accepts no query parameters. An empty query (including a bare `?`) preserves the HTTP 200 JSON payload and `Cache-Control: no-store`. If a query parameter is present, the route-local query check returns HTTP 400 `application/problem+json` with `type: about:blank`, `title: Bad Request`, `status: 400`, `code: INVALID_QUERY`, and a fixed detail. No input or stack trace is reflected. Unknown API paths and unsupported methods still return the existing generic JSON 404; route matching remains case-sensitive.

Use 401 for a missing or invalid session and 403 when an authenticated caller lacks permission. Use the reusable `Problem` schema for those errors. Health and readiness remain public. Auth writes also use 403 for rejected CSRF checks. The fleet routes will apply the policy described under Authorization foundation.

`GET` and `HEAD /api/v1/ready` use the same Vite proxy and production origin as health. The response is `{ "status": "ready" }` only after the existing runtime database answers a read-only primary ping within 1500 ms. Missing configuration, timeout, and probe errors return the same `NOT_READY` problem and `Cache-Control: no-store`. The probe does not migrate, write, or identify the database. Driver 7.10 accepts a per-call `AbortSignal` on `command`, not `maxTimeMS`; the HTTP deadline races that signal. Cancellation follows `ServerResponse` close before the response finishes. `IncomingMessage` close is not a disconnect, because it also means the request body was fully read.

Every `/api` response sets a server-generated `X-Request-ID` and ignores a client-supplied value. Each API request emits at most one JSON log: `error` when a 5xx status was sent, and `info` when the client closes before finish without a sent 5xx. The record has `event`, `time`, `level`, `requestId`, an allowlisted method, a legitimate numeric status, duration, and a static route template when Express matched one. The log does not include the URL, query, headers, body, or error text. Unexpected API errors return the fixed `INTERNAL_ERROR` problem before headers are sent. A failure after headers are sent closes the response.

References: [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html), [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html), and [Zod](https://zod.dev/api).

## Local commands

From the repository root, use `nvm install` if the pinned runtime is absent, then `nvm use`. Use Node 24.23.0 and npm 11.21.3 (`node --version`, `npm --version`; if needed, select npm 11.21.3 with `npm install --global npm@11.21.3` while the pinned Node is active).

| Command | Result |
| --- | --- |
| `npm ci` | Install both workspaces from the root lockfile. |
| `npm run lint` | Run ESLint flat-config checks on application source, Vite config, scripts, and MongoDB integration tests. Warnings fail the check. |
| `npm run dev` | Start Vite on `http://127.0.0.1:5173` and Express on loopback port `3000`; override with `WEB_PORT` and `PORT`. |
| `npm run typecheck` | Generate the Prisma client, then check both TypeScript workspaces. A clean checkout does not need a separate generate step. |
| `npm run build` | Generate the Prisma client, compile Express, and bundle the React app. |
| `npm start` | Serve the completed build on `http://127.0.0.1:3000`; override `HOST` and `PORT`. |
| `npm run smoke` | Build and verify the HTML/module entry, OpenAPI health examples and media types, HTTP 200/400/404, and HEAD through the Vite proxy and Express production origin. No database or browser dependency. |
| `npm run db:provision-role --workspace @fleet/api` | Idempotently create or replace the `fleetRuntime` role on a self-managed `MONGODB_DATABASE`. A deployment admin runs this; application startup does not. Do not point it at Atlas. |
| `npm run db:seed-demo --workspace @fleet/api` | Insert missing demo identities into an already migrated `fleet_demo` or `fleet_demo_<suffix>` database. Requires `MONGODB_URI`, `MONGODB_DATABASE`, and two distinct `FLEET_DEMO_MANAGER_PASSWORD` and `FLEET_DEMO_TECHNICIAN_PASSWORD` values. Optional `FLEET_DEMO_AS_OF` is a UTC instant; otherwise the seed uses the current time. The command does not run at startup and does not print passwords. |
| `npm run db:migrate:pg --workspace @fleet/api` | Apply Prisma migrations to `DATABASE_URL`. Repeat the command when nothing is pending. It does not run at startup and does not print the URI. |
| `npm run db:provision-role:pg --workspace @fleet/api` | Idempotently create the login role `fleet_app`, grant it `fleet_runtime`, and grant connect on the current database. Requires `DATABASE_URL` and `FLEET_RUNTIME_PASSWORD`. Startup does not run it and does not print the password. |
| `npm run db:seed-demo:pg --workspace @fleet/api` | Insert missing synthetic demo identities into an already migrated PostgreSQL database named `fleet_demo` or `fleet_demo_<suffix>`. Uses the same password and `FLEET_DEMO_AS_OF` variables as the MongoDB seed. A second run preserves the password hashes. |
| `npm run db:enrich-demo:pg --workspace @fleet/api` | Add ten synthetic vehicles and their service histories to an existing PostgreSQL demo. Use the migrated demo’s owner `DATABASE_URL` and optionally `FLEET_DEMO_AS_OF` in UTC. Requires the two original demo accounts. It leaves account credentials and existing samples intact. |
| `npm run db:rehearse:pg --workspace @fleet/api` | Create a disposable `fleet_demo_<32 hex>` database on a loopback admin URL, apply Prisma migrations twice, create `fleet_app_<suffix>` with the `fleet_runtime` grants, and seed synthetic identities. Repeat with `--drop` to remove only that database and role. It prints the rollback steps and does not print the URI or passwords. It does not run at startup and does not change the public demo. |
| `npm run test:e2e` | Run the Playwright journeys against the built app and a fresh loopback database. Build first. Set `MONGODB_TEST_URI` or, for the restricted runtime role, `MONGODB_AUTH_TEST_URI` on `127.0.0.1:37119`. `FLEET_CHROME` selects an installed Chrome; otherwise the runner uses `/usr/bin/google-chrome` when present, or Playwright's Chromium after `npx playwright install chromium`. Traces and video are not recorded. |
| `node apps/api/perf/run.mjs` | Measure local read-path baselines. Requires Node 24.23.0 and `MONGODB_AUTH_TEST_URI` for an explicit `127.0.0.1` `rs0` direct connection. Optional `K6_BIN` must be k6 2.0.0; otherwise the runner uses the pinned binary at `~/.local/state/fleet-maintenance/tooling/k6-v2.0.0/k6`. The runner creates the listener, database, runtime user, and seed, then drops only those. It does not accept another host or print credentials. |

## Local MongoDB replica set

`compose.yaml` pins the official `mongo:8.0.38` image, matching the candidate demo's MongoDB major version. It persists data in the `mongo-data` named volume. Its health check initializes `rs0` only when uninitialized and succeeds only once the member is writable. The replica member advertises `mongo:27017` on the Compose network; host clients use `directConnection=true` because they cannot resolve that service name. This fixture has no authentication; use only for local development, not shared networks or deployment. The published port is loopback-only.

From the repository root, with the pinned Node/npm and a running Docker daemon:

```sh
docker compose config --quiet
docker compose up -d --wait --wait-timeout 90 mongo
export MONGODB_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
MONGODB_DATABASE=fleet_maintenance_dev npm run db:migrate -w @fleet/api
MONGODB_TEST_URI="$MONGODB_URI" npm run test:mongo -w @fleet/api
```

`--wait` blocks until writable primary readiness or fails within the stated budget; inspect `docker compose logs mongo` if it fails. `docker compose down` stops the fixture and retains the volume. The migration requires an explicit URI and database name. The integration test accepts only a loopback `rs0` URI in the format above, verifies exact server version and primary status, then creates and drops an isolated random database. It does not use the development database as a test target.

Verification used two environments: Compose CLI v5.5.1 validated the manifest and loopback mapping, but its Docker daemon was unavailable and container startup was not run. The integration suite ran against the native MongoDB 8.0.34 fixture on `127.0.0.1:37117`, using `mongodb://127.0.0.1:37117/?replicaSet=rs0&directConnection=true`. It verified the writable primary, users migration and constraints, and atomic commit and rollback across two collections. See the [schema](schema.md) for migration behavior.

References: [Node driver connection targets](https://www.mongodb.com/docs/drivers/node/current/connect/connection-targets/) and [transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/).

## Continuous integration

The [CI workflow](../.github/workflows/ci.yml) runs one Ubuntu 24.04 job with a 15-minute limit for pull requests targeting `main`, pushes to `main`, and manual dispatch. It grants only `contents: read`, does not persist checkout credentials, pins both actions by commit, and uses no repository secrets or deployment steps. Node comes from `.nvmrc`; the root engine checks enforce the bundled npm version. The workflow disables package-manager caching and uses `npm ci`, lint, typecheck, and the smoke command's built-in build.

After HTTP smoke, CI starts the existing Compose MongoDB service under a project name unique to the run attempt. It waits at most 90 seconds for health, shows Mongo logs if startup fails, passes the loopback URI only to the integration step, and removes the job's volume after a startup attempt even when startup or tests fail. The initial local reviews used clean snapshots and native MongoDB 8.0.34 on port `37117`. Hosted run `47994084888` passed install, lint, typecheck, HTTP smoke, and cleanup, but MongoDB exited at startup with `SERVER-121912` on a Linux kernel from the 6.19+ series. The repair updates the official image and test assertions to 8.0.38 rather than bypassing the server check. Static Compose validation and the native writable 8.0.38 replica-set suite on port `37118` passed. Hosted run `47994877271` verified container startup, integration and cleanup. [MongoDB 8.0 release notes](https://www.mongodb.com/docs/manual/release-notes/8.0/) · [Passing CI run](https://github.com/megha06102004/fleet-maintenance/actions/runs/47994877271)

## Sign-in and sessions

Both entry points accept the same runtime environment: set `MONGODB_URI`, `MONGODB_DATABASE`, and `APP_ORIGIN` together. For `npm run dev`, an example origin is `http://127.0.0.1:5173`; for a local production build at the default port, use `http://127.0.0.1:3000`. Set the exact browser-facing origin (scheme, host, and nondefault port), never a path, trailing slash, credentials, query, or fragment. Public origins must use HTTPS. The only HTTP exceptions are canonical `localhost`, `127.0.0.1`, and `[::1]` origins. Run `npm run db:migrate -w @fleet/api` explicitly before use. Demo accounts are provisioned through the explicit seed command documented above. If all three settings are absent, auth returns 503 and HTTP liveness still works. Startup rejects partial or malformed settings.

`POST /api/v1/auth/login` accepts only an uncompressed UTF-8 JSON object with `email` and `password` (4 KiB maximum). It trims and lowercases email only. Login and `POST /api/v1/auth/logout` require `X-Fleet-Request: 1`; if `Origin` is present it must exactly match `APP_ORIGIN`. Native clients may omit `Origin` but still must send the custom header. Neither Express nor the Vite dev proxy enables CORS; the server does not infer the origin from host or proxy headers. All auth responses use `Cache-Control: no-store`. `GET /api/v1/auth/session` reads the current identity without renewing the session. Login and session return only `{ id, email, role }`; logout returns bodyless 204. Error responses and status codes are in the [OpenAPI contract](openapi-v1.json).

The server generates a fresh 32-byte opaque token at each sign-in, sends it only in the `fleet_session` cookie, and stores its SHA-256 digest. The cookie is host-only, `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` except for configured loopback HTTP, with a fixed eight-hour lifetime. Session lookup uses the primary, checks expiry without waiting for TTL, and rereads the user for the current role. Logout deletes the presented session before clearing its cookie with matching attributes and `Max-Age=0`; other sessions remain active. A single lazily connected MongoDB pool per process is closed on shutdown. A database failure cannot produce an authenticated response.

Provisioned hashes must be Argon2id PHC v19 with 19 MiB (`m=19456`), `t=2`, `p=1`, a random 16-byte salt and a 32-byte hash. This fixed verification profile meets the [OWASP minimum](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and bounds the cost of stored hash parameters. Wrong credentials, unknown users, and unsupported hashes share the same error response; the server verifies a public dummy hash for unknown or malformed hashes without promising constant response time. Four concurrent verifications per process are allowed; excess work receives a generic 503. Distributed throttling is still a release requirement. See [OWASP's custom-header guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#employing-custom-request-headers-for-ajaxapi).

## Authorization foundation

`withPrincipal` supplies a typed principal only after checking the opaque cookie, a live MongoDB session, and the current user. The principal uses a BSON `ObjectId`; only the public identity response serializes it to a string. The same guard serves `GET /api/v1/auth/session`; it does not trust role or ID headers. Future protected routes must check an explicit capability after authentication and retain CSRF checks on writes.

| Actor | Confirmed permissions |
| --- | --- |
| Manager | View and manage vehicles, create service records, manage assignments, and read service records across the fleet. |
| Technician | Read service records and edit descriptions only when currently assigned to that record. |

All other capabilities are denied until specified, including manager description editing, lifecycle changes, technician visibility of archived vehicles, timeline/notes, dashboards, and exports. Use 401 for an invalid or missing session, 403 for a valid principal denied the capability, and the same 404 for a missing record or a record outside the caller's assignment scope. This follows [OWASP's deny-by-default and per-request authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).

Service scope is explicitly denied, all, or assigned. An assigned list lookup binds the session principal's technician ID; exact lookup binds both that ID and the requested BSON service record ID. Invalid scope or missing IDs fail before a filter is returned. Apply the same scope and business filters to list data and totals. MongoDB tests exercise that rule using synthetic records and fixture routes only; there are no new public routes, service mutations, or collection migrations.

A snapshot transaction can keep reading an assignment after a concurrent transaction removes it. Future assignment changes and service mutations must coordinate on the same versioned service record. Assignment changes must advance the version in the transaction that changes the assignment. A service mutation must check the assignment, condition its write on the service version, and recheck access after a write conflict. The service mutation phase will test this ordering. [MongoDB transaction considerations](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/)

## Manager vehicle API

FM-008 adds manager-only create and paged list at `/api/v1/vehicles`, detail and edit at `/:id`, and target-state actions at `/:id/archive` and `/:id/restore` (POST). Routes check the persisted session and manager capability before mutations, then apply the same `X-Fleet-Request: 1` and exact `APP_ORIGIN` rule as auth. Create and edit accept strict UTF-8 JSON up to 4 KiB. Success and problem responses use `Cache-Control: no-store`. See the [OpenAPI contract](openapi-v1.json) for individual statuses and examples.

Default lists include active vehicles only. `?limit=10&includeArchived=true` includes archived rows; pass the returned `nextCursor` as `after` for the next page. Cursor order is ascending BSON `_id`; paging uses an index and fetches one extra row rather than counting or loading the fleet. Managers can retrieve or edit archived vehicles by ID. Archive and restore atomically set the target state, retaining the ID, `createdAt`, already-assigned registration and any linked data. Repeating a request already in its target state leaves timestamps unchanged. There is no hard delete or service-history endpoint.

FM-009 accepts an optional odometer on the existing manager PATCH. A higher reading uses a conditional update scoped by vehicle ID and stored odometer less than the proposed BSON long, then appends one `manual` reading in the same snapshot transaction. The driver retries transient transaction errors; the callback does not loop. An equal reading writes no history. Metadata included with an equal reading is applied only while the stored odometer still equals the proposed value. A lower reading returns 409 `ODOMETER_REGRESSION` and changes neither metadata nor history. Create appends one `initial` reading with the same actor, value, and server acceptance time as `recordedAt` and `effectiveAt`. Vehicles created before this migration keep their snapshot and get no fabricated history. [MongoDB transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/)

## Append-only service timeline

FM-010 adds `serviceEvents` and a store that appends only inside the caller's active MongoDB transaction. An inactive session is rejected before any write. The caller supplies the positive safe-integer sequence; the store does not allocate one with a count or maximum. Reads are scoped to one service record, optionally after a sequence, and limited to 100. Event details are a discriminated union: empty `created`, `statusChanged` with `from`/`to` of `due`, `booked`, `in_service`, or `completed`, assignment events with a technician ID, and a trimmed note of 1–2000 code points. A null actor is allowed only on `created`. There is no edit or delete function and no public timeline route. Status transition rules remain with the future service callers. [MongoDB transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/)

The versioned runtime role `fleetRuntime` grants only `users` find, `sessions` find/insert/remove, `vehicles` find/insert/update, `odometerReadings` find/insert, `serviceEvents` find/insert, `serviceRecords` find/insert/update, `assignments` find/insert/remove, and `alertDismissals` find/insert. It inherits no roles. Self-managed MongoDB applies that list with [`createRole`](https://www.mongodb.com/docs/manual/reference/command/createRole/) through the explicit CLI. That command is the local rehearsal path only. Atlas rolls back roles created with database commands, so a hosted cluster must receive the same list as an Atlas custom database role. This CLI is not an Atlas provisioner. The no-auth Compose fixture stays local development only. CI does not set `MONGODB_AUTH_TEST_URI`; the authenticated denial proof is an opt-in loopback replica-set check and removes its temporary user, role, and database without stopping either daemon.

## Manual service records

FM-011 adds manager `POST /api/v1/service-records` and `GET /api/v1/service-records/{id}`, plus `GET /api/v1/vehicles/{vehicleId}/service-records`. Create requires `service:create`. Vehicle-specific history still requires `serviceScope(..., 'service:read').kind === 'all'`; FM-012 expands general service detail and list to assigned technicians. A malformed service-record path returns `INVALID_SERVICE_ID`. A malformed vehicle history path returns `INVALID_VEHICLE_ID`, and the existing vehicle routes stay mounted behind the history route. Create accepts an archived vehicle because archive only changes the default list; this is interim and does not define active-job or due-date policy. The initial status is `due` and the version is BSON int 1. Those values are the manual record's starting state, not a threshold result. The same transaction reads the vehicle, inserts the record, and appends a `created` event at sequence 1 with the session actor. The record ID and timestamp are chosen before the retry callback. No response or other side effect runs inside that callback. History pages by descending record ID, default 25 and maximum 100, with an exclusive `after` cursor. It does not count or skip. [MongoDB transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/)

## Technician assignments and scoped service records

FM-012 lets managers add or remove one technician with bodyless, same-origin PUT or DELETE and page the roster by descending technician ID. DELETE returns `SERVICE_NOT_FOUND` for a missing record and 204 for an absent pair on a real record. Repeat requests that leave the same state do not change the record or timeline. Manager list and detail cover all records; technician list and detail cover current assignments only. Technician pagination starts with the indexed assignment order and limits after the server-side join, so dangling assignments cannot consume a page slot. Vehicle history and the assignment roster remain manager-only.

Assignment mutations and technician description edits write the same version-guarded record in a majority-acknowledged transaction. A write conflict triggers a driver retry that rechecks membership. The database update supplies `updatedAt`; an assignment append uses that same value for its event time and, on add, `assignedAt`. An assignment event uses the resulting version as its sequence. Descriptions produce no timeline event, so sequence gaps are valid.

## Booking and start

FM-013 exposes only two lifecycle actions: a manager books Due → Booked with a valid UTC schedule and a current technician, and a currently assigned technician starts Booked → In Service. Managers cannot start records. Start is bodyless and requires a persisted schedule. Invalid states return action-specific 409 problems; unassigned technicians receive the same 404 as for a missing record. Removing the last assignment leaves a record Booked until a manager reassigns it; broader rules for removing technicians from active work remain open.

The state machine predicates on both status and version. Booking preserves existing assignments and adds the selected technician only if absent. A new assignment and its event take the next version, followed by the status event; both share the database update timestamp and commit with the schedule and record. Starting shares the same version fence as unassignment, so a transient conflict retries against current membership. The runtime grants are unchanged. Completion, baselines, and automatic scheduling remain out of scope.

## Service completion

FM-014 permits only a currently assigned technician to complete an In Service record. Completion takes an actual UTC instant (not in the future) and a safe nonnegative odometer. Neither baseline can regress; equal values are allowed for distinct records. The schedule is not a lower bound on actual completion time.

One snapshot transaction checks the assignment, writes the vehicle's internal date and mileage baselines, advances the version-guarded service record, and appends its status event. The vehicle write conflicts with concurrent completions and odometer edits; retries recheck the baselines and current reading. An older service reading never lowers the current odometer. A higher reading appends `service_completion` with the actual completion time as `effectiveAt` and the vehicle write time as `recordedAt`. No backfill, scheduler, or runtime privilege change is included.

## Preventive due reconciliation

FM-015 checks date and mileage inclusively against the service baselines, or against registration time and the initial mileage before the first completion. An older vehicle with no initial reading captures the first observed mileage once (the previous stored value if the first observation is a manual increase). This creates no historical reading. Manual records may coexist with preventive work; a baseline or interval change does not replace an active preventive record. Archives retain their work but do not generate new records; restores rejoin catch-up.

An accepted manual increase appends the reading and reconciles in the same transaction. Catch-up also checks interval edits, restores, completions, and elapsed time after downtime. Both use the same vehicle write fence, database uniqueness constraints, and a null-actor sequence-one `created` event in the same transaction. On any write failure the whole transaction rolls back.

The configured production server checks a page of up to 50 active vehicles at startup and schedules the next page 30 seconds after the current page finishes. Its unreferenced timer does not overlap work and stops on shutdown. Sweeps advance by vehicle ID and wrap; row failures are revisited on the next sweep and page failures on the next tick. Each process has its own cursor; MongoDB prevents duplicate effects. Date discovery can lag a sweep or an outage, but date due time is the actual threshold (elapsed UTC 24-hour days). Mileage uses the earliest qualifying accepted observation since the baseline, or reconciliation's observation time when no such evidence exists. The earlier signal wins. Current intervals are evaluated against available history; this is not a reconstruction of past settings or readings. Stored `dueAt` does not change.

## Service-record search and pagination

FM-016 extends `GET /api/v1/service-records` without changing the legacy cursor mode. With only `limit` and `after`, or no parameters, the endpoint still returns `{items,nextCursor}` in descending record ID order. Search, filters, sort options, or `page` opt into `{items,total,page,limit}` and cannot be combined with `after`. Authentication and role scope precede query validation. Vehicle history and assignment roster keep their existing contracts.

MongoDB applies literal, case-insensitive description matching and intersects the vehicle, status, and technician filters. Managers can list archived vehicle history. For technicians, a bounded assignment existence lookup binds the ID from the session; an optional technician filter only narrows those results. The aggregation starts from one row per service record and never projects a roster. A single snapshot stream feeds both page and count, so an out-of-range page still returns the matching scoped total.

Query pages default to last update descending. Status sort follows lifecycle order; records without a schedule sort last in either direction. Descending record ID breaks every tie. That makes pages deterministic over unchanged data, not stable across edits between requests. Substring matching and sorted totals can scan many candidates: no new index or performance claim in this increment.

## Odometer CSV import

FM-017 adds manager-only `POST /api/v1/vehicles/odometer-import`. The existing session and same-origin mutation checks run before route-local body intake. The raw uncompressed UTF-8 CSV is limited to 64 KiB including any BOM and 250 logical data records. The header, UTF-8, and quoting are checked before the first write. A malformed file gets one problem response; an invalid data row (including a blank row or wrong field count) does not prevent later rows from running.

Each row uses the same odometer transaction as PATCH. Its conditional MongoDB write resolves the canonical registration inside the transaction, including on retry, instead of carrying an ID from an earlier lookup. Archived vehicles remain addressable as in PATCH; due reconciliation still skips them. Increased readings publish mileage, manual history, and any generated due record and audit together. Equal readings return `unchanged` with no extra write. Replaying a file compares each row with current mileage, so a row that succeeded earlier can now be reported as a regression. `ODOMETER_WRITE_FAILED` may mean commit acknowledgement was lost; check stored mileage and history before retrying. The report does not include input cells or database errors.

## Service-history CSV export

FM-018 adds manager-only `GET /api/v1/service-records/export.csv` with no filters or mutation header. The no-store UTF-8 attachment includes every service record in ascending BSON ID order, regardless of vehicle archive state or record status. A left join uses the current registration when available and leaves it blank for dangling vehicle links. Optional dates are blank; the UTC timestamps, IDs, and statuses are exported without transformation. An empty export still contains the header.

One indexed MongoDB aggregation projects the export fields and requests 50 records per batch. The server waits for the first read before sending CSV headers, pauses cursor consumption when the response applies backpressure, and closes the cursor on completion, failure, or disconnect. Disconnect cancels any drain wait; an in-flight database operation is allowed to settle before close. The export has a two-minute application deadline and a separate 30-second database query limit. After output starts, failures interrupt the download. This is not a point-in-time snapshot of concurrent edits.

CSV text preserves Unicode, commas, quotes, and embedded line breaks. Potential formula starts (including fullwidth variants and leading whitespace/control characters) and leading tab, CR, or LF are prefixed with an ASCII apostrophe before quoting. This changes the exported text only; some tools display the apostrophe literally, and spreadsheet behavior can vary, especially after re-saving. Import columns as text when exact spreadsheet handling matters.

## Overdue alerts

FM-019 adds manager-only overdue listing and dismissal. A preventive record that is still Due on an active vehicle qualifies strictly after its stored `dueAt` plus grace. `OVERDUE_GRACE_DAYS` accepts integers from 0 to 365 and defaults to seven elapsed UTC days. Late reconciliation uses the original due time. Manual records, archived vehicles, and missing vehicle links are excluded.

The alert list and badge total use one MongoDB snapshot and the same dismissal filter. Ordering uses due time and then record ID. The dashboard can reuse the overdue selector before applying the alert dismissal filter, so dismissing an alert does not reduce the number of overdue vehicles.

Dismissal inserts one fleet-wide record keyed by the preventive service-record ID. The transaction checks eligibility and leaves the service lifecycle and timeline intact. Retries return 204 and retain the first actor and timestamp, even after booking or archive. A later preventive cycle has a new record ID and can raise its own alert. Run the migration and reconcile the runtime role before enabling the new routes.

## Manager dashboard

FM-020 serves `GET /api/v1/dashboard` from one read-only MongoDB snapshot transaction. It captures the reporting clock once, runs sequential aggregations, and returns bounded grouped results and one technician page; no fleet documents are loaded into application memory. The report needs no additional grants or indexes.

Vehicle headlines count distinct active vehicles per category, including manual Due and In Service work; categories can overlap. Overdue uses the alert eligibility predicate before dismissals, so the badge can shrink without changing the dashboard. Status totals count records, including archived and dangling history. Technician counts include current technicians with no assignments, ignore missing links and nontechnician users, and credit each co-assignee separately. Count descending and technician ID ascending order the page. FM-028 streams each technician's assignments with a coalesced lookup and unwind, probes each service record by `_id`, then groups, sorts, and limits the page in the same snapshot. An array lookup was faster but can exceed the per-lookup memory limit. No new index was added.

The completion series uses valid `completedAt` on Completed records, includes the request instant, and excludes future timestamps. Eight Monday-start UTC buckets include the current partial week and fill missing weeks with zero. The headline for this week uses the final bucket. Subsequent page requests receive their own snapshot.

## Signed-in browser shell

FM-021 bootstraps from the same-origin session endpoint before showing signed-in navigation. React keeps only the validated identity in memory; the browser holds the HttpOnly cookie. Login and logout use the existing mutation header. Requests have bounded waits, and pending operations cannot repopulate a superseded session. A failed logout keeps the last verified identity visible with a retry; a 401 returns to sign-in. Focus and navigation verify the active session again.

Hash navigation uses a role-specific allowlist, so unsupported locations fall back without requiring server-side route rewrites. This controls presentation, not authorization. Managers see the overdue badge from the alert endpoint's `total`, not the number of returned items. It refreshes on entry, navigation, and focus; unavailable data is distinct from zero. Technicians never request the manager badge. FM-021 left the linked feature screens as placeholders.

## Manager fleet screen

FM-022 connects the manager Vehicles route to the existing APIs. It uses server cursor pagination for the fleet and service history. The archived filter resets the page, and manager deep links open vehicle details and history regardless of archive state. The role-scoped shell mounts the fleet module only for managers.

The vehicle form preserves drafts across rejected writes. It sends changed fields for an edit and revalidates affected data after successful writes. CSV import sends the selected file as raw UTF-8 CSV and displays the server's totals and row reasons. A response that cannot be confirmed tells the manager to check current mileage before retrying. Writes refresh the manager overdue badge as well as the selected fleet data.

## Timeline reads and notes

FM-023A exposes the append-only timeline to managers and currently assigned technicians, including archived vehicle history. Scope and each ascending sequence page are read from the same MongoDB snapshot. A full page uses a one-row lookahead; gaps are preserved and legacy records can have empty timelines. The API returns historical actor and technician IDs, not identities or rosters.

The note POST uses this same visibility rule, with same-origin checks and strict UTF-8 JSON up to 25 KiB on this route only. A note and its service record version and update timestamp commit together. Unassignment contends on the same record, so a retried note checks current assignment before writing. Notes have no edit/delete API. Distinct successful POSTs create distinct notes; after a timeout or cancellation, check the timeline before retrying because the first write may have committed.

## Service work queue

FM-023 connects the existing service-record APIs to the role-specific hash routes. Managers use `#/service-records` and technicians use `#/my-service-records`. Filters, page, and the selected record stay in that hash so back, reload, and shared links reopen the same view. A cross-role hash falls back to the signed-in role's route. Every list request sends a page number, so the client stays on the numbered contract and does not use the legacy cursor response.

Both roles can filter by vehicle ID and status. A manager can also filter by a technician chosen from one paged dashboard directory, and that choice remains selected after reload or when the directory page changes. The queue does not load the whole fleet or a technician credential. Vehicle registration comes from the manager's paged vehicle directory; otherwise the screen shows the vehicle ID. Technicians do not call the vehicle, dashboard, assignment, or alert endpoints.

Managers create a record for a selected vehicle, page assignments, and book a Due record with a UTC schedule and a technician from that same directory. Assigned technicians edit the description, start Booked work, and complete In Service work with a UTC time and odometer. Datetime fields are labeled UTC and sent without applying the browser timezone. Both roles read the sequence-paged timeline as text and append notes. There is no note edit or delete control. A confirmed write refreshes the list, detail, roster, and timeline; an aborted response body does not. The manager badge refreshes after a successful mutation.

## Manager reporting

FM-024 mounts the manager dashboard and alerts on the existing hash routes. The dashboard renders the server headline, status counts, technician assignment counts, and eight completion weeks. A bar chart repeats those week counts for sighted scanning; the adjacent table is the accessible source, including all-zero weeks and the current partial Monday-start UTC week. Overdue vehicles include dismissed alerts. The navigation badge continues to count only undismissed alerts. Neither figure is recalculated in the browser.

Alerts use the same page size as the API default. Dates are labeled UTC. Each row links to the existing service record and vehicle. Dismissal sends the same-origin POST with an empty body. A 204 or 404 reloads that page and the badge. If the refreshed page still has rows, it stays. If it is empty and past the last populated page, the hash moves to that page and the status announcement remains. The client does not remember dismissed ids. A technician hash for either route falls back to the technician queue and does not call the manager endpoints.

The dashboard exposes service-history export as a same-origin attachment link to `GET /api/v1/service-records/export.csv`. The browser downloads the streamed response; the client does not buffer the file.

## Proposed next pieces

Add identity, fleet, servicing, and reporting modules only as their behavior lands. Express will own validation and authorization; the client will never connect directly to MongoDB. The migration and integration suite use the official MongoDB Node.js driver, pinned at 7.10.0 in the API workspace.

Apply the same authorization scope to details, lists, totals, timelines, and other role-visible projections. A separately deployed worker is an option only if a sleeping host cannot meet the agreed timing requirement.

Atlas Free plus one Render Free web service remains an unprovisioned recipe. The observed deployment is the Oracle VM section below.

The production process serves `apps/web/dist` and the API from one Express listener. `APP_ORIGIN` must be that public `https` origin, with no path, trailing slash, credentials, query, or fragment. Do not put the browser bundle on a second host: the session cookie and same-origin header are checked against that one origin. A split Vercel and Render layout is not this recipe.

Use two database principals. The migration principal creates collections and indexes, runs `npm run db:migrate -w @fleet/api`, and then runs `npm run db:seed-demo -w @fleet/api` against a `fleet_demo` or `fleet_demo_<suffix>` database. The runtime principal is the only identity in the web service's `MONGODB_URI`. It is not a migration user and it does not inherit another role. Set `MONGODB_DATABASE` to that same demo database and `authSource` to it. Passwords stay in the host secret store. The seed still refuses to run at startup.

Do not run `db:provision-role` against Atlas. Atlas rolls back `createRole` and `updateRole`. Create `fleetRuntime` in the [Atlas custom-role UI or Admin API](https://www.mongodb.com/docs/atlas/security-add-mongodb-roles/) with no inherited roles and only these collection actions, then assign that custom role to the runtime database user. The action names are the Atlas forms of the grants in `apps/api/src/db/runtime-role.ts`.

| Collection | Self-managed actions | Atlas custom-role actions |
| --- | --- | --- |
| `users` | find | `FIND` |
| `sessions` | find, insert, remove | `FIND`, `INSERT`, `REMOVE` |
| `vehicles` | find, insert, update | `FIND`, `INSERT`, `UPDATE` |
| `odometerReadings` | find, insert | `FIND`, `INSERT` |
| `serviceEvents` | find, insert | `FIND`, `INSERT` |
| `serviceRecords` | find, insert, update | `FIND`, `INSERT`, `UPDATE` |
| `assignments` | find, insert, remove | `FIND`, `INSERT`, `REMOVE` |
| `alertDismissals` | find, insert | `FIND`, `INSERT` |

Each resource is that demo database and one collection. Do not grant cluster-wide actions, `drop`, `createCollection`, or user administration to the runtime role. [Atlas unsupported commands](https://www.mongodb.com/docs/atlas/unsupported-commands/) are why the local `createRole` rehearsal is not hosted proof.

The local rehearsal used a disposable `fleet_demo_<32 hex>` database on the authenticated loopback `rs0` fixture, MongoDB 8.0.38. Migration, a repeated `db:provision-role`, and a runtime user limited to `fleetRuntime` completed. That user could find `users` and could not drop the database, update `serviceEvents`, insert a user, or drop `serviceEvents` (MongoDB code 13). Two seed runs left 2 users and 3 vehicles, and the manager password hash did not change. Through the built API on that runtime connection, health was 200, both demo roles signed in, the manager vehicle list and dashboard were 200, the technician vehicle list was 403, and the technician service list was 200. Cleanup dropped only that database, its users, and its roles. `npm ci`, the four smoke checks, and the Playwright journey also passed on this commit.

The observed host is the Oracle VM, not Atlas. MongoDB 8.0.38 runs as a private authenticated replica set on the Compose network. Its port is not published. The app container uses `mongo:27017` and `authSource=fleet_demo`. Express serves the React build on loopback port 3010, and Tailscale Funnel proxies only that port to `https://undergod.taile60cea.ts.net:8443`. Funnel was already allowed on 443, 8443, and 10000, so no tailnet policy or DNS change was made. Public readiness returned `{"status":"ready"}`. Both seeded roles signed in through that origin. Existing VM listeners were left running. One disk is the durability limit.

The verified reviewer application runs on the split deployment. Vercel project `fleet-maintenance-pg-staging` serves `https://fleet-maintenance-pg-staging.vercel.app` and rewrites `/api/v1/:path*` to Funnel port 10000. Oracle runs the audited snapshot under systemd as `fleet-split` on `127.0.0.1:3011`. Its `DATABASE_URL` is the Neon `fleet_app` role on the direct Singapore host, with `sslmode=verify-full`. Native PostgreSQL 16.16 remains on `127.0.0.1:5432` for rollback and is not the process database. The 8443 Funnel route still proxies `127.0.0.1:3010`. That reviewer demo still uses MongoDB.

## Completing a service

1. The technician opens an assigned In Service record from the queue. The form sends the UTC completion time and odometer to `POST /api/v1/service-records/:id/complete` with the same-origin request header.
2. Express resolves the session and checks the role, assignment, current status and completion input. It returns a readable error for an invalid transition, future completion time, or regressing baseline.
3. MongoDB commits the version-guarded transition, both vehicle service baselines and the status event in one transaction. The transaction preserves a newer vehicle odometer and appends a mileage reading when completion advances it.
4. Express returns the completed record. The React queue refreshes the list, selected record and timeline. The Chrome review verified the stored completion, odometer and lifecycle events.

## Scope boundaries

The fleet screen, service queue, dashboard, and alerts are connected in the deployed Oracle demo. The modular monolith avoids separate services and speculative caching so the core lifecycle and access rules can be proven first. Record stretch features and any cuts separately from deferred work.

## Demo seed and browser evidence

FM-025 adds an explicit demo-seed command and one Playwright journey. The seeded sign-in names are `manager@demo.fleet.example.test` and `technician@demo.fleet.example.test`. The seed takes each password from its corresponding environment variable. The seed is not a migration and does not run at startup. It refuses a non-demo database, a missing migration, identical or empty passwords, and a reserved id that already belongs to a different vehicle or account. A repeated run keeps exercised descriptions, baselines, timeline rows, and password hashes. Event ids encode the record and sequence separately. Each seeded vehicle odometer matches its latest reading, and each completed record has an ordered created, assignment, book, start, and complete timeline.

The browser suite creates a `fleet_demo_<32 hex>` database, migrates it, and drops only that owned name. When `MONGODB_AUTH_TEST_URI` is set, admin credentials are used for setup and cleanup; the mounted app uses the restricted runtime role. Passwords are generated per run. The app receives one overdue clock, `2026-06-17T12:00:00.000Z`, and the journey advances that same clock before calling `reconcileDueVehicle` for the completed vehicle. Assertions target the open form or selected record. A technician reload after booking waits for that record before start.

| Goal | Browser journey | Mounted or integration proof |
| --- | --- | --- |
| 1. Accounts and roles | Both roles sign in. Manager reload keeps the session. A technician alerts hash falls back to assigned work and does not call manager routes. A technician vehicle request returns 403. | Auth tests cover revocation and role isolation. |
| 2. Vehicles | Create, edit, archive, restore, and read retained history for the same vehicle. | Vehicle tests cover archive persistence and rollback. |
| 3. Service records | A manager creates a record that remains in vehicle history after archive and restore. A technician edits the description of a separate assigned record. | Service-record tests cover create rollback and archived history. |
| 4. Lifecycle | Book, start, and complete one assigned record. The stored baselines match that completion time and odometer. | Lifecycle tests reject illegal moves, future completion, and rollback. |
| 5. Assignments | Add, remove, and restore an assignment. The technician list spans vehicles and hides manager-only work until assignment. | Assignment tests cover serialization and unassignment. |
| 6. Find records | Search, status, sort, and direction are sent as a numbered server query. Next shows page 2 from the server total. | Search tests cover intersections, ties, and scoped totals. |
| 7. CSV | One import shows an updated row and a rejected lower reading. The dashboard download is `service-history.csv` with the export header and the new registration. | Import and export tests cover row rollback, escaping, and abort after streaming starts. |
| 8. Dashboard | The injected clock renders eight UTC weeks, a zero week, the current partial week, and one completion this week. | Dashboard tests cover snapshot consistency and week boundaries. |
| 9. Timeline | A note is rendered as text. The selected record has no edit or delete control. | Timeline tests reject edits and roll back a failed append. |
| 10. Alerts | Dismiss refreshes the badge to zero while overdue vehicles stay at one. After a valid completion, the injected clock and targeted reconciliation make the next cycle visible in the alerts list. | Overdue tests cover grace boundaries, idempotent dismissal, and the next cycle. |

Publication remains a human decision for GitHub visibility. The observed application URL is `https://undergod.taile60cea.ts.net:8443`. Codex owns any visibility change.

## Today’s Work

`GET /api/v1/today` reads all categories from one PostgreSQL repeatable-read transaction or one MongoDB snapshot. The manager sees active fleet records. The technician sees active records assigned to their account. Overdue uses the configured grace period and includes records whose alert was dismissed. Due soon covers UTC midnight through the next seven UTC days and booked today covers booked or in-service records scheduled in the current UTC day. Managers also see open records without an eligible technician. Each category returns its total and up to five service links. The technician queue revalidates the report after an in-place mutation.

## Service labels

Service list and detail reads look up vehicle registrations in one bounded query after applying the existing record scope. This also supplies a registration to technicians for their visible records. Service identifiers remain available for links and CSV export. The UI uses human-readable status, UTC dates, and locale-formatted completion odometers.
