# Split hosting

This is a parallel deployment. It does not replace the live demo at `https://undergod.taile60cea.ts.net:8443`, the `fleet-fm031` containers, or their data. Do not enable Funnel, install the systemd unit, or point the live process at PostgreSQL. Atlas provisioning remains rejected.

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

## PostgreSQL

This staging layout is not installed. No Vercel project is connected, and no hosted PostgreSQL account has been chosen. Those choices remain pending. Use a native PostgreSQL service on the VM, on its own loopback port. Do not use Docker, and do not copy the live demo database.

Create a fresh database named `fleet_demo` or `fleet_demo_<suffix>`. A migration principal runs these commands before the service starts. They do not run at startup and do not print the URI or passwords:

```sh
npm run db:migrate:pg -w @fleet/api
npm run db:provision-role:pg -w @fleet/api
npm run db:seed-demo:pg -w @fleet/api
```

The systemd identity is the login role `fleet_app`. It inherits `fleet_runtime` and is not a superuser. Put only that role's URL in `/opt/fleet-split/secrets/api.env`, with `FLEET_STORE=postgresql` and `APP_ORIGIN` set to the exact public origin. Do not set `FLEET_STORE` on the live 8443 process.

`npm run build` runs `prisma generate` and then compiles. `@prisma/client`, `@prisma/adapter-pg`, and `pg` are runtime dependencies. The Prisma CLI stays a development dependency, so `npm ci --omit=dev` cannot generate the client. Staging uses a full `npm ci` and `npm run build`, then the unit starts `apps/api/dist/server.js`. The listener stays on `127.0.0.1:3011`. If Codex later enables ingress, proxy that port on Funnel port 10000. Do not change the 8443 route.

Rollback is unsetting `FLEET_STORE` and restoring `MONGODB_URI` and `MONGODB_DATABASE`. Do not drop the live MongoDB service, its Funnel route, or its data.
