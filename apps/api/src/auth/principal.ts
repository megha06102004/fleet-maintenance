import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';

export const sessionCookieName = 'fleet_session';

export interface Principal {
  readonly id: ObjectId;
  readonly email: string;
  readonly role: 'manager' | 'technician';
}

export interface Session {
  tokenHash: string;
  userId: ObjectId;
  expiresAt: Date;
}

export function principalFromUser(user: { _id: unknown; emailNormalized: unknown; role: unknown } | null): Principal | null {
  if (!user || !(user._id instanceof ObjectId) || typeof user.emailNormalized !== 'string'
      || (user.role !== 'manager' && user.role !== 'technician')) return null;
  return { id: user._id, email: user.emailNormalized, role: user.role };
}

export function publicIdentity({ id, email, role }: Principal) {
  return { id: id.toHexString(), email, role };
}

export function digestSessionToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function hashSessionCookie(header: string | undefined) {
  let token: string | undefined;
  for (const pair of header?.split(';') ?? []) {
    const index = pair.indexOf('=');
    if (index < 0 || pair.slice(0, index).trim() !== sessionCookieName) continue;
    const value = pair.slice(index + 1).trim();
    if (token !== undefined || value.length !== 64 || !/^[a-f0-9]+$/.test(value)) return undefined;
    token = value;
  }
  return token === undefined ? undefined : digestSessionToken(token);
}

export async function resolveSessionPrincipal(db: Db, cookie: string | undefined): Promise<Principal | null> {
  const tokenHash = hashSessionCookie(cookie);
  if (tokenHash === undefined) return null;
  const session = await db.collection<Session>('sessions').findOne({ tokenHash, expiresAt: { $gt: new Date() } });
  if (!session || !(session.userId instanceof ObjectId)) return null;
  const user = await db.collection('users').findOne({ _id: session.userId }, { projection: { passwordHash: 0 } });
  return principalFromUser(user && { _id: user._id, emailNormalized: user.emailNormalized, role: user.role });
}