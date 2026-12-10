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
    <div className="grid min-h-svh min-w-0 grid-cols-1 overflow-x-hidden bg-canvas md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="sticky top-0 flex w-full min-w-0 flex-col gap-5 self-start overflow-x-hidden bg-navy px-3 py-4 text-[#e8eef6] md:h-dvh md:max-h-dvh md:overflow-y-auto">
        <div className="px-3 font-semibold text-white">Fleet Maintenance</div>
        <nav className="grid min-w-0 content-start gap-1" aria-label="Fleet navigation">
          {routes.map(({ hash: href, label }) => {
            const alerts = href === '#/alerts';
            const total = signingOut ? null : badge;
            const badgeLabel = total === null ? 'Overdue count unavailable' : `${total} overdue ${total === 1 ? 'alert' : 'alerts'}`;
            return <a key={href} href={href} aria-current={href === route.hash ? 'page' : undefined}
              aria-label={alerts ? `${label}, ${badgeLabel}` : undefined}
              className="flex min-h-10 min-w-0 items-center justify-between gap-2 rounded-lg px-3 text-[#d6e2f0] no-underline hover:bg-navy-raised hover:text-white aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-white">
              <span className="min-w-0 truncate">{label}</span>
              {alerts && <span className="min-w-5 shrink-0 rounded-full bg-white px-1.5 text-center text-xs leading-5 text-navy tabular-nums" role="status" aria-label={badgeLabel}>{total ?? '—'}</span>}
            </a>;
          })}
        </nav>
        <div className="mt-auto grid w-full min-w-0 shrink-0 gap-3 border-t border-navy-raised px-2 pt-4">
          <div className="grid min-w-0 gap-1 text-[0.8125rem] leading-snug">
            <strong className="break-all font-medium">{identity.email}</strong>
            <span className="text-[#9fb3c8]">{manager ? 'Manager' : 'Technician'}</span>
          </div>
          <button className="w-full max-w-full border-[#3d5a78] bg-transparent text-white hover:bg-navy-raised" type="button" onClick={onSignOut} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
        </div>
      </aside>
      <main className="m-3 min-w-0 md:m-5">
          {message && <p className="problem" role="alert">{message}</p>}
          <h1 ref={heading} tabIndex={-1} className="mb-4 text-ink">{route.label}</h1>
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
  );
}
