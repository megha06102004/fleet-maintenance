# Schema

The PostgreSQL reference below describes the database behind the submitted app. The earlier MongoDB schema and measurements are retained as implementation history. [PostgreSQL schema](#postgresql-schema-used-by-the-reviewer-app) · [SQL migrations](../apps/api/prisma/migrations)

The public reviewer app runs on Neon PostgreSQL 18. The MongoDB schema and benchmark below describe the earlier release and its retained fallback.

## Implemented: `users`, `sessions`, `vehicles`, `odometerReadings`, `serviceEvents`, `serviceRecords`, `assignments`, and `alertDismissals`

The ordered migration CLI first applies `001-users`. It creates `users` with a strict validator, or handles `NamespaceExists` by applying the same validator via [`collMod`](https://www.mongodb.com/docs/manual/reference/command/collmod/). `emailNormalized` and `passwordHash` are required BSON strings; `role` is required and accepts only `manager` or `technician`. The unique ascending index `users_emailNormalized_unique` enforces exact stored-value uniqueness. Sign-in normalizes the submitted email and verifies the stored Argon2id PHC hash. The validator does not provision users or verify hash parameters.

Reruns reconcile the same validator and named index without a ledger. This is not a data-cleanup migration: the validator does not retroactively repair old documents, and conflicting index specifications or existing duplicate values stop the migration. Resolve those conflicts explicitly and rerun; no data is deleted automatically. The integration test verified clean creation, migration of an existing unvalidated collection, recovery after a duplicate blocked index creation, safe repeat runs, and rejection of invalid writes and duplicates.

`002-sessions` adds a strict validator for `_id:ObjectId`, `userId:ObjectId`, `tokenHash:string` (64 lowercase hex digits), and `expiresAt:date`. No raw token or other fields are stored. `sessions_tokenHash_unique` supports digest lookup and revocation, `sessions_userId` supports user-based lookup, and `sessions_expiresAt_ttl` uses `expireAfterSeconds: 0` for eventual cleanup. One user can have many independent sessions. The application checks `expiresAt > now` every time and resolves the current user from `users`; TTL is not authorization. Sign-in and logout use majority-acknowledged writes and read from the primary. The migration can be rerun without replacing records.

`003-vehicles` requires `_id:ObjectId`, `registrationNormalized:string`, `make:string`, `model:string`, `odometer:long`, `intervalDays:int`, `intervalDistance:long`, `archivedAt:date/null`, and `createdAt`/`updatedAt:date`. The API trims make and model names. Odometer is nonnegative, interval distance is positive, both are bounded by the JSON safe integer maximum, and days are 1–36500. Distance values use a single fleet base unit; its name is not yet set. Registration time and the initial reading supply the first preventive-cycle baselines.

Registration is trimmed, runs of ASCII spaces collapse, and letters are uppercased. The canonical value contains at most 32 ASCII characters, including single space or hyphen separators; hyphens are significant. `vehicles_registrationNormalized_unique` applies to both active and archived rows. `vehicles_archivedAt_id` supports active-list paging; `_id_` supports paging across both states. The migration reconciles validators and indexes without deleting records. Archive/restore only change `archivedAt` and `updatedAt` on a transition. Existing linked data is untouched; handling of open work is deferred.

`004-odometer-readings` adds strict `odometerReadings`: `_id:ObjectId`, `vehicleId:ObjectId`, `value:long` from 0 through the JSON safe-integer maximum, `actorId:ObjectId`, `recordedAt:date`, `effectiveAt:date`, and `source` of `initial`, `manual`, or `service_completion`. No other fields are accepted. `odometerReadings_vehicle_recordedAt_id` orders later history lookup by vehicle, acceptance time, and ID. New creates append one `initial` reading in the same transaction as the vehicle. Increased PATCH readings append one `manual` reading only after the conditional snapshot update matches. Both dates are the server acceptance time; there is no backdating field. Vehicles that already existed without readings stay valid, and the current vehicle snapshot remains authoritative for them.

`005-service-events` adds strict `serviceEvents`. Required fields are `_id:ObjectId`, `serviceRecordId:ObjectId`, `sequence:long` from 1 through the JSON safe-integer maximum, `actorId:objectId/null`, `occurredAt:date`, `type`, and `details`. No other top-level fields are accepted. `created` details are empty and may have a null actor. `statusChanged` requires `from` and `to` in `due`, `booked`, `in_service`, or `completed`. `technicianAssigned` and `technicianUnassigned` require `technicianId:ObjectId`. `noteAdded` requires nonblank `text` of at most 2000 code points. Those three types require an actor. The unique index `serviceEvents_record_sequence_unique` is the only lookup index and orders each record by caller-supplied sequence. The store does not choose the next sequence. Reruns keep existing events.

`006-service-records` adds strict `serviceRecords`: `_id:ObjectId`, `vehicleId:ObjectId`, nonblank `description` of at most 2000 code points, `status` of `due`, `booked`, `in_service`, or `completed`, positive `version:int`, and `createdAt`/`updatedAt:date`. An optional `scheduledAt:date` is reconciled by the same validator on every run; existing Due rows need no backfill. Start refuses a Booked record without a persisted schedule. Assignments and vehicle baselines live separately. The built-in `_id` index is the record identity. `serviceRecords_vehicleId_id` supports newest-first history for one vehicle. Records start at status `due` and version 1. Reruns keep existing records.

`007-assignments` adds strict `_id:ObjectId`, `serviceRecordId:ObjectId`, `technicianId:ObjectId`, and `assignedAt:date`. The unique `assignments_record_technician_unique` index enforces one row per pair and supports roster paging. `assignments_technician_record` orders each technician's assignments by descending service record ID. Reruns preserve existing rows.

FM-015 extends the rerunnable `003-vehicles` and `006-service-records` migrations without rewriting old rows. `vehicles` adds optional `baselineServiceRecordId:ObjectId` (requires both completion baselines), `initialOdometerSnapshot:long` (first observed mileage if no original reading exists), and `dueWriteFence:ObjectId` (an internal write token, never an API field). Generated records store `kind:preventive`, `cycleKey:string`, and `dueAt:date` together; all three are absent on manual records. Application transitions do not edit those fields. The unique partial `serviceRecords_vehicle_cycle_unique` index on `(vehicleId, cycleKey)` covers all preventive records. The unique partial `serviceRecords_vehicle_active_preventive_unique` index on `vehicleId` covers preventive records in `due`, `booked`, or `in_service` only. Catch-up uses the existing active vehicle cursor and chronological readings index. Runtime grants are unchanged.

The rerunnable `008-alert-dismissals` migration adds strict `alertDismissals` documents with `_id:ObjectId` equal to the preventive service-record ID, `actorId:ObjectId`, and `dismissedAt:date`. The built-in unique index enforces one dismissal per record. The runtime role gains collection-scoped `find` and `insert`. The migration also adds the partial `serviceRecords_preventive_dueAt_id` index on `(dueAt, _id)` for preventive records in Due status. Reconcile the runtime role after applying the migration.

## Enforcement and denormalization

Use database validators and unique indexes for durable field and identity constraints. Enforce cross-document references, technician role eligibility, viewer scope, and allowed transitions in application services; guard state-changing writes with database predicates and transactions. Vehicle odometer increases compare the proposed BSON long with the stored snapshot inside the write predicate, then append the reading in that transaction. Service timeline appends use the caller-supplied sequence inside the caller's active transaction. Manual service creation writes the record and its first event in that same transaction. Assignment changes advance the service version and append the corresponding event atomically; technician description edits advance the same version without appending an event. Booking and start check current status and version; a booking that adds a technician increments the version twice to reserve both audit sequences. Completion stores paired `completedAt:date` and `completedOdometer:long` on the service record, and paired internal `baselineAt:date` and `baselineOdometer:long` on the vehicle. Legacy rows without either pair remain valid. An advancing completion reading uses `service_completion` with the actual completion instant and database acceptance time; a completion at or below the current odometer adds no reading.

Store current odometer and the last completed-service baselines on `vehicles` for threshold checks without replaying history. `odometerReadings` and `serviceEvents` retain provenance; transactions must keep snapshots, history and timeline consistent. Store effective due time on the record so late reconciliation does not restart grace.

## 100× hypothesis, not a measurement

FM-016 adds no stored fields, indexes, or grants. Query mode uses service-record fields and assignment existence checks against the current relationships. FM-017 uses the existing unique normalized registration index and `manual` odometer-reading source, with no new stored fields or grants.

Scoped description search plus filtered totals and sort/paging, followed by dashboard aggregations, are likely pressure points as records/events grow. FM-027 measured those paths; the numbers below are a local loopback baseline, not a hosted capacity claim. Compare equality–sort–range index candidates before adding a cache. Any cache still needs explicit authorization, invalidation, and staleness rules. Atlas Free ignores `allowDiskUse`. [Atlas Free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/)

## FM-027 local read-path baseline

`node apps/api/perf/run.mjs` seeds a fresh `fleet_perf_*` database, migrates it, and serves the API with the provisioned `fleetRuntime` role. Admin credentials are used only to create that database, explain plans, and drop the database, role, and runtime user created by that invocation. k6 2.0.0 sends one VU. Successful workloads use 10 unmeasured warmup iterations and 50 measured iterations, repeated once. The technician list is `GET /api/v1/service-records?page=1&limit=25&status=due&q=brake-pad`. The manager dashboard is `GET /api/v1/dashboard?page=1&limit=5`. Dates are offsets from the run anchor so the eight-week window and the seven-day overdue cutoff stay fixed relative to that run.

At 1× the seed is 100 vehicles and 1,020 service records (1,000 manual plus 20 preventive overdue). At 100× those counts are 10,000 and 102,000. Every 25th manual record is a Due record whose description contains `brake-pad` (4 percent). Half of those are assigned to the measured technician, so the scoped match is 2 percent: 20 of 1,020 at 1× and 2,000 of 102,000 at 100×. The other half are assigned to a second technician, so the manager's unscoped match is twice the technician total. Four technicians share the remaining assignments. Completed records are spread across the eight weeks before the anchor.

The measured anchor was `2026-12-10T07:26:30.713Z` on an Intel i5-7200U, 12 GiB RAM, Node 24.23.0, k6 2.0.0, and MongoDB 8.0.38. One VU called the loopback listener. Parent `K6_ITERATIONS`, `K6_VUS`, and `K6_OUT` were set and did not change the sample size or export metrics. Successful p50/p95 exclude warmup and any failed request; this run had no failed requests.

| Scale | Workload | Measured | Pass p50 ms | Pass p95 ms | HTTP |
| --- | --- | --- | --- | --- | --- |
| 1× | technician service list | 50, repeated | 11, 11 | 13, 13 | 200 |
| 1× | manager dashboard | 50, repeated | 120, 123 | 146, 160 | 200 |
| 100× | technician service list | 50, repeated | 567, 570 | 641, 697 | 200 |
| 100× | manager dashboard | 2 diagnostic observations | 10562 | — | 200 |

Both 100× dashboard requests returned 200 under a 180-second client deadline. Their median was 10.6 seconds. This diagnostic pair is too small to estimate p95.

The service-list aggregate collection-scans every record (1,020 then 102,000 documents, 0 keys) and then looks up assignments. The lookup envelope examined 20 then 2,000 documents and keys. A blocking sort follows. That scan, not a hosted SLO, explains the list p95 rising from 13 ms to about 640–697 ms.

Codex independently reran the same matrix. List p95 was 13–16 ms at 1× and 642–694 ms at 100×. At 1× the dashboard p95 was 136–149 ms. Both 100× dashboard requests returned 200, with a 28.2-second median. That variation makes a larger targeted dashboard run useful after query tuning.

Dashboard overdue uses `serviceRecords_preventive_dueAt_id` (20 then 2,000 keys). The FM-027 technician page started with a collection scan of the user collection and a pipeline lookup whose 1× envelope examined 2,040 keys. Its 100× `executionStats` exceeded the 8-second explain budget and is missing. The two diagnostic runs confirm the dashboard slowed substantially at 100×. The service-list description scan is unchanged. FM-029 and FM-030 stay conditional until a later measurement shows repeated identical reads dominating after the assignment work below.

FM-028 keeps that page in the snapshot. At 100× the coalesced assignment lookup uses `assignments_technician_record` (127,001 keys and documents) and the following service-record probe uses `_id_` (102,000 keys and documents). The users cursor remains a collection scan. The same page took 4.5 seconds against 8.7 seconds for the pipeline lookup. The k6 anchor was `2026-12-10T08:14:59.438Z`. Dashboard p95 was 86 ms and 85 ms at 1×. The two 100× diagnostic requests were HTTP 200, with a 5.6-second median. That pair is still too small for a stable p95. The executed users stages are collection scan, two lookups, group, sort, and facet; the assignment unwind is inside the first lookup.

The independent 100× k6 fixture confirmed both lookup counters with its standard seed. The assignment lookup examined 126,000 keys and documents, and the service-record lookup examined 102,000. Dashboard p95 was 80–85 ms at 1×, and the two 100× dashboard requests returned HTTP 200 with a median of 5.57 seconds.

## PostgreSQL schema used by the reviewer app

Prisma Migrate applied both versioned migrations to the native fixture and to Neon. The Oracle reviewer API selects PostgreSQL with `FLEET_STORE=postgresql`. Prisma serves accounts, fleet and odometer history, service lifecycle and timeline, search, CSV, alerts, and dashboards. The MongoDB fallback uses its original runtime configuration.

Public ids stay `char(24)` lowercase hex. Token hashes stay `char(64)` lowercase hex. Timestamps are `timestamptz(3)` and are written in UTC. Odometer, distance, sequence, and reading values are `bigint` values from 0 through 9007199254740991. `version` and `interval_days` stay integers. Email is stored only after normalization, at 1–254 characters. Make and model are 1–80 nonblank characters. A preventive `cycle_key` is 1–64 characters.

The columns below use their SQL names. A question mark marks a nullable column. `timestamp` in this table means `timestamptz(3)`.

| Table | Columns and types |
| --- | --- |
| `users` | `id char(24)`, `email_normalized varchar(320)` with a 254-character check, `password_hash text`, `role UserRole` |
| `sessions` | `id char(24)`, `token_hash char(64)`, `user_id char(24)`, `expires_at timestamp` |
| `vehicles` | `id char(24)`, `registration_normalized varchar(32)`, `make varchar(80)`, `model varchar(80)`, `odometer bigint`, `interval_days integer`, `interval_distance bigint`, `archived_at timestamp?`, `created_at timestamp`, `updated_at timestamp`, `baseline_at timestamp?`, `baseline_odometer bigint?`, `baseline_service_record_id char(24)?`, `initial_odometer_snapshot bigint?`, `due_write_fence char(24)?` |
| `odometerReadings` | `id char(24)`, `vehicle_id char(24)`, `value bigint`, `actor_id char(24)`, `recorded_at timestamp`, `effective_at timestamp`, `source ReadingSource` |
| `serviceRecords` | `id char(24)`, `vehicle_id char(24)`, `description varchar(2000)`, `status ServiceStatus`, `version integer`, `created_at timestamp`, `updated_at timestamp`, `scheduled_at timestamp?`, `completed_at timestamp?`, `completed_odometer bigint?`, `kind PreventiveKind?`, `cycle_key varchar(64)?`, `due_at timestamp?` |
| `serviceEvents` | `id char(24)`, `service_record_id char(24)`, `sequence bigint`, `actor_id char(24)?`, `occurred_at timestamp`, `type ServiceEventType`, `status_from ServiceStatus?`, `status_to ServiceStatus?`, `technician_id char(24)?`, `note_text varchar(2000)?` |
| `assignments` | `id char(24)`, `service_record_id char(24)`, `technician_id char(24)`, `assigned_at timestamp` |
| `alertDismissals` | `id char(24)`, `actor_id char(24)`, `dismissed_at timestamp` |

The five enums capture account roles, service states, odometer reading sources, audit event types, and the preventive record marker. The [Prisma schema](../apps/api/prisma/schema.prisma) lists their values. The SQL migrations add the database checks and grants.

| Table | Relationships | Database constraints the application does not replace |
| --- | --- | --- |
| `users` | one user, many sessions, readings, assignments, events, and dismissals | unique normalized email; role enum |
| `sessions` | many sessions, one user | unique token hash; user foreign key |
| `vehicles` | one vehicle, many readings and service records | unique registration; deferred foreign key to the baseline service record |
| `odometerReadings` | many readings, one vehicle and one actor | value bound; both foreign keys; runtime role may select and insert only |
| `serviceRecords` | many records, one vehicle; one record, many events and assignments; one optional dismissal | one preventive cycle per vehicle; one active preventive record per vehicle |
| `serviceEvents` | many events, one record; optional actor and technician | unique record sequence; details match the event type; runtime role may select and insert only |
| `assignments` | the technician-to-record relationship, with its own id and `assigned_at` | one row per pair |
| `alertDismissals` | one dismissal shares the preventive record id | foreign keys to that record and the actor; runtime role may select and insert only |

`assignments` is the many-to-many join between technicians and service records. Current odometer, completion baselines, the first observed mileage, and the due-write fence stay on `vehicles` so a threshold check does not replay history. That is the same denormalization as MongoDB.

The database does not decide technician eligibility, viewer scope, allowed status transitions, or an odometer increase. Those stay in the application, with write predicates. Foreign keys are stricter than MongoDB: a service row cannot keep a missing vehicle, actor, or technician. Session expiry is not automatic. A later increment deletes expired rows. At 100× on PostgreSQL, the first pressure point I expect is manager-wide substring search. `ILIKE` with a leading wildcard and an exact count must examine matching rows even when the response page is small. Dashboard aggregates and very deep offset pages are the next candidates. I would measure representative filters with query plans and repeated timings before adding a search index or changing pagination. The MongoDB results above don’t establish PostgreSQL latency.

`fleet_runtime` has the same table privileges as `fleetRuntime`: users select; sessions select, insert, and delete; vehicles select, insert, and update; readings and events select and insert; service records select, insert, and update; assignments select, insert, and delete; dismissals select and insert. The runtime role is not the table owner. `fleet_migrate` is the separate migration principal and is not the API identity.

The public Vercel origin selects this store. Neon PostgreSQL 18 in Singapore received both migrations, then a repeat deploy found nothing pending. The SQL-created `fleet_app` role is not a member of `neon_superuser`. It could select `users` and could not insert a user or update or delete `serviceEvents` (SQLSTATE `42501`). The 8443 process still uses MongoDB.

## Optional PostgreSQL demo fixtures

The enrichment command reserves registrations `DEMO 101` through `DEMO 110` and uses the existing synthetic ID prefix with separate suffixes for vehicles, records, readings, and assignments. Each added vehicle has one service record and an initial reading. Completed samples also have a completion reading, a linked vehicle baseline, and a full lifecycle timeline. The command uses the existing schema and migrations.

The original three fixtures share a catalog across MongoDB and PostgreSQL for vehicle models, odometer readings, work descriptions, and the electrical diagnosis note. Registrations retain a `DEMO` prefix so they can be recognized as samples. Distance values use the fleet’s common base unit.
