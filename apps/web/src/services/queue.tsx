import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { MouseEvent } from 'react';
import {
  ServiceNavigation, ambiguousWrite, codePoints, isAssignmentPage, isQueryPage, isRecord, isTechnicianPage, isTimelinePage, isVehiclePage,
  reading, useServiceRead, useServiceWrite, utcInstant,
} from './api';
import type { Assignment, ServiceRecord, ServiceStatus, TechnicianOption, TimelineEvent, VehicleOption } from './api';
import type { QueueQuery as HashQuery } from './hash';
import { canonicalHash, listPath, maxPage, parseServiceHash, rawHash, recordHash, writeHash } from './hash';
import { LoadingSkeleton } from '../skeleton';
import { TodayWork } from '../reporting/today';
import './queue.css';

const statusLabel: Record<ServiceStatus, string> = { due: 'Due', booked: 'Booked', in_service: 'In service', completed: 'Completed' };
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const numbers = new Intl.NumberFormat();
const serviceRoot = '/api/v1/service-records';

function When({ at }: { at?: string }) {
  if (!at) return <>—</>;
  return <time dateTime={at}>{dates.format(new Date(at))} UTC</time>;
}

function ReadState({ loading, error, retry, label, data }: { loading: boolean; error?: string; retry: () => void; label: string; data?: unknown }) {
  if (loading && data === undefined) return <LoadingSkeleton label={label} />;
  return error ? <div><p className="problem" role="alert">{error}</p><button type="button" className="secondary" onClick={retry}>Retry</button></div> : null;
}

function pinnedTechnicians(technicians: TechnicianOption[], selected: string, known: Record<string, string>) {
  if (!/^[a-f0-9]{24}$/i.test(selected) || technicians.some((technician) => technician.id === selected)) return technicians;
  return [{ id: selected, email: known[selected] ?? selected }, ...technicians];
}

function TechnicianSelect({ id, technicians, known, label, required = false, selected, onChange }: {
  id: string; technicians: TechnicianOption[]; known: Record<string, string>; label: string; required?: boolean;
  selected: string; onChange: (id: string) => void;
}) {
  return <div className="queue-field">
    <label htmlFor={id}>{label}</label>
    <select id={id} name="technicianId" required={required} value={selected} onChange={(event) => onChange(event.target.value)}>
      <option value="">{required ? 'Choose a technician' : 'Any assigned technician'}</option>
      {pinnedTechnicians(technicians, selected, known).map((technician) => <option key={technician.id} value={technician.id}>{technician.email}</option>)}
    </select>
  </div>;
}

