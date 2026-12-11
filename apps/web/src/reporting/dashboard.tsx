import { useEffect } from 'react';
import { count, isInstant, ReadState, useReportRead, utcDay } from './read';
import { maxPage, parseReportHash, reportLimit } from './hash';
import { rawHash, writeHash } from '../services/hash';
import { TodayWork } from './today';
import './report.css';

type Week = { weekStart: string; completed: number };
type Technician = { id: string; email: string; count: number };
type Dashboard = {
  asOf: string;
  headline: { vehiclesDue: number; vehiclesInService: number; vehiclesOverdue: number; servicesCompletedThisWeek: number };
  byStatus: { due: number; booked: number; in_service: number; completed: number };
  byTechnician: { items: Technician[]; total: number; page: number; limit: number };
  completionsByWeek: Week[];
};

function isDashboard(value: unknown): value is Dashboard {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const headline = row.headline;
  const status = row.byStatus;
  const technicians = row.byTechnician;
  if (!headline || typeof headline !== 'object' || !status || typeof status !== 'object' || !technicians || typeof technicians !== 'object') return false;
  const head = headline as Record<string, unknown>;
  const counts = status as Record<string, unknown>;
  const page = technicians as Record<string, unknown>;
  const weeks = row.completionsByWeek;
  return isInstant(row.asOf) && row.timezone === 'UTC'
    && count(head.vehiclesDue) !== null && count(head.vehiclesInService) !== null
    && count(head.vehiclesOverdue) !== null && count(head.servicesCompletedThisWeek) !== null
    && count(counts.due) !== null && count(counts.booked) !== null && count(counts.in_service) !== null && count(counts.completed) !== null
    && Array.isArray(page.items) && page.items.every((item) => {
      if (!item || typeof item !== 'object') return false;
      const technician = item as Record<string, unknown>;
      return typeof technician.id === 'string' && typeof technician.email === 'string' && count(technician.count) !== null;
    }) && count(page.total) !== null && Array.isArray(weeks) && weeks.length === 8 && weeks.every((week) => {
      if (!week || typeof week !== 'object') return false;
      const item = week as Record<string, unknown>;
      return isInstant(item.weekStart) && count(item.completed) !== null;
    });
}

const headlines = [
  ['vehiclesDue', 'Vehicles due'],
  ['vehiclesInService', 'Vehicles in service'],
  ['vehiclesOverdue', 'Vehicles overdue'],
  ['servicesCompletedThisWeek', 'Services completed this week'],
] as const;
const statuses = [
  ['due', 'Due'],
  ['booked', 'Booked'],
  ['in_service', 'In service'],
  ['completed', 'Completed'],
] as const;

const sliceColors = {
  due: '#002d9c',
  booked: '#0f62fe',
  in_service: '#4589ff',
  completed: '#78a9ff',
} as const;

function HeadlineColumns({ headline }: { headline: Dashboard['headline'] }) {
  const peak = Math.max(...headlines.map(([key]) => headline[key]));
  return <div className="headline-columns" aria-hidden="true">
    {headlines.map(([key, label]) => <div className="headline-column" key={key}>
      <span className="headline-value">{headline[key]}</span>
      <span className="headline-bar" style={{ height: peak === 0 ? '0%' : `${headline[key] / peak * 100}%` }} />
      <span className="headline-label">{label}</span>
    </div>)}
  </div>;
}

