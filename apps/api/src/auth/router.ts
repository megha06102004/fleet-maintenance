import { randomBytes } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import { jsonInputError, parseJson, requireJson } from '../http-json.ts';
import { mongoAccounts } from './accounts.ts';
import { requireSameOrigin } from './csrf.ts';
import { withPrincipal } from './guard.ts';
import { verifyPassword } from './password.ts';
import { digestSessionToken, hashSessionCookie, publicIdentity, sessionCookieName } from './principal.ts';
import { problem } from './problem.ts';
import type { AuthDependencies } from './runtime.ts';

const loginBody = z.strictObject({
  email: z.string().max(320).trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).refine((password) => [...password].length <= 256),
});

export function normalizeLoginEmail(value: string) {
  const parsed = loginBody.shape.email.safeParse(value);
  return parsed.success ? parsed.data : null;
}
const lifetimeMs = 8 * 60 * 60 * 1000;

const noStore: RequestHandler = (_request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
};
const unavailable: RequestHandler = (_request, response) => problem(response, 'AUTH_UNAVAILABLE');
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
  const accounts = deps.accounts ?? mongoAccounts(db);
  const cookie = { httpOnly: true, sameSite: 'lax', path: '/', secure } as const;
  const csrf = requireSameOrigin(origin);
  router.post('/login', noStore, csrf, requireJson, parseJson, async (request, response) => {
    const parsed = loginBody.safeParse(request.body);
    if (!parsed.success) return problem(response, 'INVALID_INPUT');
    const { email, password } = parsed.data;
    const account = await accounts.findLoginUser(email);
    const verified = await verifyPassword(account?.passwordHash, password);
    if (verified === 'busy') return problem(response, 'AUTH_UNAVAILABLE');
    if (!verified || !account) return problem(response, 'INVALID_CREDENTIALS');

    const token = randomBytes(32).toString('hex');
    await accounts.createSession(account.id, digestSessionToken(token), new Date(Date.now() + lifetimeMs));
    response.cookie(sessionCookieName, token, { ...cookie, maxAge: lifetimeMs }).json(publicIdentity(account));
  });

  router.post('/logout', noStore, csrf, async (request, response) => {
    const tokenHash = hashSessionCookie(request.get('Cookie'));
    if (tokenHash === undefined || !await accounts.revokeActiveSession(tokenHash)) return problem(response, 'INVALID_SESSION');
    response.cookie(sessionCookieName, '', { ...cookie, maxAge: 0 }).status(204).end();
  });

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    const jsonError = jsonInputError(error);
    if (jsonError) return problem(response, jsonError === 'INVALID_JSON' ? 'INVALID_INPUT' : jsonError);
    response.set('Cache-Control', 'no-store');
    problem(response, 'INTERNAL_ERROR');
  };
  router.use(errors);
  return router;
}
