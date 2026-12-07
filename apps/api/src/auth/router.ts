import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { verifyPassword } from './password.ts';
import type { AuthDependencies } from './runtime.ts';

const loginBody = z.strictObject({
  email: z.string().max(320).trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).refine((password) => [...password].length <= 256),
});
const cookieName = 'fleet_session';
const lifetimeMs = 8 * 60 * 60 * 1000;
const problems = {
  INVALID_INPUT: [400, 'Bad Request', 'Provide a valid email and password.'],
  INVALID_CREDENTIALS: [401, 'Unauthorized', 'Email or password is incorrect.'],
  INVALID_SESSION: [401, 'Unauthorized', 'A valid session is required.'],
  CSRF_REJECTED: [403, 'Forbidden', 'The request did not satisfy the same-origin requirements.'],
  BODY_TOO_LARGE: [413, 'Content Too Large', 'The request body exceeds 4 KiB.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Unsupported Media Type', 'Send an uncompressed application/json body in UTF-8.'],
  AUTH_UNAVAILABLE: [503, 'Service Unavailable', 'Authentication is temporarily unavailable.'],
  INTERNAL_ERROR: [500, 'Internal Server Error', 'The request could not be completed.'],
} as const;

interface User {
  _id: ObjectId;
  emailNormalized: string;
  passwordHash: string;
  role: 'manager' | 'technician';
}

interface Session {
  tokenHash: string;
  userId: ObjectId;
  expiresAt: Date;
}

function identity(user: User | null) {
  if (!user || !(user._id instanceof ObjectId) || typeof user.emailNormalized !== 'string'
      || (user.role !== 'manager' && user.role !== 'technician')) return null;
  return { id: user._id.toHexString(), email: user.emailNormalized, role: user.role };
}

function problem(response: Response, code: keyof typeof problems) {
  const [status, title, detail] = problems[code];
  response.status(status).type('application/problem+json').json({ type: 'about:blank', title, status, code, detail });
}

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function sessionHash(header: string | undefined) {
  let token: string | undefined;
  for (const pair of header?.split(';') ?? []) {
    const index = pair.indexOf('=');
    if (index < 0 || pair.slice(0, index).trim() !== cookieName) continue;
    const value = pair.slice(index + 1).trim();
    if (token !== undefined || value.length !== 64 || !/^[a-f0-9]+$/.test(value)) return undefined;
    token = value;
  }
  return token === undefined ? undefined : digest(token);
}

const noStore: RequestHandler = (_request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
};
const unavailable: RequestHandler = (_request, response) => problem(response, 'AUTH_UNAVAILABLE');
const requireJson: RequestHandler = (request, response, next) => {
  const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
  if (!jsonType.test(request.get('Content-Type')?.trim() ?? '')) {
    problem(response, 'UNSUPPORTED_MEDIA_TYPE');
    return;
  }
  next();
};

export function createAuthRouter(deps?: AuthDependencies) {
  const router = express.Router({ caseSensitive: true });
  if (!deps) {
    router.post('/login', noStore, unavailable);
    router.get('/session', noStore, unavailable);
    router.post('/logout', noStore, unavailable);
    return router;
  }

  const { db, origin, secure } = deps;
  const users = db.collection<User>('users');
  const sessions = db.collection<Session>('sessions');
  const cookie = { httpOnly: true, sameSite: 'lax', path: '/', secure } as const;
  const csrf: RequestHandler = (request, response, next) => {
    const suppliedOrigin = request.get('Origin');
    if (request.get('X-Fleet-Request') !== '1' || (suppliedOrigin !== undefined && suppliedOrigin !== origin)) {
      problem(response, 'CSRF_REJECTED');
      return;
    }
    next();
  };
  const json = express.json({ limit: 4096, inflate: false, defaultCharset: 'utf-8' });

  router.post('/login', noStore, csrf, requireJson, json, async (request, response) => {
    const parsed = loginBody.safeParse(request.body);
    if (!parsed.success) return problem(response, 'INVALID_INPUT');
    const { email, password } = parsed.data;
    const user = await users.findOne({ emailNormalized: email });
    const view = identity(user);
    const verified = await verifyPassword(view ? user?.passwordHash : undefined, password);
    if (verified === 'busy') return problem(response, 'AUTH_UNAVAILABLE');
    if (!verified || !user || !view) return problem(response, 'INVALID_CREDENTIALS');

    const token = randomBytes(32).toString('hex');
    await sessions.insertOne({ tokenHash: digest(token), userId: user._id, expiresAt: new Date(Date.now() + lifetimeMs) });
    response.cookie(cookieName, token, { ...cookie, maxAge: lifetimeMs }).json(view);
  });

  router.get('/session', noStore, async (request, response) => {
    const tokenHash = sessionHash(request.get('Cookie'));
    if (tokenHash === undefined) return problem(response, 'INVALID_SESSION');
    const session = await sessions.findOne({ tokenHash, expiresAt: { $gt: new Date() } });
    if (!session) return problem(response, 'INVALID_SESSION');
    const user = await users.findOne({ _id: session.userId }, { projection: { passwordHash: 0 } });
    const view = identity(user);
    if (!view) return problem(response, 'INVALID_SESSION');
    response.json(view);
  });

  router.post('/logout', noStore, csrf, async (request, response) => {
    const tokenHash = sessionHash(request.get('Cookie'));
    if (tokenHash === undefined) return problem(response, 'INVALID_SESSION');
    const result = await sessions.deleteOne({ tokenHash, expiresAt: { $gt: new Date() } });
    if (result.deletedCount !== 1) return problem(response, 'INVALID_SESSION');
    response.cookie(cookieName, '', { ...cookie, maxAge: 0 }).status(204).end();
  });

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error && typeof error === 'object' && 'type' in error) {
      if (error.type === 'entity.too.large') return problem(response, 'BODY_TOO_LARGE');
      if (error.type === 'encoding.unsupported' || error.type === 'charset.unsupported') {
        return problem(response, 'UNSUPPORTED_MEDIA_TYPE');
      }
      if (error.type === 'entity.parse.failed' || error.type === 'request.size.invalid' || error.type === 'request.aborted') {
        return problem(response, 'INVALID_INPUT');
      }
    }
    response.set('Cache-Control', 'no-store');
    problem(response, 'INTERNAL_ERROR');
  };
  router.use(errors);
  return router;
}