function Filters({ manager, query, technicians, known, onApply }: {
  manager: boolean; query: HashQuery; technicians: TechnicianOption[]; known: Record<string, string>; onApply: (query: HashQuery) => void;
}) {
  const [technicianId, setTechnicianId] = useState(query.technicianId ?? '');
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const q = String(data.get('q') ?? '').trim();
    const vehicleId = String(data.get('vehicleId') ?? '').trim();
    if (q && [...q].length > 100) return;
    if (vehicleId && !/^[a-f0-9]{24}$/i.test(vehicleId)) return;
    const next: HashQuery = { page: 1, limit: query.limit };
    if (q) next.q = q;
    if (vehicleId) next.vehicleId = vehicleId.toLowerCase();
    const status = String(data.get('status') ?? '');
    if (status === 'due' || status === 'booked' || status === 'in_service' || status === 'completed') next.status = status;
    const sort = String(data.get('sort') ?? '');
    if (sort === 'scheduledAt' || sort === 'status') next.sort = sort;
    if (String(data.get('direction') ?? '') === 'asc') next.direction = 'asc';
    if (manager && /^[a-f0-9]{24}$/i.test(technicianId)) next.technicianId = technicianId.toLowerCase();
    onApply(next);
  }
  return <form className="queue-filters" onSubmit={apply} aria-label="Service record filters">
    <div className="queue-field"><label htmlFor="service-search">Search</label>
      <input id="service-search" name="q" defaultValue={query.q ?? ''} maxLength={200} /></div>
    <div className="queue-field"><label htmlFor="vehicle-filter">Vehicle ID</label>
      <input id="vehicle-filter" name="vehicleId" defaultValue={query.vehicleId ?? ''} spellCheck={false} autoCapitalize="off" maxLength={24} /></div>
    <div className="queue-field"><label htmlFor="status-filter">Status</label>
      <select id="status-filter" name="status" defaultValue={query.status ?? ''}>
        <option value="">Any status</option>
        <option value="due">Needs service</option>
        <option value="booked">Scheduled</option>
        <option value="in_service">Under way</option>
        <option value="completed">Finished</option>
      </select></div>
    {manager && <TechnicianSelect id="technician-filter" technicians={technicians} known={known} label="Technician" selected={technicianId} onChange={setTechnicianId} />}
    <div className="queue-field"><label htmlFor="sort-filter">Sort</label>
      <select id="sort-filter" name="sort" defaultValue={query.sort ?? 'updatedAt'}>
        <option value="updatedAt">Recently updated</option>
        <option value="scheduledAt">Schedule</option>
        <option value="status">Status</option>
      </select></div>
    <div className="queue-field"><label htmlFor="direction-filter">Direction</label>
      <select id="direction-filter" name="direction" defaultValue={query.direction ?? 'desc'}>
        <option value="desc">Descending</option>
        <option value="asc">Ascending</option>
      </select></div>
    <button type="submit">Apply filters</button>
  </form>;
}

function CreateRecord({ vehicles, cursor, next, onPage, onExpire, onCreated }: {
  vehicles: VehicleOption[]; cursor: string | null; next: string | null; onPage: (after: string | null) => void;
  onExpire: () => void; onCreated: (id?: string) => void;
}) {
  const write = useServiceWrite(onExpire);
  const [description, setDescription] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const vehicleId = String(data.get('vehicleId') ?? '');
    const text = description.trim();
    if (!/^[a-f0-9]{24}$/i.test(vehicleId) || !text || codePoints(text) > 2000) return;
    void write.submit(serviceRoot, 'POST', { vehicleId, description: text }, (created) => {
      setDescription('');
      onCreated(isRecord(created) ? created.id : undefined);
    });
  }
  return <section className="queue-section" aria-labelledby="create-service-heading">
    <h2 id="create-service-heading">Create a service record</h2>
    <form onSubmit={submit} aria-busy={write.busy}>
      <div className="queue-field"><label htmlFor="create-vehicle">Vehicle</label>
        <select id="create-vehicle" name="vehicleId" required defaultValue="">
          <option value="">Choose a vehicle</option>
          {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.registration}{vehicle.archivedAt ? ' (archived)' : ''}</option>)}
        </select></div>
      <div className="queue-pager" role="group" aria-label="Vehicle choices">
        <button type="button" className="secondary" onClick={() => onPage(null)} disabled={!cursor}>First vehicles</button>
        <button type="button" className="secondary" onClick={() => { if (next) onPage(next); }} disabled={!next}>Next vehicles</button>
      </div>
      <div className="queue-field"><label htmlFor="create-description">Description</label>
        <textarea id="create-description" name="description" required value={description} readOnly={write.busy} maxLength={4000}
          onChange={(event) => setDescription(event.target.value)} /></div>
      {write.error && <p className="problem" role="alert">{write.error}</p>}
      <button type="submit" disabled={write.busy || !description.trim()}>{write.busy ? 'Creating…' : 'Create service record'}</button>
    </form>
  </section>;
}

