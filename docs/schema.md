# Schema

## Implemented: `users`, `sessions`, `vehicles`, and `odometerReadings`

The ordered migration CLI first applies `001-users`. It creates `users` with a strict validator, or handles `NamespaceExists` by applying the same validator via [`collMod`](https://www.mongodb.com/docs/manual/reference/command/collmod/). `emailNormalized` and `passwordHash` are required BSON strings; `role` is required and accepts only `manager` or `technician`. The unique ascending index `users_emailNormalized_unique` enforces exact stored-value uniqueness. Sign-in normalizes the submitted email and verifies the stored Argon2id PHC hash. The validator does not provision users or verify hash parameters.

Reruns reconcile the same validator and named index without a ledger. This is not a data-cleanup migration: the validator does not retroactively repair old documents, and conflicting index specifications or existing duplicate values stop the migration. Resolve those conflicts explicitly and rerun; no data is deleted automatically. The integration test verified clean creation, migration of an existing unvalidated collection, recovery after a duplicate blocked index creation, safe repeat runs, and rejection of invalid writes and duplicates.

`002-sessions` adds a strict validator for `_id:ObjectId`, `userId:ObjectId`, `tokenHash:string` (64 lowercase hex digits), and `expiresAt:date`. No raw token or other fields are stored. `sessions_tokenHash_unique` supports digest lookup and revocation, `sessions_userId` supports user-based lookup, and `sessions_expiresAt_ttl` uses `expireAfterSeconds: 0` for eventual cleanup. One user can have many independent sessions. The application checks `expiresAt > now` every time and resolves the current user from `users`; TTL is not authorization. Sign-in and logout use majority-acknowledged writes and read from the primary. The migration can be rerun without replacing records.

`003-vehicles` requires `_id:ObjectId`, `registrationNormalized:string`, `make:string`, `model:string`, `odometer:long`, `intervalDays:int`, `intervalDistance:long`, `archivedAt:date/null`, and `createdAt`/`updatedAt:date`. The API trims make and model names. Odometer is nonnegative, interval distance is positive, both are bounded by the JSON safe integer maximum, and days are 1–36500. Distance values use a single fleet base unit; its name is not yet set. Initial service baselines are deferred until service lifecycle rules land.

Registration is trimmed, runs of ASCII spaces collapse, and letters are uppercased. The canonical value contains at most 32 ASCII characters, including single space or hyphen separators; hyphens are significant. `vehicles_registrationNormalized_unique` applies to both active and archived rows. `vehicles_archivedAt_id` supports active-list paging; `_id_` supports paging across both states. The migration reconciles validators and indexes without deleting records. Archive/restore only change `archivedAt` and `updatedAt` on a transition. Existing linked data is untouched; handling of open work is deferred.

`004-odometer-readings` adds strict `odometerReadings`: `_id:ObjectId`, `vehicleId:ObjectId`, `value:long` from 0 through the JSON safe-integer maximum, `actorId:ObjectId`, `recordedAt:date`, `effectiveAt:date`, and `source` of `initial` or `manual`. No other fields are accepted. `odometerReadings_vehicle_recordedAt_id` orders later history lookup by vehicle, acceptance time, and ID. New creates append one `initial` reading in the same transaction as the vehicle. Increased PATCH readings append one `manual` reading only after the conditional snapshot update matches. Both dates are the server acceptance time; there is no backdating field. Vehicles that already existed without readings stay valid, and the current vehicle snapshot remains authoritative for them.

## Proposed collections

Candidate BSON types follow. Each collection has an `_id:ObjectId`; references use `ObjectId`, timestamps use BSON `date`, and integer odometer/distance values are proposed as `long` in the agreed base unit. Nullability, field names, and the complete index set must be verified at implementation.

| Collection | Proposed fields beyond `_id` | Ownership and candidate constraints / indexes |
| --- | --- | --- |
| `serviceRecords` | `vehicleId:ObjectId`, `description:string`, `kind:string`, `status:string`, `version:int`, `dueAt:date/null`, `scheduledAt:date/null`, `completedAt:date/null`, `completedOdometer:long/null`, `updatedAt:date` | Vehicle 1:N records; validate status/field shape and index history by vehicle. Consider a partial unique index for one active preventive record per vehicle, pending the repair/manual-work decision. |
| `assignments` | `serviceRecordId:ObjectId`, `technicianId:ObjectId`, `assignedAt:date` | Service records N:M technicians; unique pair, reverse index by technician and record. |
| `serviceEvents` | `serviceRecordId:ObjectId`, `sequence:long`, `actorId:ObjectId/null`, `type:string`, `occurredAt:date`, `details:object` | Record 1:N ordered events; unique record/sequence, with typed details for status old/new values, notes, and assignment events. Proposed runtime role allows read/insert, not update/delete; separate migration principal. |
| `alertDismissals` | `serviceRecordId:ObjectId`, `dismissedBy:ObjectId`, `dismissedAt:date` | Candidate unique cycle identity using the preventive record ID, subject to cycle policy; a later cycle gets a new identity. |

## Enforcement and denormalization

Use database validators and unique indexes for durable field and identity constraints. Enforce cross-document references, technician role eligibility, viewer scope, and allowed transitions in application services; guard state-changing writes with database predicates and transactions. Vehicle odometer increases compare the proposed BSON long with the stored snapshot inside the write predicate, then append the reading in that transaction. Service timeline events remain a proposal: append them atomically with the corresponding mutation and handle retries without duplicate effects.

Store current odometer and the last completed-service baselines on `vehicles` for threshold checks without replaying history. `odometerReadings` and `serviceEvents` retain provenance; transactions must keep snapshots, history and timeline consistent. Store effective due time on the record so late reconciliation does not restart grace.

## 100× hypothesis, not a measurement

Scoped description search plus filtered totals and sort/paging, followed by dashboard aggregations, are likely pressure points as records/events grow. Test representative 1× and 100× data with `explain("executionStats")` and p95/failure rates. Compare equality–sort–range index candidates, measure keys and documents examined, and consider keyset pagination for deep pages if the UI contract permits. Measure before caching; any cache needs explicit authorization, invalidation, and staleness rules.
