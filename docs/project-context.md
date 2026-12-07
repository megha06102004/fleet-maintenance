# Project context

[README.md](../README.md) governs the ten required goals. This is an acceptance map, not a completion report. No application goals were implemented in FM-001.

| Goal | Required behavior and planned evidence |
| --- | --- |
| 1. Accounts and roles | Email/password; server-enforced manager and assigned-technician access. Exercise both roles, unauthenticated requests, and denied direct/list/timeline access. |
| 2. Vehicles | Manager creates and edits registration, make/model, odometer and both intervals; archive hides by default without removing history; restore returns it. |
| 3. Service records | One vehicle per record; managers create, assigned technicians can edit descriptions, and the vehicle shows service history. Verify allowed and denied writes. |
| 4. Lifecycle | Due → Booked → In Service → Completed. Either threshold (including equality) triggers Due. Booking needs date and technician; overdue means still Due past grace. Reject illegal moves with reasons; completion resets both baselines. Test simultaneous triggers, duplicates and illegal moves. |
| 5. Assignments | Managers alone change the many-to-many assignments. Technicians see their assignments across vehicles. Verify visibility on unassignment. |
| 6. Find records | Server-side description search, vehicle/status/technician filters, scheduled date/status/last update sorts and paginated total. Verify ties, empty pages and consistent authorization for results and totals. |
| 7. CSV | Manager odometer import reports row-level results, rejects decreases against the latest reading and applies valid rows independently. Export service history with vehicles, dates and status. Test malformed/duplicate rows and safe CSV output. |
| 8. Dashboard | Headline vehicles Due, In Service and overdue, plus services completed this week; status and technician breakdowns and eight weeks of completions. Test boundaries, distinct vehicle counts and zero weeks. |
| 9. Timeline | Immutable creation, status changes with old/new values and actor, assignments/unassignments and notes. Check order, contents, atomicity and non-editability. |
| 10. Alerts | Overdue list and navigation count; manager dismissal for the current cycle only. Check grace boundary, badge/list agreement and reappearance in a later cycle. |

## Open decisions before dependent work

- **Intervals and lifecycle:** fleet timezone, units, initial date/odometer baseline and grace default; effective due time versus reconciliation time; manual/repair records versus preventive cycles; interval edits and archive/restore while work is open; completion date and odometer when a newer reading exists; retries and duplicate completion behavior.
- **Access:** transition and update matrix (including starts, completions and notes), removal of the last technician from booked/active work, and technician visibility for archived vehicles, dashboard, alerts and exports. Existing role restrictions in the README still apply.
- **Reconciliation and alerts:** date-driven scheduling and catch-up on a sleeping host, per-cycle dismissal identity, and consistent badge/list filtering.
- **CSV, search and reporting:** identifier and duplicate-row policy, equal readings, replay, archived vehicles and file limits; token versus substring search, sort/null and paging semantics; reporting timezone, week start and partial weeks, Due/overdue overlap and multi-assignee counting.
