# Split hosting

This is a parallel deployment. It does not replace the live demo at `https://undergod.taile60cea.ts.net:8443`, the `fleet-fm031` containers, or their data. Do not enable Funnel, install the systemd unit, or create Atlas resources until Codex confirms the cutover.

## Vercel

The repo root `vercel.json` builds only `@fleet/web` and rewrites `/api/v1/:path*` to `https://undergod.taile60cea.ts.net:10000/api/v1/:path*`. Hash routes stay on Vercel. The rewrite is the browser's same origin: cookies, `Origin`, and `X-Fleet-Request` are sent to Vercel and must be forwarded to Oracle. `Set-Cookie` must come back unchanged and without a `Domain` attribute.

Set Oracle `APP_ORIGIN` to the exact Vercel origin, including `https` and no path or trailing slash. A Funnel origin will fail the login CSRF check. The service-history download is a same-origin link to `/api/v1/service-records/export.csv`, so that path must remain inside the rewrite. Query strings are part of the request and must be forwarded with it.

Port 10000 is an already allowed Funnel port and was unused on 2026-12-10. Port 443 was also unused. Port 8443 is the live demo and is not the rewrite target.

## Oracle

Use a new system account and directory. Do not reuse `/home/ubuntu/fleet-fm031` or port 3010.

```sh
sudo useradd --system --home-dir /opt/fleet-split --shell /usr/sbin/nologin fleet-split
sudo mkdir -p /opt/fleet-split/secrets
sudo chown fleet-split:fleet-split /opt/fleet-split /opt/fleet-split/secrets
sudo chmod 700 /opt/fleet-split/secrets
```

Install Node 24.23.0 under `/opt/fleet-split/.node`. Do not replace the VM's existing Node. Copy this snapshot, run `npm ci` and `npm run build` there, and install `deploy/split/fleet-api.service`. The unit binds `127.0.0.1:3011` after the environment file, so the secret file cannot move the listener onto the live port. The process still needs `apps/web/dist` because the current server checks for that build before it listens.

When Codex enables ingress, proxy only `127.0.0.1:3011` with `sudo tailscale funnel --bg --https=10000 http://127.0.0.1:3011`. Do not change the 8443 route.

## Atlas

Superseded by [docs/postgresql-parity.md](../../docs/postgresql-parity.md). Do not create an Atlas cluster or ask for Atlas credentials. The notes below are the rejected plan.

Create a new `fleet_demo` database. Do not copy the live demo database. Use two principals:

- The migration principal can create collections and indexes, run `npm run db:migrate -w @fleet/api`, and run `npm run db:seed-demo -w @fleet/api` once with new synthetic passwords. It is not the systemd identity.
- The runtime principal is the only user in `/opt/fleet-split/secrets/api.env`. Its only role is the Atlas custom role `fleetRuntime`, with no inherited roles. Do not run `db:provision-role` against Atlas. Atlas rolls back `createRole` and `updateRole`.

Map the grants in `apps/api/src/db/runtime-role.ts` to these Atlas actions on that database only:

| Collection | Atlas actions |
| --- | --- |
| `users` | `FIND` |
| `sessions` | `FIND`, `INSERT`, `REMOVE` |
| `vehicles` | `FIND`, `INSERT`, `UPDATE` |
| `odometerReadings` | `FIND`, `INSERT` |
| `serviceEvents` | `FIND`, `INSERT` |
| `serviceRecords` | `FIND`, `INSERT`, `UPDATE` |
| `assignments` | `FIND`, `INSERT`, `REMOVE` |
| `alertDismissals` | `FIND`, `INSERT` |

Allow only the VM's current public address, `84.235.252.145/32`, and recheck it from the VM before saving the rule. Do not add `0.0.0.0/0`.