function eventText(event: TimelineEvent, names: Record<string, string>) {
  const actor = event.actorId ? names[event.actorId] ?? 'Fleet team member' : 'System';
  if (event.type === 'created') return { title: 'Record created', actor, note: '' };
  if (event.type === 'statusChanged' && typeof event.details.from === 'string' && typeof event.details.to === 'string'
    && event.details.from in statusLabel && event.details.to in statusLabel) {
    const from = statusLabel[event.details.from as ServiceStatus];
    const to = statusLabel[event.details.to as ServiceStatus];
    return { title: `Status changed from ${from} to ${to}`, actor, note: '' };
  }
  if ((event.type === 'technicianAssigned' || event.type === 'technicianUnassigned') && typeof event.details.technicianId === 'string') {
    const name = names[event.details.technicianId];
    const action = event.type === 'technicianAssigned' ? 'Technician assigned' : 'Technician removed';
    return { title: name ? `${action}: ${name}` : action, actor, note: '' };
  }
  if (event.type === 'noteAdded' && typeof event.details.text === 'string') return { title: 'Note added', actor, note: event.details.text };
  return { title: 'Recorded event', actor, note: '' };
}

function Timeline({ id, revision, names, onExpire, onChanged }: {
  id: string; revision: number; names: Record<string, string>; onExpire: () => void; onChanged: () => void;
}) {
  const [after, setAfter] = useState<number | null>(null);
  const [stack, setStack] = useState<(number | null)[]>([null]);
  const [draft, setDraft] = useState('');
  const page = useServiceRead(`${serviceRoot}/${id}/timeline?limit=25${after === null ? '' : `&after=${after}`}`, revision, onExpire, isTimelinePage);
  const write = useServiceWrite(onExpire);
  const points = codePoints(draft.trim());
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || codePoints(text) > 2000) return;
    void write.submit(`${serviceRoot}/${id}/notes`, 'POST', { text }, () => {
      setDraft('');
      setAfter(null);
      setStack([null]);
      onChanged();
    });
  }
  return <section className="queue-section" aria-labelledby="timeline-heading">
    <h2 id="timeline-heading">Timeline</h2>
    <ReadState {...page} label="timeline" />
    {page.data && <ol className="timeline">
      {page.data.items.map((item) => {
        const text = eventText(item, names);
        return <li className="timeline-item" key={item.sequence}>
          <span className="timeline-mark" aria-hidden="true" />
          <div className="timeline-card">
            <strong>{text.title}</strong>
            {text.note && <p className="note-text">{text.note}</p>}
            <dl className="timeline-meta">
              <div><dt>Sequence</dt><dd>{item.sequence}</dd></div>
              <div><dt>Recorded by</dt><dd>{text.actor}</dd></div>
              <div><dt>When</dt><dd><When at={item.occurredAt} /></dd></div>
            </dl>
          </div>
        </li>;
      })}
    </ol>}
    {page.data?.items.length === 0 && <p>{stack.length === 1 ? 'No timeline events yet.' : 'No events on this page.'}</p>}
    <div className="queue-pager" role="group" aria-label="Timeline pages">
      <button type="button" className="secondary" disabled={stack.length === 1} onClick={() => {
        const previous = stack.slice(0, -1);
        setStack(previous);
        setAfter(previous.at(-1) ?? null);
      }}>Previous</button>
      <button type="button" className="secondary" disabled={page.data?.nextCursor == null} onClick={() => {
        const cursor = page.data?.nextCursor;
        if (typeof cursor !== 'number') return;
        setStack((items) => [...items, cursor]);
        setAfter(cursor);
      }}>Next</button>
    </div>
    <form className="note-form" onSubmit={add} aria-busy={write.busy}>
      <div className="note-composer">
        <label htmlFor={`note-${id}`}>Note</label>
        <textarea id={`note-${id}`} rows={5} value={draft} readOnly={write.busy} maxLength={4000} onChange={(event) => setDraft(event.target.value)} />
        <p className="queue-help">{points} / 2000 characters. A note cannot be edited or deleted.</p>
        {write.error && <p className="problem" role="alert">{write.error === ambiguousWrite
          ? 'Could not confirm whether the note was saved. Check the timeline before trying again.' : write.error}</p>}
        <div><button type="submit" disabled={write.busy || points < 1 || points > 2000}>{write.busy ? 'Adding note…' : 'Add note'}</button></div>
      </div>
    </form>
  </section>;
}

