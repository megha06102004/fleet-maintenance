# Schema

## Proposed collections (no migrations yet)

Candidate BSON types follow. Each collection has an `_id:ObjectId`; references use `ObjectId`, timestamps use BSON `date`, and integer odometer/distance values are proposed as `long` in the agreed base unit. Nullability, field names, and the complete index set must be verified at implementation.

| Collection | Proposed fields beyond `_id` | Ownership and candidate constraints / indexes |
| --- | --- | --- |
| `users` | `emailNormalized:string`, `passwordHash:string`, `role:string` | Unique normalized email; validator restricts role to manager or technician. |
| `sessions` | `userId:ObjectId`, `tokenHash:string`, `expiresAt:date` | User 1:N sessions; unique token hash, lookup by `userId` for revocation, TTL index on `expiresAt` for cleanup. The application checks expiry on every use. |
| `vehicles` | `registrationNormalized:string`, `make:string`, `model:string`, `odometer:long`, `intervalDays:int`, `intervalDistance:long`, `baselineAt:date`, `baselineOdometer:long`, `archivedAt:date/null` | Unique normalized registration unless reuse is approved; positive intervals; archive is not deletion. |
| `odometerReadings` | `vehicleId:ObjectId`, `value:long`, `effectiveAt:date`, `recordedAt:date`, `actorId:ObjectId`, `source:string` | Vehicle 1:N readings; index vehicle plus timestamp and ID for history. Coordinate insert with the current snapshot update. |
| `serviceRecords` | `vehicleId:ObjectId`, `description:string`, `kind:string`, `status:string`, `version:int`, `dueAt:date/null`, `scheduledAt:date/null`, `completedAt:date/null`, `completedOdometer:long/null`, `updatedAt:date` | Vehicle 1:N records; validate status/field shape and index history by vehicle. Consider a partial unique index for one active preventive record per vehicle, pending the repair/manual-work decision. |
| `assignments` | `serviceRecordId:ObjectId`, `technicianId:ObjectId`, `assignedAt:date` | Service records N:M technicians; unique pair, reverse index by technician and record. |
| `serviceEvents` | `serviceRecordId:ObjectId`, `sequence:long`, `actorId:ObjectId/null`, `type:string`, `occurredAt:date`, `details:object` | Record 1:N ordered events; unique record/sequence, with typed details for status old/new values, notes, and assignment events. Proposed runtime role allows read/insert, not update/delete; separate migration principal. |
| `alertDismissals` | `serviceRecordId:ObjectId`, `dismissedBy:ObjectId`, `dismissedAt:date` | Candidate unique cycle identity using the preventive record ID, subject to cycle policy; a later cycle gets a new identity. |

## Enforcement and denormalization

Use database validators and unique indexes for durable field and identity constraints. Enforce cross-document references, technician role eligibility, viewer scope, and allowed transitions in application services; guard state-changing writes with database predicates and transactions. A conditional update compares each odometer write with the latest committed reading, not a value read earlier. Append audit events atomically with the corresponding mutation and handle retries without duplicate effects. These are candidate constraints, not implemented guarantees.

Store current odometer and the last completed-service baselines on `vehicles` for threshold checks without replaying history. `odometerReadings` and `serviceEvents` retain provenance; transactions must keep snapshots, history and timeline consistent. Store effective due time on the record so late reconciliation does not restart grace.

## 100× hypothesis, not a measurement

Scoped description search plus filtered totals and sort/paging, followed by dashboard aggregations, are likely pressure points as records/events grow. Test representative 1× and 100× data with `explain("executionStats")` and p95/failure rates. Compare equality–sort–range index candidates, measure keys and documents examined, and consider keyset pagination for deep pages if the UI contract permits. Measure before caching; any cache needs explicit authorization, invalidation, and staleness rules.
