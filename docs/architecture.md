# Architecture

## Confirmed and proposed

MERN (MongoDB, Express, React, Node.js) is confirmed. No application or runtime is in place. The [project context](project-context.md) tracks requirements and open product rules.

The proposed baseline is a TypeScript modular monolith: a React/Vite browser client, an Express 5 API on Node 24 LTS, and MongoDB with the official Node driver. npm workspaces and a pinned runtime plus lockfile are candidates. Keep domain rules in identity, fleet, servicing, and reporting modules. A single deployment origin could serve the React build and `/api/v1`, with a Vite proxy in development. Express owns validation and authorization; the client never connects directly to MongoDB.

Proposed runtime: MongoDB persists sessions and fleet data, so an API process can restart without losing them. Use a replica-set-capable setup to verify transactions. Opaque cookie sessions with server-side expiry/revocation and CSRF protection are candidates. Apply the same authorization scope to details, lists, totals, timelines, and other role-visible projections. Check mileage on accepted writes and make date reconciliation bounded, idempotent, and callable on startup or on demand. Preserve effective due time across downtime; a separately deployed worker is an option only if a sleeping host cannot meet the agreed timing requirement.

Atlas Free plus a single Render Free web service is a candidate topology, not a deployment decision. Check runtime compatibility, transaction support, scoped database roles, and wake behavior before provisioning. Report cold-start behavior separately from steady-state performance.

## Proposed request path: complete a service

1. The client submits a completion request to Express with the record version and completion details.
2. Express validates the session, request, role, and current assignment as applicable. It permits completion only from In Service and explains illegal transitions. The exact permission matrix and stale-reading policy are open.
3. The service uses a version-guarded MongoDB transaction to write Completed, reset both vehicle service baselines, and append the actor and old/new values to the timeline. Coordinate concurrent assignment changes if they invalidate authorization. Keep retryable writes free of external side effects.
4. After commit the API returns the result; the client refreshes the record, vehicle history, and affected dashboard/alert data. Verify the path for both roles and for conflicting writes.

## Scope boundaries

FM-001 deliberately stops before app scaffolding, framework installation, services, CI, or deployment. The proposed first app slice avoids separate services and speculative caching so the core lifecycle and access rules can be proven first. Stretch features and any later cuts to required goals must be recorded separately from deferred work.
