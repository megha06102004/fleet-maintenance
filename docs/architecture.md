# Architecture

## Implemented foundation

MERN (MongoDB, Express, React, Node.js) is confirmed. FM-002 implements the HTTP foundation. FM-003 adds a MongoDB development fixture and a separately invoked migration; HTTP startup and liveness still do not connect to MongoDB. The [project context](project-context.md) tracks requirements and open product rules.

npm workspaces separate `apps/web` (React/Vite) and `apps/api` (Express 5); both use TypeScript and share the root lockfile. The development browser sends a relative `GET /api/v1/health` to Vite, which proxies `/api` to Express. In the built path Express serves both the React build and API on one origin. Express returns HTTP 200 with `{"status":"ok"}` and marks the result non-cacheable; unknown routes under `/api` return a JSON 404. The screen shows loading, the live API status, or a readable error. This is HTTP liveness only.

## HTTP API v1 contract

The [OpenAPI 3.1.1 description](openapi-v1.json) documents the implemented public `GET /api/v1/health`. Its server base is `/`, with the full versioned path on the operation. Express also supports `HEAD` on the same route: the same status and headers, without a body.

The operation accepts no query parameters. An empty query (including a bare `?`) preserves the HTTP 200 JSON payload and `Cache-Control: no-store`. If a query parameter is present, route-local Zod validation returns HTTP 400 `application/problem+json` with `type: about:blank`, `title: Bad Request`, `status: 400`, `code: INVALID_QUERY`, and a fixed detail. No input or stack trace is reflected. Unknown API paths and unsupported methods still return the existing generic JSON 404; route matching remains case-sensitive.

For future protected operations, use 401 for a missing or invalid session and 403 when an authenticated caller lacks permission. Use the reusable `Problem` schema in the OpenAPI document for those errors. The session mechanism and any authentication challenge details belong to the authentication phase; health remains public, and no protected operations are listed yet.

