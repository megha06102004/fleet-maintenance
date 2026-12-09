# Project context

[README.md](../README.md) governs the ten required goals. This is an acceptance map, not a completion report. No application goals were implemented in FM-001.

| Goal | Required behavior and planned evidence |
| --- | --- |
| 1. Accounts and roles | Server-enforced manager and assigned-technician access. FM-021 adds the React sign-in, HttpOnly session rehydration, sign-out, and role-specific navigation. |
| 2. Vehicles | FM-022 connects manager fleet browsing, create/edit, archive/restore, and vehicle history to the React shell. |
| 3. Service records | One vehicle per record; managers create, assigned technicians can edit descriptions, and the vehicle shows service history. Verify allowed and denied writes. |
| 4. Lifecycle | Due → Booked → In Service → Completed. Either threshold (including equality) triggers Due. Booking needs date and technician; overdue means still Due past grace. Reject illegal moves with reasons; completion resets both baselines. Test simultaneous triggers, duplicates and illegal moves. |
| 5. Assignments | Managers alone change the many-to-many assignments. Technicians see their assignments across vehicles. Verify visibility on unassignment. |
| 6. Find records | FM-016 covers the v1 API: literal case-insensitive search, intersecting filters, deterministic sort and role-scoped totals. Legacy cursor callers still work. The frontend list is separate. |
| 7. CSV | FM-017 adds bounded manager odometer import with independent row results; FM-018 adds manager service-history export with spreadsheet-safe text and disconnect cleanup. FM-022 connects CSV import and row results to the fleet screen. The export control is pending. |
| 8. Dashboard | FM-020 provides manager-only headline counts, status and technician breakdowns, and eight Monday-start UTC completion buckets from one snapshot. The dashboard UI is pending. |
| 9. Timeline | Immutable creation, status changes with old/new values and actor, assignments/unassignments and notes. Check order, contents, atomicity and non-editability. |
| 10. Alerts | FM-019 provides the manager-only overdue API with grace and dismissal. FM-021 displays the badge total in manager navigation; the alerts screen is pending. |

## Open decisions before dependent work

- **Intervals and lifecycle:** fleet timezone, units, initial date/odometer baseline; effective due time versus reconciliation time; manual/repair records versus preventive cycles; interval edits and archive/restore while work is open; completion date and odometer when a newer reading exists; retries and duplicate completion behavior.
- **Access:** transition and update matrix (including starts, completions and notes), removal of the last technician from booked/active work, and technician visibility for archived vehicles, dashboard, alerts and exports. Existing role restrictions in the README still apply.
- **Reconciliation and alerts:** verify catch-up on the chosen sleeping host and connect the alerts view and badge to the API.
- **CSV and reporting:** identifier and duplicate-row policy, equal readings, replay, archived vehicles and file limits; reporting timezone, week start and partial weeks, Due/overdue overlap and multi-assignee counting.
