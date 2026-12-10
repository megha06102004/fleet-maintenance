# PostgreSQL parity plan

The reviewer app runs on Neon PostgreSQL through Oracle and Vercel. The original MongoDB deployment remains available for rollback. The sequence below records the migration as it happened.

The database change is a reversal of the Atlas plan. The maintainer knows SQL better than MongoDB and needs to understand and change the schema directly. Prisma Migrate is the versioned SQL path. Atlas provisioning is superseded and must not be applied.

## Persistence inventory

| Area | Current entry points | PostgreSQL seam |
| --- | --- | --- |
| Auth | `apps/api/src/auth/router.ts`, `principal.ts` | `users`, `sessions` |
| Vehicles and mileage | vehicle routes, `vehicles/odometer.ts` | `vehicles`, `odometerReadings` |
| Due scheduling | `services/due.ts` | preventive columns and the two partial unique indexes |
| Assignments and workflow | `services/assignments.ts`, `lifecycle.ts` | `assignments`, `serviceRecords.version` |
| Timeline | `timeline/events.ts` | `serviceEvents`, append-only grants |
| CSV | `services/export.ts`, odometer import | same tables, streamed export unchanged |
| Alerts and dashboard | `alerts/overdue.ts`, `dashboard/report.ts` | `serviceRecords`, `alertDismissals`, `users`, `assignments` |
| Search | `services/search.ts` | description filter and stable sort |
| Setup | `db/migrate.ts`, `db/seed-demo.ts`, `db/runtime-role.ts` | Prisma baseline plus `fleet_runtime` grants |

## Constraints that stay exact

Public ids and cursors remain 24 lowercase hex characters. Hex sort order matches the current ObjectId order. Timestamps are `timestamptz(3)` and are written in UTC. Odometer, distance, sequence, and reading values are `bigint` values limited to `0..9007199254740991`, so JSON numbers do not lose precision. `version` and `interval_days` stay integers. A vehicle has one active preventive record, and one preventive `cycle_key`, through partial unique indexes. `serviceEvents` and `odometerReadings` accept select and insert only for `fleet_runtime`.

Foreign keys are stricter than MongoDB. Current tests can insert a service row whose vehicle or technician does not exist. Those rows cannot be stored after cutover. The adapter increments must reject them instead of preserving dangling ids.

Session expiry is not an index. A later increment deletes expired rows. PostgreSQL has no equivalent of `expireAfterSeconds`.

## Migration history

1. Baseline and foundation checks. Relational tables, checks, partial indexes, grants, the unused driver pin, and this plan. No API adapter.
2. Auth. Map sessions and users without changing cookie, CSRF, or the 24-hex principal id. The store is opt-in. The running process still uses MongoDB.
3. Vehicles and odometer history. The store is opt-in. The running process still uses MongoDB. Conditional increases and reading inserts stay in one transaction. Due reconciliation stays on the MongoDB path until its own increment.
4. Service records, assignments, and timeline. The store is opt-in. The running process still uses MongoDB. Lifecycle transitions stay on the MongoDB path.
5. Booking, start, completion, and due reconciliation. Use one interactive transaction and at most three retries on SQLSTATE `40001` or a unique-index race. Do not loop inside the transaction callback. The opt-in stores now do this. `createAuthRuntime` still leaves them unset, and the running process still uses MongoDB.
6. Search, CSV, alerts, and dashboard. Escape substring wildcards and keep the current sort keys, including null schedules last. The opt-in insight store now does this. `createAuthRuntime` still leaves it unset, and the running process still uses MongoDB.
7. Fresh synthetic seed and the existing API tests against PostgreSQL. Do not copy the live demo database. The seed, migration, and least-privilege role commands are explicit. Startup selects PostgreSQL only when `FLEET_STORE=postgresql` is set. The public demo still uses MongoDB.
8. Cutover rehearsal. Switch only a disposable environment. Rollback is unsetting `FLEET_STORE` and restoring `MONGODB_URI` and `MONGODB_DATABASE`. Do not drop the live MongoDB service, its Funnel route, or its data until an independent check passes. `npm run db:rehearse:pg --workspace @fleet/api` creates only a `fleet_demo_<32 hex>` database. `--drop` removes only that database and its `fleet_app_<suffix>` role. A failed migration, role create, or seed drops only the database and role that invocation created. The generated role is created in one transaction and is not altered if the name already exists.

## Parity gaps

The PostgreSQL browser journey now covers notes, unassignment, search filters, page two, archive and restore, the mobile viewport, and the next due alert. Foreign keys still reject dangling ids. Expired sessions are not deleted. MongoDB `collMod` rollback probes have no SQL equivalent. The MongoDB API tests still read collections directly. The public demo configuration was not changed.

## Local verification

Prisma `7.10.1`, `@prisma/client` `7.10.1`, and `@prisma/adapter-pg` `7.10.1` are pinned with `pg` `8.23.1`. `createAuthRuntime` does not import them and still opens MongoDB when a PostgreSQL URL is present. `createPostgresAccounts` imports them and is used only when a caller passes that store. It forces the session time zone to UTC, because a naive timestamp would otherwise be stored 5.5 hours early on this host. The fixture test signed in both roles, rejected a forged origin, revoked one session without removing the other, left an expired session in place, and rejected deletion of a user who still had a session. No auth fixture rows remained. The public MongoDB demo was not changed.

## Neon compatibility

The release uses a direct Neon connection with certificate verification for both migrations and runtime. The separate `fleet_app` login inherits the table-level runtime grants. The direct connection preserves the session time zone.

After the audit fix, the Neon owner applied both migrations on the direct host with `sslmode=verify-full`. The client session used TLS 1.3 and an authorized certificate. `fleet_app` is not a member of `neon_superuser`. The public API uses that role. The pooled hostname is not used.
