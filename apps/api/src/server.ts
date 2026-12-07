import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { listen, readPort } from './http.ts';

const webRoot = new URL('../../web/dist/', import.meta.url);
try {
  await access(new URL('index.html', webRoot));
} catch (error) {
  throw new Error('React build unavailable; run npm run build before npm start', { cause: error });
}

const host = process.env.HOST ?? '127.0.0.1';
const { port } = await listen(createApp(fileURLToPath(webRoot)), host, readPort('PORT', 3000));
console.log(`Listening at http://${host.includes(':') ? `[${host}]` : host}:${port}`);