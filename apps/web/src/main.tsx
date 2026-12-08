import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { useSession } from './session';
import { Shell } from './shell';
import './style.css';

function App() {
  const { session, signingIn, bootstrap, signIn, signOut, expire, recheck } = useSession();
  if (session.kind === 'signed-in') return <Shell key={`${session.identity.id}:${session.identity.role}`}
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
    <main className="entry">
      <section className="entry-card" aria-labelledby="title">
        <div className="brand-mark" aria-hidden="true">FM</div>
        <h1 id="title">Fleet Maintenance</h1>
        {session.kind === 'checking' && <p role="status">Checking your session…</p>}
        {session.kind === 'unavailable' && <>
          <p className="problem" role="alert">{session.message}</p>
          <button type="button" onClick={bootstrap}>Retry session check</button>
        </>}
        {session.kind === 'guest' && <>
          <p>Sign in to your fleet workspace.</p>
          {session.message && <p className="problem" role="alert">{session.message}</p>}
          <form onSubmit={submit} aria-busy={signingIn}>
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" autoComplete="username" required maxLength={254} readOnly={signingIn} />
            <label htmlFor="password">Password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required readOnly={signingIn} />
            <button type="submit" disabled={signingIn}>{signingIn ? 'Signing in…' : 'Sign in'}</button>
          </form>
        </>}
      </section>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root element');
createRoot(root).render(<App />);