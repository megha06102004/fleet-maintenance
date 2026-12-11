import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { useSession } from './session';
import { Shell } from './shell';
import './style.css';
import './ui.css';

function App() {
  const { session, signingIn, bootstrap, signIn, signOut, expire, recheck } = useSession();
  if (session.kind === 'signed-in') return <Shell key={`${session.identity.id}:${session.identity.role}:${session.identity.email}`}
    identity={session.identity} signingOut={session.signingOut} message={session.message}
    onSignOut={signOut} onExpire={expire} onRecheck={recheck} />;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = event.currentTarget.elements.namedItem('email');
    const password = event.currentTarget.elements.namedItem('password');
    if (!(email instanceof HTMLInputElement) || !(password instanceof HTMLInputElement)) return;
    const value = password.value;
    password.value = '';
    void signIn(email.value.trim(), value);
  }

  return (
    <main className="grid min-h-svh place-items-center bg-canvas p-4">
      <section className="w-full max-w-sm rounded-xl border border-line bg-surface px-6 py-8" aria-labelledby="title">
        <h1 id="title" className="mb-2">Fleet Maintenance</h1>
        {session.kind === 'checking' && <p className="text-muted" role="status">Checking your session…</p>}
        {session.kind === 'unavailable' && <>
          <p className="problem" role="alert">{session.message}</p>
          <button type="button" onClick={bootstrap}>Retry session check</button>
        </>}
        {session.kind === 'guest' && <>
          <p className="text-muted">Sign in with the manager or technician account.</p>
          {session.message && <p className="problem" role="alert">{session.message}</p>}
          <form className="mt-6 grid gap-3" onSubmit={submit} aria-busy={signingIn}>
            <label className="text-sm font-medium" htmlFor="email">Email</label>
            <input id="email" name="email" type="email" autoComplete="username" required maxLength={254} readOnly={signingIn} />
            <label className="text-sm font-medium" htmlFor="password">Password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required readOnly={signingIn} />
            <button className="mt-2" type="submit" disabled={signingIn}>{signingIn ? 'Signing in…' : 'Sign in'}</button>
          </form>
        </>}
      </section>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root element');
createRoot(root).render(<App />);