function Detail({ manager, id, revision, labels, technicians, known, onExpire, onChanged, onMissing }: {
  manager: boolean; id: string; revision: number; labels: Record<string, string>; technicians: TechnicianOption[];
  known: Record<string, string>; onExpire: () => void; onChanged: () => void; onMissing: () => void;
}) {
  const detail = useServiceRead(`${serviceRoot}/${id}`, revision, onExpire, isRecord);
  const reported = useRef(false);
  const names = { ...known, ...Object.fromEntries(technicians.map((technician) => [technician.id, technician.email])) };
  useEffect(() => {
    if (detail.missing && !reported.current) {
      reported.current = true;
      onMissing();
    }
  }, [detail.missing, onMissing]);
  const record = detail.data;
  return <section className="queue-section" aria-labelledby="service-detail-heading">
    <ReadState {...detail} label="service record" />
    {record && <>
      <h2 id="service-detail-heading">{record.description}</h2>
      <p><span className="status">{statusLabel[record.status]}</span></p>
      <dl className="queue-facts">
        <div><dt>Vehicle</dt><dd>{record.vehicleRegistration ?? labels[record.vehicleId] ?? 'Registration unavailable'}</dd></div>
        <div><dt>Updated</dt><dd><When at={record.updatedAt} /></dd></div>
        {record.scheduledAt && <div><dt>Scheduled</dt><dd><When at={record.scheduledAt} /></dd></div>}
        {record.dueAt && <div><dt>Due</dt><dd><When at={record.dueAt} /></dd></div>}
        {record.completedAt && <div><dt>Completed</dt><dd><When at={record.completedAt} /></dd></div>}
        {record.completedOdometer !== undefined && <div><dt>Odometer at completion</dt><dd>{numbers.format(record.completedOdometer)}</dd></div>}
      </dl>
      {manager && record.status === 'due' && <Book id={id} technicians={technicians} known={known} onExpire={onExpire} onChanged={onChanged} />}
      {manager && <Assignments id={id} revision={revision} names={names} known={known} technicians={technicians} onExpire={onExpire} onChanged={onChanged} />}
      {!manager && <DescriptionEditor record={record} onExpire={onExpire} onChanged={onChanged} />}
      {!manager && record.status === 'booked' && <StartWork id={id} onExpire={onExpire} onChanged={onChanged} />}
      {!manager && record.status === 'in_service' && <CompleteWork id={id} onExpire={onExpire} onChanged={onChanged} />}
      <Timeline id={id} revision={revision} names={names} onExpire={onExpire} onChanged={onChanged} />
    </>}
  </section>;
}

function Book({ id, technicians, known, onExpire, onChanged }: {
  id: string; technicians: TechnicianOption[]; known: Record<string, string>; onExpire: () => void; onChanged: () => void;
}) {
  const write = useServiceWrite(onExpire);
  const [technicianId, setTechnicianId] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const scheduledAt = utcInstant(String(new FormData(form).get('scheduledAt') ?? ''));
    if (!scheduledAt || !/^[a-f0-9]{24}$/i.test(technicianId)) {
      write.setError('Enter a UTC schedule and choose a technician.');
      return;
    }
    void write.submit(`${serviceRoot}/${id}/book`, 'POST', { scheduledAt, technicianId }, () => {
      onChanged();
      if (form.isConnected) form.reset();
      setTechnicianId('');
    });
  }
  return <form onSubmit={submit} aria-busy={write.busy}>
    <h3>Book service</h3>
    <div className="queue-field"><label htmlFor={`schedule-${id}`}>Schedule (UTC)</label>
      <input id={`schedule-${id}`} name="scheduledAt" type="datetime-local" required readOnly={write.busy} />
      <p className="queue-help">Enter the clock time in UTC. It is not converted from your local timezone.</p></div>
    <TechnicianSelect id={`booking-technician-${id}`} technicians={technicians} known={known} label="Booking technician" required selected={technicianId} onChange={setTechnicianId} />
    {write.error && <p className="problem" role="alert">{write.error}</p>}
    <button type="submit" disabled={write.busy}>{write.busy ? 'Booking…' : 'Book service'}</button>
  </form>;
}

