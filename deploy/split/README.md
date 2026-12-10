# Split hosting

This is a parallel deployment. It does not replace the live demo at `https://undergod.taile60cea.ts.net:8443`, the `fleet-fm031` containers, or their data. Funnel port 10000 and `fleet-split-api.service` are the staging path. Do not change the 8443 route or point the live process at PostgreSQL. Atlas provisioning remains rejected.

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

Staging is the verified public application. Native PostgreSQL 16.16 still listens only on `127.0.0.1:5432` and remains available for rollback. The running API does not use it. The Neon owner applied the migrations on the direct TLS host. The systemd identity is the SQL-created `fleet_app` role, stored only in `/opt/fleet-split/secrets/api.env`. The previous environment file is `api.env.native-pg`. The previous tree is `/opt/fleet-split.rollback-22ac093`. Neither file is in Git.

The migration principal ran `db:migrate:pg` twice, `db:provision-role:pg`, and `db:seed-demo:pg` twice on the loopback database. The second migration had nothing pending. The systemd unit `fleet-split-api.service` now runs the audited snapshot as `fleet-split` on `127.0.0.1:3011` with `FLEET_STORE=postgresql` and the Neon `fleet_app` URL. Node 24.23.0 and npm 11.21.3 live under `/opt/fleet-split/.node` and do not replace the VM Node. Funnel port 10000 proxies only that listener. Funnel port 8443 still proxies `127.0.0.1:3010`.

Vercel project `fleet-maintenance-pg-staging` has no Git connection. Its stable origin is `https://fleet-maintenance-pg-staging.vercel.app`. `APP_ORIGIN` is that origin. The production build needed `npm_config_engine_strict=false` because Vercel supplied Node 24.24.0 and the snapshot requires 24.23.0. That setting is on the Vercel project, not in the reviewed source.

`npm audit` reports no vulnerabilities after the Effect `3.22.1` override. The same chain was present in `effect@3.20.0` before that pin. A static import walk of `apps/api/dist/server.js` and the PostgreSQL runtime loads `@prisma/client`, `@prisma/adapter-pg`, and `pg`, and does not load `effect`, `@prisma/config`, or the Prisma CLI. The running service was rebuilt from that lockfile. The 8443 MongoDB service was not upgraded or restarted.

Rollback to the previous native PostgreSQL staging is restoring `/opt/fleet-split.rollback-22ac093` and `/opt/fleet-split/secrets/api.env.native-pg`, then restarting only `fleet-split-api.service`. Stopping that service and turning off Funnel port 10000 takes the public PostgreSQL origin offline. Do not drop the live MongoDB service, its Funnel route, or its data.
