import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { createAuthRuntime } from './auth/runtime.ts';
import { closeHttp, listen, readPort, registerShutdown } from './http.ts';
import { startDueCatchUp } from './services/due-worker.ts';

const webRoot = new URL('../../web/dist/', import.meta.url);
try {
  await access(new URL('index.html', webRoot));
} catch (error) {
  throw new Error('React build unavailable; run npm run build before npm start', { cause: error });
}

const host = process.env.HOST ?? '127.0.0.1';
const auth = createAuthRuntime();
try {
  const { server, port } = await listen(createApp(fileURLToPath(webRoot), auth?.deps), host, readPort('PORT', 3000));
  const stopDueCatchUp = auth && startDueCatchUp(auth.deps.db);
  registerShutdown(async () => {
    const stopped = stopDueCatchUp?.();
    try {
      await Promise.all([closeHttp(server), stopped]);
    } finally {
      await auth?.close();
    }
  });
  console.log(`Listening at http://${host.includes(':') ? `[${host}]` : host}:${port}`);
} catch (error) {
  await auth?.close();
  throw error;
}