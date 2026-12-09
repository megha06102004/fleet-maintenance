# Project context

[README.md](../README.md) governs the ten required goals. This is an acceptance map, not a completion report. No application goals were implemented in FM-001.

| Goal | Required behavior and planned evidence |
| --- | --- |
| 1. Accounts and roles | Server-enforced manager and assigned-technician access. FM-021 adds the React sign-in, HttpOnly session rehydration, sign-out, and role-specific navigation. |
| 2. Vehicles | FM-022 connects manager fleet browsing, create/edit, archive/restore, and vehicle history to the React shell. |
| 3. Service records | FM-023 connects manager create and technician description edits to the role-scoped queue. Vehicle history remains on the manager fleet screen. |
| 4. Lifecycle | FM-023 connects manager booking and assigned-technician start and completion, with UTC-labeled times. The server still rejects illegal moves. |
| 5. Assignments | FM-023 lets a manager page, add, and remove assignments from the shared technician directory. Technicians see assigned work across vehicles and lose it after unassignment. |
| 6. Find records | FM-016 covers the v1 API. FM-023 puts those filters, sorts, and numbered pages in the role-specific hash. |
| 7. CSV | FM-017 adds bounded manager odometer import with independent row results; FM-018 adds manager service-history export with spreadsheet-safe text and disconnect cleanup. FM-022 connects CSV import and row results to the fleet screen. FM-024 links the manager dashboard to the streamed export. |
| 8. Dashboard | FM-020 provides manager-only headline counts, status and technician breakdowns, and eight Monday-start UTC completion buckets from one snapshot. FM-024 shows those values, including zero weeks and zero assignment counts, without recomputing them. |
| 9. Timeline | FM-023A exposes role-scoped immutable history with sequence pagination and transactional note append. FM-023 shows that history and appends notes from the service queue. |
| 10. Alerts | FM-019 provides the manager-only overdue API with grace and dismissal. FM-021 displays the badge total in manager navigation. FM-024 pages that list, dismisses one cycle, and refreshes the badge from the server total. FM-025 maps the browser and mounted evidence for all ten goals. |

## Open decisions before dependent work

- **Intervals and lifecycle:** fleet timezone, units, initial date/odometer baseline; effective due time versus reconciliation time; manual/repair records versus preventive cycles; interval edits and archive/restore while work is open; completion date and odometer when a newer reading exists; retries and duplicate completion behavior.
- **Access:** transition and update matrix (including starts, completions and notes), removal of the last technician from booked/active work, and technician visibility for archived vehicles, dashboard, alerts and exports. Existing role restrictions in the README still apply.
- **Reconciliation and alerts:** verify catch-up on the chosen sleeping host and connect the alerts view and badge to the API.
- **CSV and reporting:** identifier and duplicate-row policy, equal readings, replay, archived vehicles and file limits; reporting timezone, week start and partial weeks, Due/overdue overlap and multi-assignee counting.
