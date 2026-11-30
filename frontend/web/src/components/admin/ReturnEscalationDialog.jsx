import React, { useState } from 'react';
import { CornerDownLeft } from 'lucide-react';
import { FormModal } from '@/components/ui/form-modal';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { returnAdminEscalation } from '@/services/ticketService';

const MIN_NOTE = 10;
const MAX_NOTE = 1000;

/**
 * The branch admin sends an escalation they hold back down: to the team lead (it stays escalated
 * with them, and they may escalate it again) or to Customer Service (it leaves Escalated).
 */
export default function ReturnEscalationDialog({ ticket, onClose, onReturned }) {
  const canTeamLead = Boolean(ticket?.can_return_to_team_lead);
  const [target, setTarget] = useState(canTeamLead ? 'team_lead' : 'cs');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  if (!ticket) return null;

  const teamLeadNames = (ticket.team_leads || []).map((p) => p.name).join(', ');
  const csName = ticket.escalated_by_cs?.name;
  const options = [
    {
      value: 'team_lead',
      label: 'Team Lead',
      hint: canTeamLead
        ? `Back to ${teamLeadNames || 'the team lead'}. It stays escalated with them.`
        : 'No active team lead on this escalation.',
      disabled: !canTeamLead,
    },
    {
      value: 'cs',
      label: 'Customer Service',
      hint: `Back to ${csName || 'Customer Service'}. The ticket leaves Escalated.`,
      disabled: false,
    },
  ];

  const handleSubmit = async () => {
    const trimmed = note.trim();
    if (trimmed.length < MIN_NOTE) {
      setError(`Write a note of at least ${MIN_NOTE} characters.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const result = await returnAdminEscalation(ticket.ticket_ID, target, trimmed);
      onReturned?.(ticket, target, result);
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not send this ticket back. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      isOpen
      onClose={onClose}
      onSubmit={handleSubmit}
      title="Send Back"
      subtitle={`${ticket.id || `Ticket #${ticket.ticket_ID}`}: ${ticket.title || ''}`}
      icon={CornerDownLeft}
      confirmLabel="Send Back"
      loading={saving}
      maxWidth="max-w-lg"
    >
      <div className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2" disabled={saving}>
          <legend className="mb-2 text-xs font-medium text-dark-slate">Send it back to</legend>
          {options.map((o) => (
            <label
              key={o.value}
              className={cn(
                'flex items-start gap-3 rounded-xl border p-3 text-left',
                target === o.value ? 'border-primary bg-primary/5' : 'border-border',
                o.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
              )}
            >
              <input
                type="radio"
                name="return-target"
                value={o.value}
                checked={target === o.value}
                disabled={o.disabled}
                onChange={() => setTarget(o.value)}
                className="mt-1 accent-primary"
              />
              <span className="flex flex-col">
                <span className="text-sm font-semibold text-dark-slate">{o.label}</span>
                <span className="text-xs text-muted-slate">{o.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="flex flex-col gap-2">
          <label htmlFor="return-escalation-note" className="text-xs font-medium text-dark-slate">
            Note
          </label>
          <Textarea
            id="return-escalation-note"
            value={note}
            maxLength={MAX_NOTE}
            rows={4}
            disabled={saving}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What should they do next?"
          />
          <div className="flex items-center justify-between text-xs">
            <span role={error ? 'alert' : undefined} className="text-destructive">{error}</span>
            <span className="text-muted-slate">{note.trim().length}/{MAX_NOTE}</span>
          </div>
        </div>
      </div>
    </FormModal>
  );
}
