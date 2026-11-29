import React, { useEffect, useState } from 'react';
import { allowedCustomStatuses, getActiveCustomStatuses, BASE_STATE_LABELS } from '@/services/customStatusService';

/**
 * A status dropdown: the plain base status plus every active custom status with that base the
 * Transition Matrix allows from the ticket's current state. Renders nothing when there are no
 * custom options, so screens look exactly as before until a superadmin adds one.
 *
 * value: the chosen custom status id, or '' for the plain base.
 */
export default function CustomStatusSelect({
  id = 'custom-status-select',
  label = 'Status',
  fromState,
  baseState,
  value,
  onChange,
  disabled = false,
  onOptionsLoaded,
}) {
  const [options, setOptions] = useState([]);

  useEffect(() => {
    let alive = true;
    getActiveCustomStatuses()
      .then((active) => {
        if (!alive) return;
        const allowed = allowedCustomStatuses(active, fromState, baseState);
        setOptions(allowed);
        onOptionsLoaded?.(allowed);
      })
      .catch(() => {
        // Pickers simply show no custom options when the list cannot load.
        if (alive) setOptions([]);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromState, baseState]);

  if (options.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="block text-xs font-semibold text-gray-700">
        {label}
      </label>
      <select
        id={id}
        value={value ?? ''}
        onChange={(e) => onChange?.(e.target.value === '' ? '' : Number(e.target.value))}
        disabled={disabled}
        className="w-full rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm text-gray-800 outline-none focus:border-accent focus:ring-2 focus:ring-accent disabled:opacity-60"
      >
        <option value="">{BASE_STATE_LABELS[baseState] || 'Default'}</option>
        {options.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </div>
  );
}
