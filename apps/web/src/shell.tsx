import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { request } from './session';
import type { Identity } from './session';
import { Fleet } from './fleet/fleet';
import { rawHash } from './services/hash';
import { Queue } from './services/queue';
import { Alerts } from './reporting/alerts';
import { Dashboard } from './reporting/dashboard';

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
  const [hash, setHash] = useState(() => rawHash() || window.location.hash);
  const [activity, setActivity] = useState(0);
  const [nav, setNav] = useState(0);
  const serviceBase = manager ? '#/service-records' : '#/my-service-records';
  const path = `#${hash.replace(/^#/, '').split('?')[0]}`;
  const serviceMatch = new RegExp(`^${serviceBase}(?:/([a-fA-F0-9]{24}))?$`, 'i').exec(path);
  const onDashboard = manager && path === '#/dashboard';
  const onAlerts = manager && path === '#/alerts';
  const serviceId = serviceMatch?.[1]?.toLowerCase();
  const onService = !!serviceMatch;
  const vehicleId = manager && !onService ? /^#\/vehicles\/([a-f\d]{24})$/i.exec(hash)?.[1] : undefined;
  const route = onService
    ? routes.find((item) => item.hash === serviceBase) ?? routes[0]
    : routes.find((item) => item.hash === (vehicleId ? '#/vehicles' : path)) ?? (manager ? managerRoutes[0] : technicianRoute);
  const location = vehicleId ? `${route.hash}/${vehicleId}` : route.hash;
  const focusKey = onService ? `${serviceBase}${serviceId ? `/${serviceId}` : ''}` : location;
  const heading = useRef<HTMLHeadingElement>(null);
  const [badge, setBadge] = useState<number | null>(null);
  const expire = useEffectEvent(() => onExpire(identity));
  const recheck = useEffectEvent(() => onRecheck(identity));

  useEffect(() => {
    const changed = () => {
      setHash(rawHash() || window.location.hash);
      setNav((value) => value + 1);
    };
    window.addEventListener('hashchange', changed);
    window.addEventListener('popstate', changed);
    return () => {
      window.removeEventListener('hashchange', changed);
      window.removeEventListener('popstate', changed);
    };
  }, []);

  useEffect(() => {
    if (onService || onDashboard || onAlerts) return;
    if ((rawHash() || window.location.hash) !== location) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${location}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    }
  }, [hash, location, onService, onDashboard, onAlerts]);

  useEffect(() => { heading.current?.focus(); }, [focusKey]);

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
  }, [identity, manager, location, signingOut, activity]);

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
            ? <Fleet id={vehicleId} onExpire={() => onExpire(identity)} onFleetChanged={() => setActivity((value) => value + 1)} />
            : onAlerts
              ? <Alerts nav={nav} onExpire={() => onExpire(identity)} onChanged={() => setActivity((value) => value + 1)} />
            : onService
              ? <Queue manager={manager} nav={nav} onExpire={() => onExpire(identity)} onChanged={() => setActivity((value) => value + 1)} />
            : manager && route.hash === '#/dashboard'
              ? <Dashboard nav={nav} onExpire={() => onExpire(identity)} />
              : <p>This screen is not available in this version.</p>}
        </main>
      </div>
    </>
  );
}
