# Architecture

## Implemented foundation

MERN (MongoDB, Express, React, Node.js) is confirmed. FM-002 implements the HTTP foundation; MongoDB is not connected. The [project context](project-context.md) tracks requirements and open product rules.

npm workspaces separate `apps/web` (React/Vite) and `apps/api` (Express 5); both use TypeScript and share the root lockfile. The development browser sends a relative `GET /api/v1/health` to Vite, which proxies `/api` to Express. In the built path Express serves both the React build and API on one origin. Express returns HTTP 200 with `{"status":"ok"}` and marks the result non-cacheable; unknown routes under `/api` return a JSON 404. The screen shows loading, the live API status, or a readable error. This is HTTP liveness only.

## Local commands

From the repository root, use `nvm install` if the pinned runtime is absent, then `nvm use`. Use Node 24.23.0 and npm 11.21.3 (`node --version`, `npm --version`; if needed, select npm 11.21.3 with `npm install --global npm@11.21.3` while the pinned Node is active).

| Command | Result |
| --- | --- |
| `npm ci` | Install both workspaces from the root lockfile. |
| `npm run dev` | Start Vite on `http://127.0.0.1:5173` and Express on loopback port `3000`; override with `WEB_PORT` and `PORT`. |
| `npm run typecheck` | Check both TypeScript workspaces. |
| `npm run build` | Compile Express and bundle the React app. |
| `npm start` | Serve the completed build on `http://127.0.0.1:3000`; override `HOST` and `PORT`. |
| `npm run smoke` | Build, start both paths on local test ports, and check the HTML/module entry, identical health contract, and JSON 404 handling. No database or browser dependency. |

## Proposed next pieces

Add identity, fleet, servicing, and reporting modules only as their behavior lands. Express will own validation and authorization; the client will never connect directly to MongoDB. The official Node driver is a candidate.

Proposed runtime: MongoDB persists sessions and fleet data, so an API process can restart without losing them. Use a replica-set-capable setup to verify transactions. Opaque cookie sessions with server-side expiry/revocation and CSRF protection are candidates. Apply the same authorization scope to details, lists, totals, timelines, and other role-visible projections. Check mileage on accepted writes and make date reconciliation bounded, idempotent, and callable on startup or on demand. Preserve effective due time across downtime; a separately deployed worker is an option only if a sleeping host cannot meet the agreed timing requirement.

Atlas Free plus a single Render Free web service is a candidate topology, not a deployment decision. Check runtime compatibility, transaction support, scoped database roles, and wake behavior before provisioning. Report cold-start behavior separately from steady-state performance.

## Proposed request path: complete a service

1. The client submits a completion request to Express with the record version and completion details.
2. Express validates the session, request, role, and current assignment as applicable. It permits completion only from In Service and explains illegal transitions. The exact permission matrix and stale-reading policy are open.
3. The service uses a version-guarded MongoDB transaction to write Completed, reset both vehicle service baselines, and append the actor and old/new values to the timeline. Coordinate concurrent assignment changes if they invalidate authorization. Keep retryable writes free of external side effects.
4. After commit the API returns the result; the client refreshes the record, vehicle history, and affected dashboard/alert data. Verify the path for both roles and for conflicting writes.

## Scope boundaries

FM-002 stops at the transport slice. MongoDB, migrations, authentication, fleet behavior, CI, and deployment remain out of scope. The modular monolith avoids separate services and speculative caching so the core lifecycle and access rules can be proven first. Record stretch features and any cuts separately from deferred work.