function Assignments({ id, revision, names, known, technicians, onExpire, onChanged }: {
  id: string; revision: number; names: Record<string, string>; known: Record<string, string>; technicians: TechnicianOption[];
  onExpire: () => void; onChanged: () => void;
}) {
  const [after, setAfter] = useState<string | null>(null);
  const [stack, setStack] = useState<(string | null)[]>([null]);
  const roster = useServiceRead(`${serviceRoot}/${id}/assignments?limit=25${after ? `&after=${after}` : ''}`, revision, onExpire, isAssignmentPage);
  const write = useServiceWrite(onExpire);
  const [technicianId, setTechnicianId] = useState('');
  function change(path: string, method: 'PUT' | 'DELETE') {
    void write.submit(path, method, undefined, () => {
      setAfter(null);
      setStack([null]);
      setTechnicianId('');
      onChanged();
    });
  }
  return <section aria-labelledby="assignment-heading">
    <h3 id="assignment-heading">Assignments</h3>
    <ReadState {...roster} label="assignments" />
    {roster.data && <ul className="queue-list">
      {roster.data.items.map((item: Assignment) => <li key={item.technicianId}>
        <strong>{names[item.technicianId] ?? 'Technician'}</strong>
        <p className="queue-meta">Assigned <When at={item.assignedAt} /></p>
        <button type="button" className="secondary" disabled={write.busy} onClick={() => change(`${serviceRoot}/${id}/assignments/${item.technicianId}`, 'DELETE')}>Remove</button>
      </li>)}
    </ul>}
    {roster.data?.items.length === 0 && <p>No technicians assigned.</p>}
    <div className="queue-pager" role="group" aria-label="Assignment pages">
      <button type="button" className="secondary" disabled={stack.length === 1} onClick={() => {
        const previous = stack.slice(0, -1);
        setStack(previous);
        setAfter(previous.at(-1) ?? null);
      }}>Previous</button>
      <button type="button" className="secondary" disabled={!roster.data?.nextCursor} onClick={() => {
        const cursor = roster.data?.nextCursor;
        if (typeof cursor !== 'string') return;
        setStack((items) => [...items, cursor]);
        setAfter(cursor);
      }}>Next</button>
    </div>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (/^[a-f0-9]{24}$/i.test(technicianId)) change(`${serviceRoot}/${id}/assignments/${technicianId}`, 'PUT');
    }}>
      <TechnicianSelect id={`assign-technician-${id}`} technicians={technicians} known={known} label="Assign technician" required selected={technicianId} onChange={setTechnicianId} />
      {write.error && <p className="problem" role="alert">{write.error}</p>}
      <button type="submit" disabled={write.busy}>{write.busy ? 'Assigning…' : 'Assign technician'}</button>
    </form>
  </section>;
}

function DescriptionEditor({ record, onExpire, onChanged }: { record: ServiceRecord; onExpire: () => void; onChanged: () => void }) {
  const write = useServiceWrite(onExpire);
  const [description, setDescription] = useState<string>();
  const value = description ?? record.description;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = value.trim();
    if (!text || codePoints(text) > 2000 || text === record.description) return;
    void write.submit(`${serviceRoot}/${record.id}`, 'PATCH', { description: text }, () => {
      setDescription(undefined);
      onChanged();
    });
  }
  return <form onSubmit={submit} aria-busy={write.busy}>
    <div className="queue-field"><label htmlFor={`description-${record.id}`}>Description</label>
      <textarea id={`description-${record.id}`} required value={value} readOnly={write.busy} maxLength={4000}
        onChange={(event) => setDescription(event.target.value)} /></div>
    {write.error && <p className="problem" role="alert">{write.error}</p>}
    <button type="submit" disabled={write.busy || value.trim() === record.description}>{write.busy ? 'Saving…' : 'Save description'}</button>
  </form>;
}

