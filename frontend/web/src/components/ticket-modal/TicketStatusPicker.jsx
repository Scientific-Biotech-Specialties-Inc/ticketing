import React, { useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import CustomStatusSelect from '@/components/CustomStatusSelect';
import { changeTicketCustomStatus, ticketMatrixState } from '@/services/customStatusService';

/**
 * Status picker for a ticket that is In Progress or On Hold: its plain base status plus the
 * custom statuses with the same base the Transition Matrix allows. Switching changes only the
 * label: owner, SLA and assignment stay the same, and no notification is sent.
 *
 * Renders nothing outside In Progress or On Hold, or when no custom status applies.
 */
export default function TicketStatusPicker({ ticket, currentCustomStatus, onChanged }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const fromState = ticketMatrixState(ticket);
  const baseState = fromState === 'On Hold/Pending'
    ? 'on_hold'
    : (fromState === 'In Progress (CS-owned)' || fromState === 'In Progress (Employee-owned)' ? 'in_progress' : null);
  if (!baseState) return null;

  const ticketId = ticket?.ticket_ID || ticket?.id;

  const handleChange = async (value) => {
    const nextId = value === '' ? null : Number(value);
    if ((currentCustomStatus?.id ?? null) === nextId) return;
    setSaving(true);
    setError('');
    try {
      const res = await changeTicketCustomStatus(ticketId, nextId);
      onChanged?.(res?.custom_status ?? null);
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not change the status. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="ticket-status-picker">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <CustomStatusSelect
            id={`ticket-status-picker-${ticketId}`}
            label="Status"
            fromState={fromState}
            baseState={baseState}
            value={currentCustomStatus?.id ?? ''}
            onChange={handleChange}
            disabled={saving}
          />
        </div>
        {saving && <Loader2 size={16} className="mb-2 animate-spin text-muted-slate" aria-label="Saving status" />}
      </div>
      {error && (
        <p role="alert" className="flex items-center gap-2 text-xs text-red-600">
          <AlertCircle size={14} className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}
