# Submission

The live application was verified on 2026-12-10. A later check of the same URL still returned ready. The reviewer stack remains this MongoDB deployment. PostgreSQL staging is documented and not installed.

## Links

- **GitHub repository:** [Fleet Maintenance](https://github.com/megha06102004/fleet-maintenance)
- **Live application:** https://undergod.taile60cea.ts.net:8443

## Notes for the reviewer

Open the live URL directly. It is one Express process serving the React build and the API, so sign-in stays on that origin. The address uses Tailscale Funnel on an already allowed port. No tailnet policy or DNS change was required.

The database is a private single-node MongoDB 8.0.38 replica set on the same VM. Its port is not published. A container restart keeps the volume; loss of that one disk loses the data. There is no second replica.

`GET /api/v1/ready` returned `{"status":"ready"}` through the public URL. Both seeded roles signed in through that same URL. Independent readiness took about 1.5 seconds on the successful public run. An earlier connection timed out before reaching the app. No idle wake-up time was measured.

## Demo credentials

These are the seeded reviewer logins. Database administration passwords are not in this file.

| Role | Email | Password |
|------|-------|----------|
| Fleet manager | manager@demo.fleet.example.test | 52f0956ff853ad31c768ed30767195353dca |
| Technician | technician@demo.fleet.example.test | be7abdc83f3eca667c78a33fd805cdf86ac7 |

## Stack

| Layer | What you used | Why |
|-------|---------------|-----|
| Frontend | React 19.3.1 and Vite 8.4.1, served by Express from `apps/web/dist` | One origin keeps the session cookie and `APP_ORIGIN` on the same host. |
| Backend | Node 24.23.0 and Express 5.3.0 | The API enforces roles, transactions, and the same-origin checks. |
| Database | MongoDB 8.0.38 replica set, private to the VM | Transactions need a replica set. The runtime user is not the migration user, and the database port is closed. |
| Hosting | Oracle Always Free VM, with Tailscale Funnel HTTPS | Avoids a sleeping application platform. Funnel was already allowed on ports 443, 8443, and 10000. |

## Goal checklist

Live smoke covered readiness, both role sign-ins, technician scope, and one service lifecycle. The clean-checkout Playwright journey exercised all ten goals locally.

| # | Goal | Status | Notes |
|---|------|--------|-------|
| 1 | Accounts and roles | Done | Live sign-in returned manager and technician. Playwright and auth tests cover revocation and a technician vehicle 403. |
| 2 | Vehicles | Done locally | Playwright creates, edits, archives, restores, and reads retained history. Vehicle tests cover rollback. |
| 3 | Service records | Done locally | Playwright creates a record and edits an assigned description. Service-record tests cover create rollback and archived history. |
| 4 | Lifecycle | Done | I booked, started, and completed a record through the live API. The lifecycle tests cover rejected transitions and rollback. |
| 5 | Assignments | Done locally | Playwright adds, removes, and restores an assignment across vehicles. Assignment tests cover unassignment. |
| 6 | Find records | Done locally | Playwright sends numbered search, status, and sort to the server. Search tests cover intersections and scoped totals. |
| 7 | CSV | Done locally | Playwright imports one accepted row and one rejected lower reading, and downloads `service-history.csv`. Import and export tests cover row rollback and abort after streaming starts. |
| 8 | Dashboard | Done locally | Playwright renders eight UTC weeks, including a zero week. Dashboard tests cover snapshot consistency. The 100× sample is still diagnostic. |
| 9 | Timeline | Done locally | Playwright renders a note as text and shows no edit or delete control. Timeline tests reject edits and roll back a failed append. |
| 10 | Alerts | Done locally | Playwright dismisses one alert and shows the next cycle after completion. Overdue tests cover grace boundaries and idempotent dismissal. |

## How much time did you actually spend?

No single total was measured. [docs/plan.md](docs/plan.md) records per-increment estimates and the elapsed times that were captured.

## What would you do next, with another 12 hours?

Measure the service-list description scan and a larger dashboard sample. Add a second database node if this deployment has to survive loss of the one VM disk. FM-029 and FM-030 stay conditional until repeated identical reads dominate after that work.

## What are you least happy with in this codebase, and why?

The service list still collection-scans every record, and the 100× dashboard sample is two diagnostic requests rather than a stable p95. Both are recorded in [docs/schema.md](docs/schema.md). The live database is also a single node: the volume survives a container restart, not loss of the VM disk.
