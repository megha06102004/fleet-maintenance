# Submission

The reviewer app serves React on Vercel and runs the Express API on Oracle with Neon PostgreSQL. Public readiness and both reviewer sign-ins were rechecked on 12 December 2026.

## Links

- **GitHub repository:** [Fleet Maintenance](https://github.com/megha06102004/fleet-maintenance)
- **Live application:** https://fleet-maintenance-pg-staging.vercel.app

## Notes for the reviewer

Open the live URL in a regular browser. Sign in as manager to review the fleet, dashboard, overdue alerts, and CSV export. Sign in as technician in a separate browser profile to see their assigned service records and available lifecycle actions.

The demo contains synthetic vehicles, scheduled work, and service history. The date and distance rules use UTC and a shared fleet distance unit. The cutover checks measured warm database responses. An idle wake-up has not been measured.

## Demo credentials

These are the seeded reviewer logins for the live URL. Database administration passwords are not in this file.

| Role | Email | Password |
|------|-------|----------|
| Fleet manager | manager@demo.fleet.example.test | 1aad9d50afded0234974281b645c8352887f |
| Technician | technician@demo.fleet.example.test | 0451f51a5342dba9836ace45272af3c55c0b |

## Stack

| Layer | What you used | Why |
|-------|---------------|-----|
| Frontend | React 19.3.1 and Vite 8.4.1 on Vercel | The Vercel origin serves the UI and forwards API requests on the same origin as the session cookie. |
| Backend | Node 24.23.0 and Express 5.3.0 | Express checks access and request origin. Node.js runs the API as a systemd service on Oracle. |
| Database | Neon Free, PostgreSQL 18, Singapore | Prisma Migrate versions the schema. PostgreSQL enforces relational constraints and limits the runtime role to the operations the app needs. |
| Hosting | Vercel, Oracle Always Free VM, and Tailscale Funnel HTTPS on port 10000 | Vercel hosts the frontend and Funnel exposes the API over HTTPS. |

## Goal checklist

The checklist combines the live Vercel checks with PostgreSQL and MongoDB browser and API tests. [Build and verification evidence](docs/plan.md)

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
| 10 | Alerts | Done | The local PostgreSQL browser journey verifies the badge, dismissal, and the next cycle. The live review kept the demo alerts intact. |

## How much time did you actually spend?

I recorded elapsed time for several implementation and review windows. The complete project total was not tracked. For example, the browser review and seed increment took about 28 minutes of measured work against a 25–40 minute estimate. [Per-increment estimates and actuals](docs/plan.md)

## What would you do next, with another 12 hours?

Build a representative PostgreSQL dataset and measure the service search, dashboard aggregates, and deep pages. Use the query plans to choose an index or pagination change. Measure the live first-request latency after database idle time.

## What are you least happy with in this codebase, and why?

Manager-wide description search combines a substring match with an exact total, so a small response can still require substantial database work as history grows. The 100× measurements were diagnostic MongoDB probes. PostgreSQL scale remains unmeasured. The hosted API also has a single Oracle VM as an availability dependency. [Schema and performance evidence](docs/schema.md)

## Work after submission

The repository includes Today’s Work for both roles, readable service labels, and an opt-in PostgreSQL seed for a richer synthetic fleet. [Implementation and verification notes](docs/plan.md)
