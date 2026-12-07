import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createApp } from '../apps/api/src/app.ts';
import { listen, readPort } from '../apps/api/src/http.ts';

const host = '127.0.0.1';
const webPort = readPort('WEB_PORT', 5173);
const { server, port } = await listen(createApp(), host, readPort('PORT', 3000));

try {
  const vite = await createServer({
    root: fileURLToPath(new URL('../apps/web/', import.meta.url)),
    // A bundled temporary config makes Node watch mode restart on its removal.
    configLoader: 'native',
    server: {
      host,
      port: webPort,
      strictPort: true,
      proxy: { '^/api(?:/|\\?|$)': `http://${host}:${port}` },
    },
  });
  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Expected a Vite TCP listener');
    console.log(`Listening at http://${host}:${address.port}`);
  } catch (error) {
    await vite.close();
    throw error;
  }
} catch (error) {
  server.close();
  throw error;
}