import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { maxReading, useFleetWrite, vehiclesPath } from './api';
import type { Vehicle, VehicleFields } from './api';

const fields = [
  { name: 'registration', label: 'Registration' }, { name: 'make', label: 'Make' }, { name: 'model', label: 'Model' },
  { name: 'odometer', label: 'Odometer', min: 0, max: maxReading },
  { name: 'intervalDays', label: 'Service interval (days)', min: 1, max: 36500 },
  { name: 'intervalDistance', label: 'Service interval (distance)', min: 1, max: maxReading },
] as const;
const empty = { registration: '', make: '', model: '', odometer: '', intervalDays: '', intervalDistance: '' };

export function VehicleForm({ vehicle, onExpire, onSaved }: {
  vehicle?: Vehicle; onExpire: () => void; onSaved: (vehicle: Vehicle) => void;
}) {
  const key = useId();
  const [draft, setDraft] = useState<Partial<typeof empty>>({});
  const write = useFleetWrite(onExpire);
  const baseline = vehicle ?? empty;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entries = new FormData(event.currentTarget);
    const body = Object.fromEntries(fields.flatMap((field) => {
      const value = String(entries.get(field.name) ?? '').trim();
      const parsed = 'min' in field ? Number(value) : value;
      return vehicle && parsed === vehicle[field.name] ? [] : [[field.name, parsed]];
    })) as Partial<VehicleFields>;
    if (!Object.keys(body).length) return;
    void write.submit<Vehicle>(vehicle ? `${vehiclesPath}/${vehicle.id}` : vehiclesPath, vehicle ? 'PATCH' : 'POST', body, (saved) => {
      setDraft({});
      onSaved(saved);
    });
  }

  return <form onSubmit={save} className="fleet-form" aria-busy={write.busy}>
    {fields.map((field) => <div key={field.name}>
      <label htmlFor={`${key}-${field.name}`}>{field.label}</label>
      <input id={`${key}-${field.name}`} name={field.name} required readOnly={write.busy} value={draft[field.name] ?? baseline[field.name]}
        {...('min' in field ? { type: 'number', step: 1, min: field.min, max: field.max } : {
          type: 'text', ...(field.name === 'registration' ? { pattern: '[A-Za-z0-9 \\-]+' } : {}),
        })}
        onChange={(event) => setDraft({ ...draft, [field.name]: event.target.value })} />
    </div>)}
    {write.error && <p className="problem fleet-wide" role="alert">{write.error}</p>}
    <div className="fleet-wide"><button type="submit" disabled={write.busy || (!!vehicle && !fields.some(({ name }) => draft[name] !== undefined && draft[name] !== String(vehicle[name])))}>
      {write.busy ? 'Saving…' : vehicle ? 'Save changes' : 'Create vehicle'}
    </button></div>
  </form>;
}
