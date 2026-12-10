import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useFleetWrite, vehiclesPath } from './api';
import type { ImportReport } from './api';

const reasons = new Map([
  ['INVALID_ODOMETER_ROW', 'Invalid registration, reading, or column count.'],
  ['VEHICLE_NOT_FOUND', 'No vehicle matches the registration.'],
  ['ODOMETER_REGRESSION', 'The reading is below the current odometer.'],
  ['ODOMETER_WRITE_FAILED', 'Write could not be confirmed. Check mileage and history before retrying.'],
]);
const labels = { updated: 'Updated', unchanged: 'Unchanged', rejected: 'Rejected' };

export function OdometerImport({ onExpire, onImported }: { onExpire: () => void; onImported: () => void }) {
  const fieldId = useId();
  const [file, setFile] = useState<File>();
  const [report, setReport] = useState<ImportReport>();
  const write = useFleetWrite(onExpire);

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || write.busy) return;
    setReport(undefined);
    if (!file.size || file.size > 64 * 1024) {
      write.setError('Choose a nonempty CSV up to 64 KiB.');
      return;
    }
    void write.submit<ImportReport>(`${vehiclesPath}/odometer-import`, 'POST', file, (data) => {
      setReport(data);
      // Even a rejected row may have committed if its acknowledgement was lost.
      onImported();
    });
  }

  return <section className="fleet-section" aria-labelledby="import-heading">
    <h2 id="import-heading">Import odometer CSV</h2>
    <p id={`${fieldId}-help`}>Use a UTF-8 CSV with header <code>registration,odometer</code>. Maximum 64 KiB and 250 data rows.</p>
    <form onSubmit={upload} aria-busy={write.busy}>
      <label htmlFor={fieldId}>CSV file</label>
      <input id={fieldId} type="file" accept=".csv,text/csv" required disabled={write.busy} aria-describedby={`${fieldId}-help`}
        onChange={(event) => { setFile(event.target.files?.[0]); setReport(undefined); write.setError(''); }} />
      <div><button type="submit" disabled={!file || write.busy}>{write.busy ? 'Importing…' : 'Import CSV'}</button></div>
    </form>
    {write.error && <p role="alert" className="problem">{write.error}</p>}
    {report && <div>
      <p role="status">{report.updated} updated, {report.unchanged} unchanged, {report.rejected} rejected</p>
      <div className="table-scroll"><table className="fleet-table">
        <caption>CSV row results</caption>
        <thead><tr><th scope="col">Row</th><th scope="col">Result</th><th scope="col">Reason</th></tr></thead>
        <tbody>{report.rows.map((row) => <tr key={row.row}>
          <th scope="row">{row.row}</th><td>{labels[row.status]}</td>
          <td>{row.code ? reasons.get(row.code) ?? 'This row could not be applied.' : '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </div>}
  </section>;
}
