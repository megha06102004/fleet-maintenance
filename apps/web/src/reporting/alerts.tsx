import { useEffect, useRef, useState } from 'react';
import { request } from '../session';
import { count, isInstant, ReadState, useReportRead, utcWhen } from './read';
import { maxPage, parseReportHash, reportLimit } from './hash';
import { rawHash, writeHash } from '../services/hash';
import './report.css';

type Alert = { serviceRecordId: string; vehicleId: string; registration: string; dueAt: string; overdueAt: string };
type AlertPage = { items: Alert[]; total: number; page: number; limit: number };
const objectId = /^[a-f0-9]{24}$/i;

function isAlertPage(value: unknown): value is AlertPage {
  if (!value || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return typeof row.serviceRecordId === 'string' && objectId.test(row.serviceRecordId)
      && typeof row.vehicleId === 'string' && objectId.test(row.vehicleId)
      && typeof row.registration === 'string' && isInstant(row.dueAt) && isInstant(row.overdueAt);
  }) && count(page.total) !== null && count(page.page) !== null && count(page.limit) !== null;
}

export function Alerts({ nav, onExpire, onChanged }: { nav: number; onExpire: () => void; onChanged: () => void }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const status = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(true);
  const run = useRef<AbortController | null>(null);
  const reconcile = useRef<number | null>(null);
  const parsed = parseReportHash(rawHash(), 'alerts');
  const page = parsed?.page ?? 1;
  const alerts = useReportRead(parsed ? `/api/v1/alerts/overdue?page=${page}&limit=${reportLimit}` : null, revision + nav, onExpire, isAlertPage);
  useEffect(() => {
    const current = parseReportHash(rawHash(), 'alerts');
    if (current && current.canonical !== rawHash()) writeHash(current.canonical, 'replace');
  }, [nav]);
  useEffect(() => () => {
    mounted.current = false;
    run.current?.abort();
  }, []);
  useEffect(() => {
    run.current?.abort();
  }, [nav, page]);
  const total = alerts.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / reportLimit));
  useEffect(() => {
    if (reconcile.current == null) return;
    if (page !== reconcile.current || (!alerts.loading && !alerts.data)) {
      reconcile.current = null;
      return;
    }
    if (alerts.loading || !alerts.data) return;
    const last = Math.max(1, Math.ceil(alerts.data.total / reportLimit));
    reconcile.current = null;
    if (alerts.data.items.length === 0 && page > last) {
      writeHash(last === 1 ? '#/alerts' : `#/alerts?page=${last}`, 'replace');
    }
  }, [alerts.data, alerts.loading, page]);
  function show(next: number) {
    const bounded = Math.min(maxPage, Math.max(1, next));
    writeHash(bounded === 1 ? '#/alerts' : `#/alerts?page=${bounded}`, 'push');
  }
  function announce(message: string) {
    setNotice(message);
    status.current?.focus();
  }
  async function dismiss(id: string) {
    if (run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setBusyId(id);
    setNotice('');
    try {
      const response = await request(`/api/v1/alerts/overdue/${id}/dismiss`, controller.signal, {
        method: 'POST', headers: { 'X-Fleet-Request': '1' },
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) { onExpire(); return; }
      if (response.status === 204 || response.status === 404) {
        reconcile.current = page;
        setRevision((value) => value + 1);
        onChanged();
        announce(response.status === 204 ? 'Alert dismissed.' : 'This alert is unavailable.');
        return;
      }
      announce('Could not dismiss this alert. Try again.');
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
      announce('Could not confirm whether the alert was dismissed. Check the list before trying again.');
    } finally {
      if (run.current === controller) run.current = null;
      if (mounted.current) setBusyId('');
    }
  }
  return <div className="report">
    <p ref={status} role="status" tabIndex={-1}>{notice}</p>
    <ReadState {...alerts} label="alerts" />
    {alerts.data && <p>{alerts.data.total} undismissed overdue {alerts.data.total === 1 ? 'alert' : 'alerts'}.</p>}
    {alerts.data?.items.length ? <ul className="alert-list">
      {alerts.data.items.map((alert) => {
        const name = alert.registration || alert.vehicleId;
        return <li key={alert.serviceRecordId}>
          <a href={`#/service-records/${alert.serviceRecordId}`}>{name}</a>
          <a href={`#/vehicles/${alert.vehicleId}`}>Vehicle {alert.vehicleId}</a>
          <dl className="alert-facts">
            <div><dt>Due</dt><dd><time dateTime={alert.dueAt}>{utcWhen(alert.dueAt)}</time></dd></div>
            <div><dt>Overdue after</dt><dd><time dateTime={alert.overdueAt}>{utcWhen(alert.overdueAt)}</time></dd></div>
          </dl>
          <button type="button" disabled={!!busyId} onClick={() => void dismiss(alert.serviceRecordId)}>
            {busyId === alert.serviceRecordId ? 'Dismissing…' : `Dismiss alert for ${name}`}</button>
        </li>;
      })}
    </ul> : alerts.data && <p>{page > 1 ? 'No alerts on this page.' : 'No overdue alerts.'}</p>}
    <div className="report-pager" role="group" aria-label="Alert pages">
      <button type="button" className="secondary" disabled={alerts.loading || page <= 1} onClick={() => show(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className="secondary" disabled={alerts.loading || page >= pages || page >= maxPage} onClick={() => show(page + 1)}>Next</button>
    </div>
  </div>;
}
