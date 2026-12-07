import { verify } from 'argon2';

// Public dummy PHC, generated with the same fixed policy as account fixtures.
const dummy = '$argon2id$v=19$m=19456,t=2,p=1$HFmC0YwOx4YYPIBX7OxZ7A$zMa7yl/FRq6BisBpIec2VUn6FWVUEWswCXNJOPM6tXA';
const policy = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;
const maxActive = 4;
let active = 0;

function canonicalBase64(value: string) {
  return Buffer.from(value, 'base64').toString('base64').replace(/=+$/, '') === value;
}

export async function verifyPassword(stored: unknown, password: string): Promise<boolean | 'busy'> {
  if (active >= maxActive) return 'busy';
  active++;
  try {
    const parts = typeof stored === 'string' && stored.length === dummy.length ? policy.exec(stored) : null;
    if (!parts?.[1] || !parts[2] || !canonicalBase64(parts[1]) || !canonicalBase64(parts[2])) {
      await verify(dummy, password);
      return false;
    }
    try {
      return await verify(parts[0], password);
    } catch {
      await verify(dummy, password);
      return false;
    }
  } finally {
    active--;
  }
}