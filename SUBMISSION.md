# Submission

The public application was verified on 2026-12-10. It is the Vercel origin backed by Neon Free and the Oracle API. The earlier MongoDB reviewer at port 8443 still returns ready and was not changed.

## Links

- **GitHub repository:** [Fleet Maintenance](https://github.com/megha06102004/fleet-maintenance)
- **Live application:** https://fleet-maintenance-pg-staging.vercel.app

## Notes for the reviewer

Open the live URL directly. Vercel serves the React build and rewrites `/api/v1` to the Oracle API, so sign-in stays on that origin. The address does not require a tailnet client.

The database is Neon Free, PostgreSQL 18, in Singapore, project `fleet-maintenance` (`orange-recipe-77995334`), database `fleet_demo`. The API uses a restricted `fleet_app` role. It is not the Neon owner and is not a member of `neon_superuser`. The owner connection is not published. Neon Free can suspend an idle compute; this check did not wait for a suspend. The project setting shows a suspend timeout of 0. The first public ready request after the API restart took 2.269 seconds, and a later ready request took 1.340 seconds. Those are warm-compute observations, not an idle wake-up.

The previous reviewer URL `https://undergod.taile60cea.ts.net:8443/api/v1/ready` returned 200 before and after this change. Its MongoDB stack and credentials were not modified. Use the URL and credentials in this file for review.

## Demo credentials

These are the seeded reviewer logins for the live URL. Database administration passwords are not in this file.

| Role | Email | Password |
|------|-------|----------|
| Fleet manager | manager@demo.fleet.example.test | 1aad9d50afded0234974281b645c8352887f |
| Technician | technician@demo.fleet.example.test | 0451f51a5342dba9836ace45272af3c55c0b |

## Stack

| Layer | What you used | Why |
|-------|---------------|-----|
| Frontend | React 19.3.1 and Vite 8.4.1 on Vercel | The stable origin keeps the session cookie and `APP_ORIGIN` together. The CSS and script hashes were already deployed, so this increment did not create a new Vercel deployment. |
| Backend | Node 24.23.0 and Express 5.3.0 | The API enforces roles, transactions, and the same-origin checks. It runs as `fleet-split-api.service` on the Oracle VM, loopback port 3011. |
| Database | Neon Free, PostgreSQL 18, Singapore | The runtime role can serve the app and cannot write users or mutate service events. Prisma 7.10.1 owns the schema. |
| Hosting | Vercel, Oracle Always Free VM, and Tailscale Funnel HTTPS on port 10000 | The frontend stays on Vercel. Funnel was already allowed. The 8443 route still reaches the unchanged MongoDB demo. |

## Goal checklist

Live checks used the Vercel origin. Local PostgreSQL and MongoDB tests cover the cases that were not repeated in the browser.

| # | Goal | Status | Notes |
|---|------|--------|-------|
| 1 | Accounts and roles | Done | Live Chrome sign-in and reload passed for both roles. A technician vehicle request returned 403. |
| 2 | Vehicles | Done | The live API created and archived one disposable vehicle. It was present on Neon and absent from the loopback database. |
| 3 | Service records | Done | The live API created one record on that vehicle. Local tests cover create rollback and archived history. |
| 4 | Lifecycle | Done | The live API booked, started, and completed that record. Local tests cover rejected transitions and rollback. |
| 5 | Assignments | Done | The live booking assigned the seeded technician. Local tests cover unassignment. |
| 6 | Find records | Done | The live API and browser filtered Overdue records with status due. The API returned one row. |
| 7 | CSV | Done | Live import returned 1 updated and 1 rejected. The live export included the disposable registration. |
| 8 | Dashboard | Done | The live manager dashboard returned 200 and rendered in Chrome. Snapshot and aggregate consistency are covered by local PostgreSQL tests. |
| 9 | Timeline | Done | The live technician fetched the completed record timeline. Local Playwright adds a note and verifies the available controls. |
| 10 | Alerts | Done locally | Local Playwright dismisses one alert and shows the next cycle. This public check did not dismiss an alert. |

## How much time did you actually spend?

No single total was measured. [docs/plan.md](docs/plan.md) records per-increment estimates and the elapsed times that were captured.

## What would you do next, with another 12 hours?

Measure the service-list description scan and a larger dashboard sample on PostgreSQL. Confirm an idle Neon wake instead of only the warm ready times above. FM-029 and FM-030 stay conditional until repeated identical reads dominate after that work.

## What are you least happy with in this codebase, and why?

The service list still collection-scans every record, and the 100× dashboard sample is two diagnostic requests rather than a stable p95. Both are recorded in [docs/schema.md](docs/schema.md). The public API also depends on one Oracle VM and Funnel port 10000. Neon keeps the database off that disk, but the API does not.
