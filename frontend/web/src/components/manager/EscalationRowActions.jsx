import React, { useState } from 'react';
import { ArrowUpCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/context/ToastContext';
import { acknowledgeEscalation } from '@/services/ticketService';
import EscalateToBranchAdminDialog from '@/components/manager/EscalateToBranchAdminDialog';

/**
 * The team lead's escalation flags for one ticket row, read from the ticket payload.
 * Acknowledge only makes sense while the countdown to the branch admin is still open.
 */
export function escalationRowFlags(ticket) {
  const canEscalateToBranchAdmin = Boolean(ticket?.can_escalate_to_branch_admin);
  return {
    canEscalateToBranchAdmin,
    // The viewer is the team lead, but the branch has no branch admin to escalate to.
    noBranchAdmin: Boolean(ticket?.no_branch_admin),
    escalatedToBranchAdmin: Boolean(ticket?.escalated_to_branch_admin),
    canAcknowledge: canEscalateToBranchAdmin
      && ['running', 'paused'].includes(ticket?.escalation_timer?.state),
  };
}

const ticketLabel = (ticket) => ticket?.id || `Ticket #${ticket?.ticket_ID}`;

/**
 * Team lead row actions on a manager ticket list: escalate to the branch admin, acknowledge the
 * countdown so the ticket stays with the team lead, and the "With Branch Admin" badge once it moved up.
 * When the branch has no branch admin the Escalate button shows disabled: the team lead is the top.
 * Renders nothing when none of them apply. onChanged reloads the list after an action.
 */
export default function EscalationRowActions({ ticket, onChanged }) {
  const toast = useToast();
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const { canEscalateToBranchAdmin, noBranchAdmin, escalatedToBranchAdmin, canAcknowledge } = escalationRowFlags(ticket);

  if (!canEscalateToBranchAdmin && !noBranchAdmin && !escalatedToBranchAdmin && !canAcknowledge) return null;

  const handleEscalated = async () => {
    setEscalateOpen(false);
    toast.success(`${ticketLabel(ticket)} was escalated to the branch admin.`, 'Escalated');
    await onChanged?.();
  };

  const handleAcknowledge = async () => {
    setAcknowledging(true);
    try {
      await acknowledgeEscalation(ticket.ticket_ID);
      toast.success(`${ticketLabel(ticket)} stays with you and will not move to the branch admin automatically.`, 'Acknowledged');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not acknowledge this escalation. Try again.');
    } finally {
      setAcknowledging(false);
      await onChanged?.();
    }
  };

  return (
    <>
      {canEscalateToBranchAdmin && (
        <Button
          size="sm"
          variant="outline"
          title="Escalate this ticket to the branch admin"
          onClick={(e) => {
            e.stopPropagation();
            setEscalateOpen(true);
          }}
          className="text-xs h-7 px-2.5 font-medium gap-1 cursor-pointer"
        >
          <ArrowUpCircle className="w-3 h-3" />
          <span>Escalate</span>
        </Button>
      )}
      {noBranchAdmin && (
        // A disabled button fires no pointer events, so the wrapper carries the tooltip.
        <span title="No branch admin in this branch. The escalation stays with you.">
          <Button
            size="sm"
            variant="outline"
            disabled
            aria-label="Escalate (no branch admin in this branch)"
            className="text-xs h-7 px-2.5 font-medium gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ArrowUpCircle className="w-3 h-3" />
            <span>Escalate</span>
          </Button>
        </span>
      )}
      {canAcknowledge && (
        <Button
          size="sm"
          variant="outline"
          disabled={acknowledging}
          title="Take ownership so this ticket does not move to the branch admin automatically"
          onClick={(e) => {
            e.stopPropagation();
            handleAcknowledge();
          }}
          className="text-xs h-7 px-2.5 font-medium gap-1 cursor-pointer"
        >
          {acknowledging
            ? <Loader2 className="w-3 h-3 animate-spin" />
            : <CheckCircle2 className="w-3 h-3" />}
          <span>Acknowledge</span>
        </Button>
      )}
      {escalatedToBranchAdmin && (
        <Badge variant="medium-warning" className="text-[10px]" title="This ticket was escalated to the branch admin">
          With Branch Admin
        </Badge>
      )}
      {escalateOpen && (
        // React events bubble through the dialog's portal; keep them from reaching the row's click handler.
        <span className="contents" onClick={(e) => e.stopPropagation()}>
          <EscalateToBranchAdminDialog
            ticket={ticket}
            onClose={() => setEscalateOpen(false)}
            onEscalated={handleEscalated}
          />
        </span>
      )}
    </>
  );
}