function StartWork({ id, onExpire, onChanged }: { id: string; onExpire: () => void; onChanged: () => void }) {
  const write = useServiceWrite(onExpire);
  return <div>
    {write.error && <p className="problem" role="alert">{write.error}</p>}
    <button type="button" disabled={write.busy} onClick={() => void write.submit(`${serviceRoot}/${id}/start`, 'POST', undefined, onChanged)}>
      {write.busy ? 'Starting…' : 'Start service'}</button>
  </div>;
}

function CompleteWork({ id, onExpire, onChanged }: { id: string; onExpire: () => void; onChanged: () => void }) {
  const write = useServiceWrite(onExpire);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const instantValue = utcInstant(String(data.get('completedAt') ?? ''));
    const completedOdometer = reading(String(data.get('completedOdometer') ?? ''));
    if (!instantValue || completedOdometer === null) {
      write.setError('Enter a UTC completion time and a whole-number odometer.');
      return;
    }
    void write.submit(`${serviceRoot}/${id}/complete`, 'POST', { completedAt: instantValue, completedOdometer }, () => {
      onChanged();
      if (form.isConnected) form.reset();
    });
  }
  return <form onSubmit={submit} aria-busy={write.busy}>
    <h3>Complete service</h3>
    <div className="queue-field"><label htmlFor={`completed-${id}`}>Completion time (UTC)</label>
      <input id={`completed-${id}`} name="completedAt" type="datetime-local" required readOnly={write.busy} />
      <p className="queue-help">Enter the clock time in UTC. It is not converted from your local timezone.</p></div>
    <div className="queue-field"><label htmlFor={`odometer-${id}`}>Completed odometer</label>
      <input id={`odometer-${id}`} name="completedOdometer" inputMode="numeric" required readOnly={write.busy} /></div>
    {write.error && <p className="problem" role="alert">{write.error}</p>}
    <button type="submit" disabled={write.busy}>{write.busy ? 'Completing…' : 'Complete service'}</button>
  </form>;
}