References: [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html), [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html), and [Zod](https://zod.dev/api).

## Local commands

From the repository root, use `nvm install` if the pinned runtime is absent, then `nvm use`. Use Node 24.23.0 and npm 11.21.3 (`node --version`, `npm --version`; if needed, select npm 11.21.3 with `npm install --global npm@11.21.3` while the pinned Node is active).

| Command | Result |
| --- | --- |
| `npm ci` | Install both workspaces from the root lockfile. |
| `npm run lint` | Run ESLint flat-config checks on application source, Vite config, scripts, and MongoDB integration tests. Warnings fail the check. |
| `npm run dev` | Start Vite on `http://127.0.0.1:5173` and Express on loopback port `3000`; override with `WEB_PORT` and `PORT`. |
| `npm run typecheck` | Check both TypeScript workspaces. |
| `npm run build` | Compile Express and bundle the React app. |
| `npm start` | Serve the completed build on `http://127.0.0.1:3000`; override `HOST` and `PORT`. |
| `npm run smoke` | Build and verify the HTML/module entry, OpenAPI health examples and media types, HTTP 200/400/404, and HEAD through the Vite proxy and Express production origin. No database or browser dependency. |

## Local MongoDB replica set

`compose.yaml` pins the official `mongo:8.0.34` image, matching the candidate demo's MongoDB major version. It persists data in the `mongo-data` named volume. Its health check initializes `rs0` only when uninitialized and succeeds only once the member is writable. The replica member advertises `mongo:27017` on the Compose network; host clients use `directConnection=true` because they cannot resolve that service name. This fixture has no authentication; use only for local development, not shared networks or deployment. The published port is loopback-only.

From the repository root, with the pinned Node/npm and a running Docker daemon:

```sh
docker compose config --quiet
docker compose up -d --wait --wait-timeout 90 mongo
export MONGODB_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
MONGODB_DATABASE=fleet_maintenance_dev npm run db:migrate -w @fleet/api
MONGODB_TEST_URI="$MONGODB_URI" npm run test:mongo -w @fleet/api
```

`--wait` blocks until writable primary readiness or fails within the stated budget; inspect `docker compose logs mongo` if it fails. `docker compose down` stops the fixture and retains the volume. The migration requires an explicit URI and database name. The integration test accepts only a loopback `rs0` URI in the format above, verifies exact server version and primary status, then creates and drops an isolated random database. It does not use the development database as a test target.

Verification used two environments: Compose CLI v5.5.1 validated the manifest and loopback mapping, but its Docker daemon was unavailable and container startup was not run. The integration suite ran against the native MongoDB 8.0.34 fixture on `127.0.0.1:37117`, using `mongodb://127.0.0.1:37117/?replicaSet=rs0&directConnection=true`. It verified the writable primary, users migration and constraints, and atomic commit and rollback across two collections. See the [schema](schema.md) for migration behavior.

References: [Node driver connection targets](https://www.mongodb.com/docs/drivers/node/current/connect/connection-targets/) and [transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/).

## Continuous integration

The [CI workflow](../.github/workflows/ci.yml) runs one Ubuntu 24.04 job with a 15-minute limit for pull requests targeting `main`, pushes to `main`, and manual dispatch. It grants only `contents: read`, does not persist checkout credentials, pins both actions by commit, and uses no repository secrets or deployment steps. Node comes from `.nvmrc`; the root engine checks enforce the bundled npm version. The workflow disables package-manager caching and uses `npm ci`, lint, typecheck, and the smoke command's built-in build.

After HTTP smoke, CI starts the existing Compose MongoDB service under a project name unique to the run attempt. It waits at most 90 seconds for health, shows Mongo logs if startup fails, passes the loopback URI only to the integration step, and removes the job's volume after a startup attempt even when startup or tests fail. Both local reviews used clean snapshots and a native MongoDB 8.0.34 `rs0` fixture on port `37117`. `actionlint` and `docker compose config --quiet` passed. A hosted Actions run still needs to verify container startup and teardown.

## Proposed next pieces

Add identity, fleet, servicing, and reporting modules only as their behavior lands. Express will own validation and authorization; the client will never connect directly to MongoDB. The migration and integration suite use the official MongoDB Node.js driver, pinned at 7.10.0 in the API workspace.

Proposed runtime: MongoDB persists sessions and fleet data, so an API process can restart without losing them. Use a replica-set-capable setup to verify transactions. Opaque cookie sessions with server-side expiry/revocation and CSRF protection are candidates. Apply the same authorization scope to details, lists, totals, timelines, and other role-visible projections. Check mileage on accepted writes and make date reconciliation bounded, idempotent, and callable on startup or on demand. Preserve effective due time across downtime; a separately deployed worker is an option only if a sleeping host cannot meet the agreed timing requirement.

Atlas Free plus a single Render Free web service is a candidate topology, not a deployment decision. Check runtime compatibility, transaction support, scoped database roles, and wake behavior before provisioning. Report cold-start behavior separately from steady-state performance.

## Proposed request path: complete a service

1. The client submits a completion request to Express with the record version and completion details.
2. Express validates the session, request, role, and current assignment as applicable. It permits completion only from In Service and explains illegal transitions. The exact permission matrix and stale-reading policy are open.
3. The service uses a version-guarded MongoDB transaction to write Completed, reset both vehicle service baselines, and append the actor and old/new values to the timeline. Coordinate concurrent assignment changes if they invalidate authorization. Keep retryable writes free of external side effects.
4. After commit the API returns the result; the client refreshes the record, vehicle history, and affected dashboard/alert data. Verify the path for both roles and for conflicting writes.

## Scope boundaries

The persistence implementation stops at the local fixture and `users` migration. FM-005 adds verification only, without changing application behavior. Authentication, password hashing, other domain collections, runtime database wiring, and deployment remain out of scope. The modular monolith avoids separate services and speculative caching so the core lifecycle and access rules can be proven first. Record stretch features and any cuts separately from deferred work.
