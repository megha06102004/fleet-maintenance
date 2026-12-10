# Submission

Local release evidence is filled below. Public and live fields stay pending until a human authorizes hosting and the deployed result is observed. No demo password is stored in this file.

## Links

- **GitHub repository:** Pending. Publication has not been authorized. The existing origin remote is not a public submission URL.
- **Live application:** Pending. No host was provisioned or observed.

## Notes for the reviewer

The app is not deployed. Do not treat a missing live URL as a failed wake. After hosting is authorized, record whether the free web service sleeps and how long the first request takes. Local smoke does not use a database. The authenticated checks below used a disposable loopback replica set and were cleaned up.

## Demo credentials

The seed creates these identities. Passwords come from `FLEET_DEMO_MANAGER_PASSWORD` and `FLEET_DEMO_TECHNICIAN_PASSWORD` at seed time. They are not printed by the seed and are not in Git. Hosted values remain pending.

| Role | Email | Password |
|------|-------|----------|
| Fleet manager | manager@demo.fleet.example.test | Pending until a hosted seed is authorized and observed |
| Technician | technician@demo.fleet.example.test | Pending until a hosted seed is authorized and observed |

## Stack

| Layer | What you used | Why |
|-------|---------------|-----|
| Frontend | React 19.3.1 and Vite 8.4.1, served by Express from `apps/web/dist` | One origin keeps the session cookie and `APP_ORIGIN` on the same host. |
| Backend | Node 24.23.0 and Express 5.3.0 | The API enforces roles, transactions, and the same-origin checks. |
| Database | MongoDB 8.0.38 | The lifecycle and timeline need a replica set and multi-document transactions. |
| Hosting | Pending. The recipe is Atlas Free plus one Render Free web service. | Not provisioned. A second browser host would break the same-origin session. |

## Goal checklist

Local status only. Every deployed check is pending.

| # | Goal | Status | Notes |
|---|------|--------|-------|
| 1 | Accounts and roles | Done locally | Playwright signs in both roles. The built API returned manager and technician on the restricted runtime role. A technician vehicle request returned 403. Auth tests cover revocation. |
| 2 | Vehicles | Done locally | Playwright creates, edits, archives, restores, and reads retained history. Vehicle tests cover rollback. |
| 3 | Service records | Done locally | Playwright creates a record and edits an assigned description. Service-record tests cover create rollback and archived history. |
| 4 | Lifecycle | Done locally | Playwright books, starts, and completes one assigned record. Lifecycle tests reject illegal moves and roll back. |
| 5 | Assignments | Done locally | Playwright adds, removes, and restores an assignment across vehicles. Assignment tests cover unassignment. |
| 6 | Find records | Done locally | Playwright sends numbered search, status, and sort to the server. Search tests cover intersections and scoped totals. |
| 7 | CSV | Done locally | Playwright imports one accepted row and one rejected lower reading, and downloads `service-history.csv`. Import and export tests cover row rollback and abort after streaming starts. |
| 8 | Dashboard | Done locally | Playwright renders eight UTC weeks, including a zero week. Dashboard tests cover snapshot consistency. FM-028 measured the assignment page; the 100× sample is still diagnostic. |
| 9 | Timeline | Done locally | Playwright renders a note as text and shows no edit or delete control. Timeline tests reject edits and roll back a failed append. |
| 10 | Alerts | Done locally | Playwright dismisses one alert and shows the next cycle after completion. Overdue tests cover grace boundaries and idempotent dismissal. |

## How much time did you actually spend?

No single total was measured. [docs/plan.md](docs/plan.md) records per-increment estimates and the elapsed times that were captured. Those figures are not a hosted-release total.

## What would you do next, with another 12 hours?

Authorize and observe the documented Atlas and Render recipe, including the custom role, separate migration principal, seed, and cold start. Then measure the service-list description scan. FM-029 and FM-030 stay conditional until repeated identical reads dominate after that work.

## What are you least happy with in this codebase, and why?

The service list still collection-scans every record, and the 100× dashboard sample is two diagnostic requests rather than a stable p95. Both are recorded in [docs/schema.md](docs/schema.md). Hosting is also unproven: the local rehearsal does not show that Atlas accepted the custom role or that a free web service woke.