function StatusDonut({ counts }: { counts: Dashboard['byStatus'] }) {
  const radius = 36;
  const circumference = 2 * Math.PI * radius;
  const total = statuses.reduce((sum, [key]) => sum + counts[key], 0);
  let cursor = 0;
  const arcs = statuses.map(([key, label]) => {
    const length = total === 0 ? 0 : counts[key] / total * circumference;
    const arc = { key, label, length, offset: cursor, color: sliceColors[key] };
    cursor += length;
    return arc;
  });
  return <figure className="chart-card">
    <figcaption>Share of records</figcaption>
    {total === 0 ? <p>No records in these counts.</p> : <div className="flex flex-wrap items-center gap-4">
      <svg className="chart-donut" viewBox="0 0 96 96" aria-hidden="true">
        <circle cx="48" cy="48" r={radius} fill="none" stroke="#e8f0ff" strokeWidth="14" />
        {arcs.map((arc) => <circle key={arc.key} cx="48" cy="48" r={radius} fill="none" stroke={arc.color} strokeWidth="14"
          strokeDasharray={`${arc.length} ${circumference - arc.length}`} strokeDashoffset={-arc.offset} transform="rotate(-90 48 48)" />)}
      </svg>
      <ul className="m-0 grid list-none gap-2 p-0 text-sm">
        {statuses.map(([key, label]) => <li key={key} className="flex items-center gap-2">
          <span className="inline-block size-2.5 shrink-0 rounded-sm" style={{ background: sliceColors[key] }} aria-hidden="true" />
          <span>{label}</span>
          <span className="tabular-nums">{counts[key]}</span>
        </li>)}
      </ul>
    </div>}
  </figure>;
}

function WeekLine({ weeks }: { weeks: Week[] }) {
  const width = 320;
  const height = 128;
  const padX = 24;
  const padY = 20;
  const peak = Math.max(...weeks.map((week) => week.completed));
  const points = weeks.map((week, index) => {
    const x = padX + (weeks.length === 1 ? 0 : index / (weeks.length - 1) * (width - padX * 2));
    const y = peak === 0 ? height - padY : padY + (1 - week.completed / peak) * (height - padY * 2);
    return { x, y, week };
  });
  const line = points.map((point) => `${point.x},${point.y}`).join(' ');
  const area = `${points[0]?.x ?? padX},${height - padY} ${line} ${points.at(-1)?.x ?? width - padX},${height - padY}`;
  return <figure className="chart-card">
    <figcaption>Weekly completions</figcaption>
    <p className="text-sm text-muted">Same eight weeks as the table below. The last point is the current partial week.</p>
    <svg className="week-line" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Line chart of completions by UTC week">
      <polygon points={area} fill="#e8f0ff" />
      <polyline points={line} fill="none" stroke="#0f62fe" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      {points.map((point) => <circle key={point.week.weekStart} cx={point.x} cy={point.y} r="3.5" fill="#0f62fe" />)}
    </svg>
  </figure>;
}

