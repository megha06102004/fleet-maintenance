import { randomBytes } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import { withPrincipal } from './guard.ts';
import { verifyPassword } from './password.ts';
import { digestSessionToken, hashSessionCookie, principalFromUser, publicIdentity, sessionCookieName } from './principal.ts';
import type { Session } from './principal.ts';
import { problem } from './problem.ts';
import type { AuthDependencies } from './runtime.ts';

const loginBody = z.strictObject({
  email: z.string().max(320).trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).refine((password) => [...password].length <= 256),
});
const lifetimeMs = 8 * 60 * 60 * 1000;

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
  router.get('/session', withPrincipal(deps, (principal, _request, response) => {
    response.json(publicIdentity(principal));
  }));
  if (!deps) {
    router.post('/login', noStore, unavailable);
    router.post('/logout', noStore, unavailable);
    return router;
  }

  const { db, origin, secure } = deps;
  const users = db.collection<{ emailNormalized: string; role: unknown; passwordHash: unknown }>('users');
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
    const principal = principalFromUser(user);
    const verified = await verifyPassword(principal ? user?.passwordHash : undefined, password);
    if (verified === 'busy') return problem(response, 'AUTH_UNAVAILABLE');
    if (!verified || !principal) return problem(response, 'INVALID_CREDENTIALS');

    const token = randomBytes(32).toString('hex');
    await sessions.insertOne({ tokenHash: digestSessionToken(token), userId: principal.id, expiresAt: new Date(Date.now() + lifetimeMs) });
    response.cookie(sessionCookieName, token, { ...cookie, maxAge: lifetimeMs }).json(publicIdentity(principal));
  });

  router.post('/logout', noStore, csrf, async (request, response) => {
    const tokenHash = hashSessionCookie(request.get('Cookie'));
    if (tokenHash === undefined) return problem(response, 'INVALID_SESSION');
    const result = await sessions.deleteOne({ tokenHash, expiresAt: { $gt: new Date() } });
    if (result.deletedCount !== 1) return problem(response, 'INVALID_SESSION');
    response.cookie(sessionCookieName, '', { ...cookie, maxAge: 0 }).status(204).end();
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
