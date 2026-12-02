import React, { useEffect, useState } from 'react';
import { ArrowUpCircle } from 'lucide-react';
import { FormModal } from '@/components/ui/form-modal';
import { Textarea } from '@/components/ui/textarea';
import { escalateTicketToBranchAdmin } from '@/services/ticketService';

const MIN_REASON = 10;
const MAX_REASON = 1000;

/**
 * Team lead step of the escalation chain (CS -> team lead -> branch admin): the team lead an
 * escalated ticket went to passes it on to the branch admin of the ticket's branch (again after a return).
 * A team lead working a ticket themself escalates it here too; it becomes Escalated with the branch admin.
 */
export default function EscalateToBranchAdminDialog({ ticket, onClose, onEscalated }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setReason('');
    setError('');
  }, [ticket?.ticket_ID]);

  if (!ticket) return null;

  const handleSubmit = async () => {
    const trimmed = reason.trim();
    if (trimmed.length < MIN_REASON) {
      setError(`Give a reason of at least ${MIN_REASON} characters.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await escalateTicketToBranchAdmin(ticket.ticket_ID, trimmed);
      onEscalated?.(ticket);
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not escalate this ticket. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      isOpen
      onClose={onClose}
      onSubmit={handleSubmit}
      title="Escalate to Branch Admin"
      subtitle={`${ticket.id || `Ticket #${ticket.ticket_ID}`}: ${ticket.title || ''}`}
      icon={ArrowUpCircle}
      confirmLabel="Escalate"
      loading={saving}
      maxWidth="max-w-lg"
    >
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-slate">
          The branch admin of this ticket&apos;s branch is notified and can step in. If they return it to you, you can escalate it again.
        </p>
        <label htmlFor="branch-admin-escalation-reason" className="text-xs font-medium text-dark-slate">
          Reason <span className="text-red-500" aria-hidden="true">*</span>
        </label>
        <Textarea
          id="branch-admin-escalation-reason"
          aria-required="true"
          value={reason}
          maxLength={MAX_REASON}
          rows={4}
          disabled={saving}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Why does this need the branch admin?"
        />
        <div className="flex items-center justify-between text-xs">
          <span role={error ? 'alert' : undefined} className="text-destructive">{error}</span>
          <span className="text-muted-slate">{reason.trim().length}/{MAX_REASON}</span>
        </div>
      </div>
    </FormModal>
  );
}
