import React, { useState } from 'react';
import { ArrowUpCircle, CheckCircle2, ChevronDown, Hand, PauseCircle, PlayCircle, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { HoldTicketDialog, ResolveRemarksDialog } from '@/components/CSModals';
import EscalateToBranchAdminDialog from '@/components/manager/EscalateToBranchAdminDialog';
import { escalationRowFlags } from '@/components/manager/EscalationRowActions';
import { ticketMatrixState } from '@/services/customStatusService';
import {
  acknowledgeEscalation,
  closeTicket,
  holdTicket,
  resumeTicket,
  takeOverTicket,
} from '@/services/ticketService';

const label = (ticket) => ticket?.id || `Ticket #${ticket?.ticket_ID}`;
const errorText = (err, fallback) => err?.response?.data?.message || fallback;

/**
 * Which supervisor actions the team lead gets on a ticket, read from the manager ticket list
 * payload (the server applies the same rules when the action is sent).
 */
export function managerTicketActionFlags(ticket) {
  const { canEscalateToBranchAdmin, canAcknowledge } = escalationRowFlags(ticket);
  return {
    canEscalate: canEscalateToBranchAdmin,
    canAcknowledge,
    canHold: Boolean(ticket?.can_hold),
    canResume: Boolean(ticket?.can_resume),
    canClose: Boolean(ticket?.can_close),
    canTakeOver: Boolean(ticket?.can_take_over),
  };
}

/**
 * The team lead's ticket modal actions: a "More actions" menu (escalate to the branch admin,
 * acknowledge the countdown, hold or resume, close) plus Take over for an escalated ticket.
 * Every action asks for confirmation first. onDone(message) runs after a successful action;
 * onError(message) when the server refuses it.
 */
export default function ManagerTicketActions({ ticket, onDone, onError }) {
  const flags = managerTicketActionFlags(ticket);
  const [dialog, setDialog] = useState(null); // 'escalate' | 'acknowledge' | 'hold' | 'resume' | 'close' | 'takeover'
  const [saving, setSaving] = useState(false);
  const [closeError, setCloseError] = useState('');

  const menuHasItems = flags.canEscalate || flags.canAcknowledge || flags.canHold || flags.canResume || flags.canClose;
  if (!menuHasItems && !flags.canTakeOver && !dialog) return null;

  const open = (name) => {
    setCloseError('');
    setDialog(name);
  };
  const closeDialog = () => {
    if (!saving) setDialog(null);
  };

  const run = async (action, successText, fallbackError, { keepOpenOnError = false } = {}) => {
    setSaving(true);
    try {
      await action();
      setDialog(null);
      onDone?.(successText);
    } catch (err) {
      const message = errorText(err, fallbackError);
      if (keepOpenOnError) {
        setCloseError(message);
      } else {
        setDialog(null);
        onError?.(message);
      }
    } finally {
      setSaving(false);
    }
  };

  const ticketId = Number(ticket?.ticket_ID);
  const endsTicket = flags.canClose;
  const hasUpperItems = flags.canEscalate || flags.canAcknowledge || flags.canHold || flags.canResume;

  return (
    <>
      {menuHasItems && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              className="h-9 px-3.5 text-xs font-semibold gap-1.5 cursor-pointer"
              data-testid="manager-more-actions"
            >
              <span>More actions</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="min-w-[220px]">
            {flags.canEscalate && (
              <DropdownMenuItem onSelect={() => open('escalate')} data-testid="manager-action-escalate">
                <ArrowUpCircle className="w-4 h-4 mr-2" />
                Escalate to Branch Admin
              </DropdownMenuItem>
            )}
            {flags.canAcknowledge && (
              <DropdownMenuItem onSelect={() => open('acknowledge')} data-testid="manager-action-acknowledge">
                <ShieldCheck className="w-4 h-4 mr-2" />
                Acknowledge Escalation
              </DropdownMenuItem>
            )}
            {flags.canHold && (
              <DropdownMenuItem onSelect={() => open('hold')} data-testid="manager-action-hold">
                <PauseCircle className="w-4 h-4 mr-2" />
                Put On Hold
              </DropdownMenuItem>
            )}
            {flags.canResume && (
              <DropdownMenuItem onSelect={() => open('resume')} data-testid="manager-action-resume">
                <PlayCircle className="w-4 h-4 mr-2" />
                Resume
              </DropdownMenuItem>
            )}
            {hasUpperItems && endsTicket && <DropdownMenuSeparator />}
            {flags.canClose && (
              <DropdownMenuItem destructive onSelect={() => open('close')} data-testid="manager-action-close">
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Close Ticket
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {flags.canTakeOver && (
        <Button
          type="button"
          size="sm"
          title="Work this escalated ticket yourself. Your department's assignees are released."
          onClick={() => open('takeover')}
          className="h-9 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold gap-1.5 cursor-pointer"
          data-testid="manager-action-take-over"
        >
          <Hand className="w-3.5 h-3.5" />
          <span>Take Over</span>
        </Button>
      )}

      {/* Dialogs render in portals/fixed overlays; React events still bubble, so keep them off the row. */}
      <span className="contents" onClick={(e) => e.stopPropagation()}>
        {dialog === 'escalate' && (
          <EscalateToBranchAdminDialog
            ticket={ticket}
            onClose={closeDialog}
            onEscalated={() => {
              setDialog(null);
              onDone?.(`${label(ticket)} was escalated to the branch admin.`);
            }}
          />
        )}

        <ConfirmationModal
          isOpen={dialog === 'acknowledge'}
          onClose={closeDialog}
          onConfirm={() => run(
            () => acknowledgeEscalation(ticketId),
            `${label(ticket)} stays with you and will not move to the branch admin automatically.`,
            'Could not acknowledge this escalation. Try again.'
          )}
          title="Acknowledge this escalation?"
          description="The countdown stops and the ticket stays with you instead of moving to the branch admin automatically."
          confirmLabel="Acknowledge"
          variant="primary"
          loading={saving}
        />

        {dialog === 'hold' && (
          <HoldTicketDialog
            isOpen
            onClose={closeDialog}
            isSaving={saving}
            ticketState={ticketMatrixState(ticket)}
            onConfirm={(reason, customStatusId) => run(
              () => holdTicket(ticketId, reason, customStatusId),
              `${label(ticket)} is on hold.`,
              'Could not put this ticket on hold. Try again.'
            )}
          />
        )}

        <ConfirmationModal
          isOpen={dialog === 'resume'}
          onClose={closeDialog}
          onConfirm={() => run(
            () => resumeTicket(ticketId),
            `${label(ticket)} was resumed.`,
            'Could not resume this ticket. Try again.'
          )}
          title="Resume this ticket?"
          description="The ticket goes back to In Progress and its SLA clock continues."
          confirmLabel="Resume"
          variant="primary"
          loading={saving}
        />

        {dialog === 'close' && (
          <ResolveRemarksDialog
            isSaving={saving}
            error={closeError}
            onCancel={closeDialog}
            onConfirm={(remarks) => run(
              () => closeTicket(ticketId, remarks),
              `${label(ticket)} was closed.`,
              'Could not close this ticket. Try again.',
              { keepOpenOnError: true }
            )}
          />
        )}

        <ConfirmationModal
          isOpen={dialog === 'takeover'}
          onClose={closeDialog}
          onConfirm={() => run(
            () => takeOverTicket(ticketId),
            `You took over ${label(ticket)}. It is now In Progress under My Tickets.`,
            'Could not take over this ticket. Try again.'
          )}
          title="Take over this ticket?"
          description="You become the one working it. Assignees from your department are released and notified; other departments stay on it. The escalation countdown stops, the resolution SLA keeps running, and you finish it by submitting proof for Customer Service to evaluate."
          confirmLabel="Take Over"
          variant="primary"
          loading={saving}
        />
      </span>
    </>
  );
}
