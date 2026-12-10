import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function redact(text: string) {
  return text
    .replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted')
    .replace(/database "[^"]+"/gi, 'database "redacted"')
    .replace(/at "[^"]+"/gi, 'at "loopback"');
}

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    console.error('Set DATABASE_URL to the PostgreSQL database that should receive the Prisma migrations.');
    process.exitCode = 1;
    return;
  }
  const child = spawn('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: new URL('../../', import.meta.url),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const code = await new Promise<number>((resolve) => child.once('close', (status) => resolve(status ?? 1)));
  const safe = redact(output).trim();
  if (safe) console.log(safe);
  if (code !== 0) {
    console.error('PostgreSQL migration failed.');
    process.exitCode = code;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