export function Queue({ manager, nav, onExpire, onChanged }: {
  manager: boolean; nav: number; onExpire: () => void; onChanged: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false);
  const [vehicleAfter, setVehicleAfter] = useState<string | null>(null);
  const [technicianPage, setTechnicianPage] = useState(1);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [knownTechnicians, setKnownTechnicians] = useState<Record<string, string>>({});
  const parsed = parseServiceHash(rawHash(), manager);
  const location = parsed?.canonical;
  const query = parsed?.query ?? { page: 1, limit: 25 };
  const selected = parsed?.id;
  const list = useServiceRead(parsed ? listPath(query) : null, revision, onExpire, isQueryPage);
  const technicians = useServiceRead(manager ? `/api/v1/dashboard?page=${technicianPage}&limit=25` : null, 0, onExpire, isTechnicianPage);
  const vehicles = useServiceRead(manager ? `/api/v1/vehicles?limit=25&includeArchived=true${vehicleAfter ? `&after=${vehicleAfter}` : ''}` : null, 0, onExpire, isVehiclePage);
  const technicianOptions = technicians.data?.byTechnician.items ?? [];
  const known = { ...knownTechnicians, ...Object.fromEntries(technicianOptions.map((technician) => [technician.id, technician.email])) };
  const vehiclePage = vehicles.data;
  useEffect(() => {
    const current = parseServiceHash(rawHash(), manager);
    if (current && current.canonical !== rawHash()) writeHash(current.canonical, 'replace');
  }, [nav, manager]);
  useEffect(() => {
    const directory = technicians.data;
    if (!directory) return;
    setKnownTechnicians((current) => {
      const next = { ...current };
      let changed = false;
      for (const technician of directory.byTechnician.items) {
        if (next[technician.id] !== technician.email) {
          next[technician.id] = technician.email;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [technicians.data]);
  useEffect(() => {
    if (!vehiclePage) return;
    setLabels((current) => {
      const next = { ...current };
      let changed = false;
      for (const vehicle of vehiclePage.items) {
        if (next[vehicle.id] !== vehicle.registration) {
          next[vehicle.id] = vehicle.registration;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [vehiclePage]);
  function changed() {
    setRevision((value) => value + 1);
    onChanged();
  }
  function show(id?: string, next = query) {
    const page = Math.min(maxPage, Math.max(1, next.page));
    writeHash(canonicalHash(manager, id, { ...next, page }), 'push');
  }
  function follow(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    writeHash(href, 'push');
  }
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / query.limit));
  const technicianTotal = technicians.data?.byTechnician.total ?? 0;
  return <ServiceNavigation.Provider value={nav}><div className="queue">
    {!manager && <TodayWork manager={false} nav={nav + revision} onExpire={onExpire} />}
    {notice && <p className="problem" role="alert">{notice}</p>}
    <Filters key={location} manager={manager} query={query} technicians={technicianOptions} known={known} onApply={(next) => show(selected, next)} />
    {manager && <div className="queue-actions">
      <button type="button" onClick={() => setCreating((open) => !open)} aria-expanded={creating}>{creating ? 'Close form' : 'Create service record'}</button>
      <div className="queue-pager" role="group" aria-label="Technician directory">
        <button type="button" className="secondary" disabled={technicianPage === 1} onClick={() => setTechnicianPage((page) => page - 1)}>Previous technicians</button>
        <button type="button" className="secondary" disabled={technicianPage >= maxPage || technicianPage * 25 >= technicianTotal} onClick={() => setTechnicianPage((page) => Math.min(maxPage, page + 1))}>Next technicians</button>
      </div>
    </div>}
    {manager && creating && <CreateRecord vehicles={vehicles.data?.items ?? []} cursor={vehicleAfter}
      next={typeof vehicles.data?.nextCursor === 'string' ? vehicles.data.nextCursor : null}
      onPage={setVehicleAfter} onExpire={onExpire} onCreated={(id) => { setCreating(false); changed(); if (id) show(id); }} />}
    <ReadState {...list} label="service records" />
    {list.data && <p className="queue-meta">{list.data.total} matching {list.data.total === 1 ? 'record' : 'records'}</p>}
    {list.data?.items.length ? <ul className="queue-list">
      {list.data.items.map((record) => <li key={record.id}>
        <a href={recordHash(manager, record.id, query)} aria-current={record.id === selected ? 'page' : undefined}
          onClick={(event) => follow(event, recordHash(manager, record.id, query))}>{record.description}</a>
        <p className="queue-meta"><span className="status">{statusLabel[record.status]}</span><span>{record.vehicleRegistration ?? labels[record.vehicleId] ?? 'Registration unavailable'}</span></p>
      </li>)}
    </ul> : list.data && <p>{query.page > 1 ? 'No service records on this page.' : 'No service records match these filters.'}</p>}
    <div className="queue-pager" role="group" aria-label="Service record pages">
      <button type="button" className="secondary" disabled={list.loading || query.page <= 1} onClick={() => show(selected, { ...query, page: query.page - 1 })}>Previous</button>
      <span>Page {query.page} of {pages}</span>
      <button type="button" className="secondary" disabled={list.loading || query.page >= pages || query.page >= maxPage} onClick={() => show(selected, { ...query, page: query.page + 1 })}>Next</button>
    </div>
    {selected && <Detail key={selected} manager={manager} id={selected} revision={revision} labels={labels} technicians={technicianOptions} known={known}
      onExpire={onExpire} onChanged={changed} onMissing={() => {
        setNotice('This service record is no longer available.');
        writeHash(canonicalHash(manager, undefined, query), 'replace');
      }} />}
  </div></ServiceNavigation.Provider>;
}
