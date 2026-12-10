import { ObjectId } from 'mongodb';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import type { AccountStore } from './accounts.ts';
import { hashSessionCookie, principalFromUser } from './principal.ts';

function redact(error: unknown): never {
  const raw = error instanceof Error ? error.message : 'PostgreSQL auth failed';
  throw new Error(raw.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted'));
}

function hexId(value: ObjectId | string) {
  return value instanceof ObjectId ? value.toHexString() : new ObjectId(value).toHexString();
}

export function createPostgresAccounts(databaseUrl: string): AccountStore {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4, options: '-c TimeZone=UTC' });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return {
    async findLoginUser(email) {
      try {
        const user = await prisma.user.findUnique({
          where: { emailNormalized: email },
          select: { id: true, emailNormalized: true, role: true, passwordHash: true },
        });
        if (!user) return null;
        const principal = principalFromUser({
          _id: new ObjectId(user.id), emailNormalized: user.emailNormalized, role: user.role,
        });
        return principal ? { ...principal, passwordHash: user.passwordHash } : null;
      } catch (error) {
        redact(error);
      }
    },
    async createSession(userId, tokenHash, expiresAt) {
      try {
        await prisma.session.create({
          data: { id: new ObjectId().toHexString(), tokenHash, userId: hexId(userId), expiresAt },
        });
      } catch (error) {
        redact(error);
      }
    },
    async revokeActiveSession(tokenHash) {
      try {
        const result = await prisma.session.deleteMany({
          where: { tokenHash, expiresAt: { gt: new Date() } },
        });
        return result.count === 1;
      } catch (error) {
        redact(error);
      }
    },
    async resolvePrincipal(cookie) {
      try {
        const tokenHash = hashSessionCookie(cookie);
        if (tokenHash === undefined) return null;
        const session = await prisma.session.findFirst({
          where: { tokenHash, expiresAt: { gt: new Date() } },
          select: { userId: true },
        });
        if (!session) return null;
        const user = await prisma.user.findUnique({
          where: { id: session.userId },
          select: { id: true, emailNormalized: true, role: true },
        });
        return principalFromUser(user && {
          _id: new ObjectId(user.id), emailNormalized: user.emailNormalized, role: user.role,
        });
      } catch (error) {
        redact(error);
      }
    },
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
