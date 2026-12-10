import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { hashSessionCookie, principalFromUser } from './principal.ts';
import type { Principal } from './principal.ts';

export interface LoginAccount extends Principal {
  passwordHash: unknown;
}

export interface AccountStore {
  findLoginUser(email: string): Promise<LoginAccount | null>;
  createSession(userId: ObjectId | string, tokenHash: string, expiresAt: Date): Promise<void>;
  revokeActiveSession(tokenHash: string): Promise<boolean>;
  resolvePrincipal(cookie: string | undefined): Promise<Principal | null>;
  close(): Promise<void>;
}

function asObjectId(value: ObjectId | string) {
  return value instanceof ObjectId ? value : new ObjectId(value);
}

export function mongoAccounts(db: Db): AccountStore {
  const users = db.collection<{ emailNormalized: string; role: unknown; passwordHash: unknown }>('users');
  const sessions = db.collection<{ tokenHash: string; userId: ObjectId; expiresAt: Date }>('sessions');
  return {
    async findLoginUser(email) {
      const user = await users.findOne({ emailNormalized: email });
      const principal = principalFromUser(user);
      return principal ? { ...principal, passwordHash: user?.passwordHash } : null;
    },
    async createSession(userId, tokenHash, expiresAt) {
      await sessions.insertOne({ tokenHash, userId: asObjectId(userId), expiresAt });
    },
    async revokeActiveSession(tokenHash) {
      const result = await sessions.deleteOne({ tokenHash, expiresAt: { $gt: new Date() } });
      return result.deletedCount === 1;
    },
    async resolvePrincipal(cookie) {
      const tokenHash = hashSessionCookie(cookie);
      if (tokenHash === undefined) return null;
      const session = await sessions.findOne({ tokenHash, expiresAt: { $gt: new Date() } });
      if (!session || !(session.userId instanceof ObjectId)) return null;
      const user = await users.findOne({ _id: session.userId }, { projection: { passwordHash: 0 } });
      return principalFromUser(user && { _id: user._id, emailNormalized: user.emailNormalized, role: user.role });
    },
    close: async () => {},
  };
}
