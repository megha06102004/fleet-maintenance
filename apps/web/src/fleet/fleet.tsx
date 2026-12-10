import { useState } from 'react';
import { cursorQuery, useFleetRead, useFleetWrite, vehicleHash, vehiclesPath } from './api';
import type { CursorPage, Service, Vehicle } from './api';
import { OdometerImport } from './odometer-import';
import { VehicleForm } from './vehicle-form';
import { LoadingSkeleton } from '../skeleton';
import './fleet.css';

const numbers = new Intl.NumberFormat();
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const statusLabel = { due: 'Due', booked: 'Booked', in_service: 'In service', completed: 'Completed' };
type ReadProps = { revision: number; onExpire: () => void };

function ReadState({ loading, error, retry, data }: { loading: boolean; error?: string; retry: () => void; data?: unknown }) {
  if (loading && data === undefined) return <LoadingSkeleton label="vehicles" />;
  return error ? <div><p className="problem" role="alert">{error}</p><button type="button" className="secondary" onClick={retry}>Retry</button></div> : null;
}

function useCursor() {
  const [stack, setStack] = useState<(string | null)[]>([null]);
  return {
    after: stack.at(-1) ?? null, page: stack.length,
    reset: () => setStack([null]),
    previous: () => setStack((items) => items.length > 1 ? items.slice(0, -1) : items),
    next: (after: string) => setStack((items) => items.at(-1) === after ? items : [...items, after]),
  };
}

function Pager({ cursor, next, loading, label }: { cursor: ReturnType<typeof useCursor>; next?: string | null; loading: boolean; label: string }) {
  return <div className="fleet-pager" role="group" aria-label={label}>
    <button type="button" className="secondary" disabled={loading || cursor.page === 1} onClick={cursor.previous}>Previous</button>
    <span>Page {cursor.page}</span>
    <button type="button" className="secondary" disabled={loading || !next} onClick={() => { if (next) cursor.next(next); }}>Next</button>
  </div>;
}

function VehicleState({ vehicle }: { vehicle: Vehicle }) {
  return <span className={vehicle.archivedAt ? 'vehicle-state archived' : 'vehicle-state'}>{vehicle.archivedAt ? 'Archived' : 'Active'}</span>;
}

function When({ at }: { at?: string }) {
  return at ? <time dateTime={at}>{dates.format(new Date(at))} UTC</time> : <>—</>;
}

function History({ id, revision, onExpire }: ReadProps & { id: string }) {
  const cursor = useCursor();
  const history = useFleetRead<CursorPage<Service>>(`${vehiclesPath}/${id}/service-records${cursorQuery(cursor.after)}`, revision, onExpire);
  return <section className="fleet-section" aria-labelledby="history-heading">
    <h2 id="history-heading">Service history</h2>
    <ReadState {...history} />
    {history.data?.items.length ? <ul className="history-list">
      {history.data.items.map((record) => <li key={record.id}>
        <strong>{statusLabel[record.status]}</strong><p>{record.description}</p>
        <dl className="fleet-facts">
          <div><dt>Created</dt><dd><When at={record.createdAt} /></dd></div>
          {record.dueAt && <div><dt>Due</dt><dd><When at={record.dueAt} /></dd></div>}
          {record.scheduledAt && <div><dt>Scheduled</dt><dd><When at={record.scheduledAt} /></dd></div>}
          {record.completedAt && <div><dt>Completed</dt><dd><When at={record.completedAt} /></dd></div>}
        </dl>
      </li>)}
    </ul> : history.data && <p>{cursor.page === 1 ? 'No service records yet.' : 'No service records on this page.'}</p>}
    {(history.data || cursor.page > 1) && <Pager cursor={cursor} next={history.error ? null : history.data?.nextCursor} loading={history.loading} label="Service history pages" />}
  </section>;
}

