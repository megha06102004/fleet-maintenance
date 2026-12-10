import { useEffect, useRef, useState } from 'react';
import { clearReadCache } from './read-cache';

export type Identity = { id: string; email: string; role: 'manager' | 'technician' };
type Session =
  | { kind: 'checking' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'guest'; message?: string }
  | { kind: 'signed-in'; identity: Identity; signingOut?: boolean; message?: string };

export function request(path: string, signal: AbortSignal, init?: RequestInit, timeoutMs = 8000) {
  return fetch(path, {
    ...init, credentials: 'same-origin', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
}

async function identityFrom(response: Response): Promise<Identity | null> {
  const data: unknown = await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  if (!data || typeof data !== 'object' || !('id' in data) || typeof data.id !== 'string' || data.id.length !== 24 || !/^[a-f\d]+$/i.test(data.id)
    || !('email' in data) || typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+$(?![\s\S])/.test(data.email)
    || !('role' in data) || (data.role !== 'manager' && data.role !== 'technician')) return null;
  return { id: data.id, email: data.email, role: data.role };
}

const unavailable = 'Sign-in service is unavailable. Try again shortly.';
const network = 'Could not reach the sign-in service. Check your connection and try again.';
const invalid = 'Could not verify your session. Try again.';
const expired = 'Your session ended. Sign in again.';
const mutation = { 'X-Fleet-Request': '1' };

export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'checking' });
  const [signingIn, setSigningIn] = useState(false);
  const action = useRef<AbortController | null>(null);
  const refresh = useRef<AbortController | null>(null);
  const current = useRef<Identity | null>(null);

  function accept(identity: Identity) {
    current.current = identity;
    setSession({ kind: 'signed-in', identity });
  }

  function clear() {
    refresh.current?.abort();
    refresh.current = null;
    current.current = null;
  }

  async function bootstrap() {
    if (action.current) return;
    const run = new AbortController();
    action.current = run;
    setSession({ kind: 'checking' });
    try {
      const response = await request('/api/v1/auth/session', run.signal);
      const identity = response.ok ? await identityFrom(response) : null;
      if (run.signal.aborted) return;
      if (identity) accept(identity);
      else if (response.status === 401) setSession({ kind: 'guest' });
      else setSession({ kind: 'unavailable', message: response.ok ? invalid : unavailable });
    } catch {
      if (!run.signal.aborted) setSession({ kind: 'unavailable', message: network });
    } finally {
      if (action.current === run) action.current = null;
    }
  }

  useEffect(() => {
    void bootstrap();
    return () => {
      action.current?.abort();
      action.current = null;
      clear();
    };
  }, []);

  async function signIn(email: string, password: string) {
    if (action.current || current.current) return;
    const run = new AbortController();
    action.current = run;
    setSigningIn(true);
    setSession({ kind: 'guest' });
    try {
      const response = await request('/api/v1/auth/login', run.signal, {
        method: 'POST', headers: { ...mutation, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      });
      const identity = response.ok ? await identityFrom(response) : null;
      if (run.signal.aborted) return;
      if (identity) accept(identity);
      else setSession({ kind: 'guest', message: response.status === 401 ? 'Email or password is incorrect.'
        : response.status === 400 ? 'Enter a valid email and password.' : response.ok ? invalid : unavailable });
    } catch {
      if (!run.signal.aborted) setSession({ kind: 'guest', message: network });
    } finally {
      if (action.current === run) {
        action.current = null;
        setSigningIn(false);
      }
    }
  }

  async function signOut() {
    const identity = current.current;
    if (action.current || !identity) return;
    const run = new AbortController();
    action.current = run;
    refresh.current?.abort();
    refresh.current = null;
    setSession({ kind: 'signed-in', identity, signingOut: true });
    try {
      const response = await request('/api/v1/auth/logout', run.signal, { method: 'POST', headers: mutation });
      if (run.signal.aborted) return;
      if (response.status !== 204 && response.status !== 401) throw new Error('Logout not confirmed');
      clear();
      clearReadCache();
      setSession({ kind: 'guest' });
    } catch {
      if (!run.signal.aborted) setSession({ kind: 'signed-in', identity, message: 'Could not sign out. Try signing out again.' });
    } finally {
      if (action.current === run) action.current = null;
    }
  }

  function expire(identity: Identity) {
    if (current.current !== identity || action.current) return;
    clear();
    clearReadCache();
    setSession({ kind: 'guest', message: expired });
  }

  async function recheck(identity: Identity) {
    if (current.current !== identity || action.current || refresh.current) return;
    const run = new AbortController();
    refresh.current = run;
    try {
      const response = await request('/api/v1/auth/session', run.signal);
      const verified = response.ok ? await identityFrom(response) : null;
      if (run.signal.aborted || current.current !== identity) return;
      if (response.status === 401) expire(identity);
      else if (response.ok && !verified) {
        clear();
        setSession({ kind: 'unavailable', message: invalid });
      } else if (verified && (verified.id !== identity.id || verified.role !== identity.role || verified.email !== identity.email)) accept(verified);
    } catch {
      // A transient check failure does not assert that the last verified session ended.
    } finally {
      if (refresh.current === run) refresh.current = null;
    }
  }

  return { session, signingIn, bootstrap, signIn, signOut, expire, recheck };
}
