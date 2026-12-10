import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createApp } from '../apps/api/src/app.ts';
import { createAuthRuntime } from '../apps/api/src/auth/runtime.ts';
import { closeHttp, listen, readPort, registerShutdown } from '../apps/api/src/http.ts';

const host = '127.0.0.1';
const webPort = readPort('WEB_PORT', 5173);
const apiPort = readPort('PORT', 3000);
const auth = process.env.FLEET_STORE === 'postgresql'
  ? await import('../apps/api/src/db/postgres-runtime.ts').then((mod) => mod.createPostgresRuntime())
  : createAuthRuntime();
let server;
let vite;
let closingApi;

function closeApi() {
  closingApi ??= (async () => {
    try {
      if (server) await closeHttp(server);
    } finally {
      await auth?.close();
    }
  })();
  return closingApi;
}

try {
  const listener = await listen(createApp(undefined, auth?.deps), host, apiPort);
  server = listener.server;
  vite = await createServer({
    root: fileURLToPath(new URL('../apps/web/', import.meta.url)),
    // A bundled temporary config makes Node watch mode restart on its removal.
    configLoader: 'native',
    // Vite handles SIGTERM itself and awaits closeServer hooks before exiting.
    plugins: [{
      name: 'fleet-api-shutdown',
      closeServer: ({ reason }) => reason === 'close' ? closeApi() : undefined,
    }],
    server: {
      host,
      port: webPort,
      strictPort: true,
      cors: false,
      proxy: { '^/api(?:/|\\?|$)': `http://${host}:${listener.port}` },
    },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Expected a Vite TCP listener');
  registerShutdown(() => vite.close());
  console.log(`Listening at http://${host}:${address.port}`);
} catch (error) {
  try {
    await vite?.close();
  } finally {
    await closeApi();
  }
  throw error;
}