function VehicleDetail({ id, revision, onExpire, onChanged }: ReadProps & { id: string; onChanged: () => void }) {
  const url = `${vehiclesPath}/${id}`;
  const detail = useFleetRead<Vehicle>(url, revision, onExpire);
  const [saved, setSaved] = useState<{ vehicle: Vehicle; until: number }>();
  const [confirm, setConfirm] = useState(false);
  const write = useFleetWrite(onExpire);
  const vehicle = saved && (detail.dataRevision ?? -1) < saved.until ? saved.vehicle : detail.data;
  function changed(data: Vehicle) {
    setSaved({ vehicle: data, until: revision + 1 });
    setConfirm(false);
    onChanged();
  }
  function archive(restore: boolean) {
    void write.submit<Vehicle>(`${url}/${restore ? 'restore' : 'archive'}`, 'POST', undefined, changed);
  }
  return <>
    <p><a href={vehicleHash}>Back to vehicles</a></p>
    <ReadState {...detail} />
    {vehicle && <>
      <section className="fleet-section" aria-labelledby="vehicle-heading">
        <div className="fleet-actions"><h2 id="vehicle-heading">{vehicle.registration}</h2><VehicleState vehicle={vehicle} />
          <button type="button" className="secondary" onClick={detail.retry} disabled={detail.loading}>Refresh vehicle</button>
        </div>
        <p>{numbers.format(vehicle.odometer)} current odometer · {vehicle.make} {vehicle.model}</p>
        <h3>Edit vehicle</h3>
        <VehicleForm vehicle={vehicle} onExpire={onExpire} onSaved={changed} />
        <div className="fleet-section">
          {vehicle.archivedAt ? <button type="button" className="secondary" disabled={write.busy} onClick={() => archive(true)}>{write.busy ? 'Restoring…' : 'Restore vehicle'}</button>
            : !confirm ? <button type="button" className="secondary" onClick={() => setConfirm(true)}>Archive vehicle</button>
              : <div role="group" aria-label="Confirm archive">
                <p>Archiving removes this vehicle from the active list. Service history remains available.</p>
                <div className="fleet-actions"><button type="button" disabled={write.busy} onClick={() => archive(false)}>{write.busy ? 'Archiving…' : 'Confirm archive'}</button>
                  <button type="button" className="secondary" disabled={write.busy} onClick={() => setConfirm(false)}>Cancel</button></div>
              </div>}
          {write.error && <p className="problem" role="alert">{write.error}</p>}
        </div>
      </section>
      <History id={id} revision={revision} onExpire={onExpire} />
    </>}
  </>;
}

export function Fleet({ id, onExpire, onFleetChanged }: { id?: string; onExpire: () => void; onFleetChanged: () => void }) {
  const [revision, setRevision] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const cursor = useCursor();
  const list = useFleetRead<CursorPage<Vehicle>>(id ? null : `${vehiclesPath}${cursorQuery(cursor.after, showArchived)}`, revision, onExpire);
  function changed() {
    setRevision((value) => value + 1);
    onFleetChanged();
  }
  return <div className="fleet">
    {id ? <VehicleDetail key={id} id={id} revision={revision} onExpire={onExpire} onChanged={changed} />
      : <>
        <div className="fleet-actions fleet-section">
          <label className="archive-filter"><input type="checkbox" checked={showArchived} onChange={(event) => {
            setShowArchived(event.target.checked); cursor.reset();
          }} /> Include archived vehicles</label>
          <button className="secondary" type="button" onClick={list.retry} disabled={list.loading}>Refresh list</button>
          <button type="button" onClick={() => setCreating((show) => !show)} aria-expanded={creating}>{creating ? 'Close form' : 'Add vehicle'}</button>
        </div>
        {creating && <section className="fleet-section" aria-labelledby="create-heading"><h2 id="create-heading">Add a vehicle</h2>
          <VehicleForm onExpire={onExpire} onSaved={(vehicle) => { changed(); setCreating(false); window.location.hash = `${vehicleHash}/${vehicle.id}`; }} />
        </section>}
        <ReadState {...list} />
        {list.data?.items.length ? <div className="table-scroll"><table className="fleet-table vehicle-list">
          <caption>{showArchived ? 'Active and archived vehicles' : 'Active vehicles'}</caption>
          <thead><tr><th scope="col">Registration</th><th scope="col">Vehicle</th><th scope="col">Odometer</th><th scope="col">Status</th></tr></thead>
          <tbody>{list.data.items.map((vehicle) => <tr key={vehicle.id}>
            <th scope="row"><a href={`${vehicleHash}/${vehicle.id}`}>{vehicle.registration}</a></th>
            <td>{vehicle.make} {vehicle.model}</td><td>{numbers.format(vehicle.odometer)}</td><td><VehicleState vehicle={vehicle} /></td>
          </tr>)}</tbody>
        </table></div> : list.data && <p>{cursor.page > 1 ? 'No vehicles on this page.' : showArchived ? 'No vehicles yet.' : 'No active vehicles.'}</p>}
        {(list.data || cursor.page > 1) && <Pager cursor={cursor} next={list.error ? null : list.data?.nextCursor} loading={list.loading} label="Vehicle pages" />}
      </>}
    <OdometerImport onExpire={onExpire} onImported={changed} />
  </div>;
}
