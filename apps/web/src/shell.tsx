import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { request } from './session';
import type { Identity } from './session';
import { Fleet } from './fleet/fleet';

const managerRoutes = [
  { hash: '#/dashboard', label: 'Dashboard' }, { hash: '#/vehicles', label: 'Vehicles' },
  { hash: '#/service-records', label: 'Service records' }, { hash: '#/alerts', label: 'Alerts' },
] as const;
const technicianRoute = { hash: '#/my-service-records', label: 'My service records' } as const;

export function Shell({ identity, signingOut, message, onSignOut, onExpire, onRecheck }: {
  identity: Identity;
  signingOut?: boolean;
  message?: string;
  onSignOut: () => void;
  onExpire: (identity: Identity) => void;
  onRecheck: (identity: Identity) => void;
}) {
  const manager = identity.role === 'manager';
  const routes = manager ? managerRoutes : [technicianRoute];
  const [hash, setHash] = useState(() => window.location.hash);
  const vehicleId = manager ? /^#\/vehicles\/([a-f\d]{24})$(?![\s\S])/i.exec(hash)?.[1] : undefined;
  const route = routes.find((item) => item.hash === (vehicleId ? '#/vehicles' : hash)) ?? (manager ? managerRoutes[0] : technicianRoute);
  const location = vehicleId ? `${route.hash}/${vehicleId}` : route.hash;
  const heading = useRef<HTMLHeadingElement>(null);
  const [badge, setBadge] = useState<number | null>(null);
  const [fleetVersion, setFleetVersion] = useState(0);
  const expire = useEffectEvent(() => onExpire(identity));
  const recheck = useEffectEvent(() => onRecheck(identity));

  useEffect(() => {
    const changed = () => setHash(window.location.hash);
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);

  useEffect(() => {
    if (window.location.hash !== location) window.history.replaceState(null, '', location);
  }, [hash, location]);

  useEffect(() => { heading.current?.focus(); }, [location]);

  useEffect(() => {
    if (signingOut) return;
    const focus = () => recheck();
    window.addEventListener('focus', focus);
    window.addEventListener('hashchange', focus);
    return () => {
      window.removeEventListener('focus', focus);
      window.removeEventListener('hashchange', focus);
    };
  }, [signingOut]);

  useEffect(() => {
    setBadge(null);
    if (!manager || signingOut) return;
    const lifetime = new AbortController();
    let pending = false;
    async function refreshBadge() {
      if (pending) return;
      pending = true;
      try {
        const response = await request('/api/v1/alerts/overdue?limit=1', lifetime.signal);
        if (lifetime.signal.aborted) return;
        if (response.status === 401) { setBadge(null); expire(); return; }
        const data: unknown = response.ok ? await response.json() : null;
        if (lifetime.signal.aborted) return;
        setBadge(data && typeof data === 'object' && 'total' in data && typeof data.total === 'number'
          && Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null);
      } catch {
        if (!lifetime.signal.aborted) setBadge(null);
      } finally { pending = false; }
    }
    void refreshBadge();
    window.addEventListener('focus', refreshBadge);
    return () => {
      lifetime.abort();
      window.removeEventListener('focus', refreshBadge);
    };
  }, [identity, manager, location, signingOut, fleetVersion]);

  return (
    <>
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true">FM</span> Fleet Maintenance</div>
        <div className="account">
          <div className="account-info"><strong>{identity.email}</strong><span>{manager ? 'Manager' : 'Technician'}</span></div>
          <button className="secondary" type="button" onClick={onSignOut} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
        </div>
      </header>
      <div className="workspace">
        <nav aria-label="Fleet navigation">
          {routes.map(({ hash: href, label }) => {
            const alerts = href === '#/alerts';
            const total = signingOut ? null : badge;
            const badgeLabel = total === null ? 'Overdue count unavailable' : `${total} overdue ${total === 1 ? 'alert' : 'alerts'}`;
            return <a key={href} href={href} aria-current={href === route.hash ? 'page' : undefined}
              aria-label={alerts ? `${label}, ${badgeLabel}` : undefined}>
              {label}
              {alerts && <span className="badge" role="status" aria-label={badgeLabel}>{total ?? '—'}</span>}
            </a>;
          })}
        </nav>
        <main className="page">
          {message && <p className="problem" role="alert">{message}</p>}
          <p className="eyebrow">{manager ? 'Fleet workspace' : 'Technician workspace'}</p>
          <h1 ref={heading} tabIndex={-1}>{route.label}</h1>
          {manager && route.hash === '#/vehicles'
            ? <Fleet id={vehicleId} onExpire={() => onExpire(identity)} onFleetChanged={() => setFleetVersion((value) => value + 1)} />
            : <p>This screen is not available in this version.</p>}
        </main>
      </div>
    </>
  );
}