export function Dashboard({ nav, onExpire }: { nav: number; onExpire: () => void }) {
  const parsed = parseReportHash(rawHash(), 'dashboard');
  const page = parsed?.page ?? 1;
  const report = useReportRead(parsed ? `/api/v1/dashboard?page=${page}&limit=${reportLimit}` : null, nav, onExpire, isDashboard);
  useEffect(() => {
    const current = parseReportHash(rawHash(), 'dashboard');
    if (current && current.canonical !== rawHash()) writeHash(current.canonical, 'replace');
  }, [nav]);
  const data = report.data;
  const max = data ? Math.max(...data.completionsByWeek.map((week) => week.completed)) : 0;
  const pages = Math.max(1, Math.ceil((data?.byTechnician.total ?? 0) / reportLimit));
  function show(next: number) {
    const bounded = Math.min(maxPage, Math.max(1, next));
    writeHash(bounded === 1 ? '#/dashboard' : `#/dashboard?page=${bounded}`, 'push');
  }
  return <div className="report">
    <TodayWork manager nav={nav} onExpire={onExpire} />
    <p><a href="/api/v1/service-records/export.csv" download="service-history.csv">Download service history CSV</a></p>
    <ReadState {...report} label="dashboard" />
    {data && <>
      <p>As of <time dateTime={data.asOf}>{utcDay(data.asOf)}</time>. Overdue vehicles include dismissed alerts. The navigation badge counts only undismissed alerts.</p>
      <section className="report-section" aria-labelledby="headline-heading">
        <h2 id="headline-heading">Fleet headlines</h2>
        <dl className="metrics">
          {headlines.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{data.headline[key]}</dd></div>)}
        </dl>
        <HeadlineColumns headline={data.headline} />
      </section>
      <section className="report-section" aria-labelledby="status-heading">
        <h2 id="status-heading">Records by status</h2>
        <div className="chart-split">
          <StatusDonut counts={data.byStatus} />
          <div className="bars" aria-hidden="true">
            {statuses.map(([key, label]) => {
              const count = data.byStatus[key];
              const peak = Math.max(...statuses.map(([status]) => data.byStatus[status]));
              return <div className="bar-row" key={key}>
                <span>{label}</span>
                <span className="bar-track"><span className="bar-fill" style={{ width: peak === 0 ? '0%' : `${count / peak * 100}%` }} /></span>
                <span className="bar-count">{count}</span>
              </div>;
            })}
          </div>
        </div>
        <div className="table-scroll"><table>
          <caption>Service records by status, including archived history</caption>
          <thead><tr><th scope="col">Status</th><th scope="col">Records</th></tr></thead>
          <tbody>{statuses.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td>{data.byStatus[key]}</td></tr>)}</tbody>
        </table></div>
      </section>
      <section className="report-section" aria-labelledby="week-heading">
        <h2 id="week-heading">Completions by UTC week</h2>
        <p>Eight Monday-start UTC weeks, oldest first. The last week is the current partial week. Counts come from the server and include zero weeks.</p>
        <WeekLine weeks={data.completionsByWeek} />
        <div className="bars" aria-hidden="true">
          {data.completionsByWeek.map((week, index) => <div className="bar-row" key={week.weekStart}>
            <span>{utcDay(week.weekStart)}{index === 7 ? ', current partial week' : ''}</span>
            <span className="bar-track"><span className="bar-fill" style={{ width: max === 0 ? '0%' : `${week.completed / max * 100}%` }} /></span>
            <span className="bar-count">{week.completed}</span>
          </div>)}
        </div>
        <div className="table-scroll"><table>
          <caption>Completions by UTC week. The last row is the current partial week.</caption>
          <thead><tr><th scope="col">Week starting</th><th scope="col">Completed</th><th scope="col">Week</th></tr></thead>
          <tbody>{data.completionsByWeek.map((week, index) => <tr key={week.weekStart}>
            <th scope="row"><time dateTime={week.weekStart}>{utcDay(week.weekStart)}</time></th>
            <td>{week.completed}</td>
            <td>{index === 7 ? 'Current partial week' : 'Earlier week'}</td>
          </tr>)}</tbody>
        </table></div>
      </section>
      <section className="report-section" aria-labelledby="technician-heading">
        <h2 id="technician-heading">Technician assignments</h2>
        <p>{data.byTechnician.total} technicians, including those with no current assignments.</p>
        {data.byTechnician.items.length ? <div className="table-scroll"><table>
          <caption>Current assignment counts</caption>
          <thead><tr><th scope="col">Email</th><th scope="col">Assigned records</th></tr></thead>
          <tbody>{data.byTechnician.items.map((technician) => <tr key={technician.id}>
            <th scope="row">{technician.email}</th><td>{technician.count}</td>
          </tr>)}</tbody>
        </table></div> : <p>{page > 1 ? 'No technicians on this page.' : 'No technicians.'}</p>}
        <div className="report-pager" role="group" aria-label="Technician pages">
          <button type="button" className="secondary" disabled={report.loading || page <= 1} onClick={() => show(page - 1)}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button type="button" className="secondary" disabled={report.loading || page >= pages || page >= maxPage} onClick={() => show(page + 1)}>Next</button>
        </div>
      </section>
    </>}
  </div>;
}
