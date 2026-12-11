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
import HoldRequestModal from '@/components/employee/HoldRequestModal';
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

// Proof and On Hold requests can only be submitted while the ticket is actively being worked.
const WORKING_STATUSES = ['in progress', 'reopened'];
const ON_HOLD_STATUSES = ['on hold', 'pending'];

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
 * The team lead's ticket modal actions: a "More actions" menu (resolve and request On Hold on a
 * ticket they work themself, escalate to the branch admin, acknowledge the countdown, hold or
 * resume, close) plus Take over for an escalated ticket. Every action asks for confirmation first.
 * onResolve(ticket), when given, marks the ticket as the team lead's own accepted ticket and opens
 * the proof flow. onDone(message) runs after a successful action; onError(message) when the server
 * refuses it.
 */
export default function ManagerTicketActions({ ticket, onDone, onError, onResolve }) {
  const flags = managerTicketActionFlags(ticket);
  const [dialog, setDialog] = useState(null); // 'escalate' | 'acknowledge' | 'hold' | 'requestHold' | 'resume' | 'close' | 'takeover'
  const [saving, setSaving] = useState(false);
  const [closeError, setCloseError] = useState('');

  // Working actions on a ticket the team lead accepted: submit proof, request On Hold from
  // Customer Service, or resume it. The direct hold/resume flags take precedence when the server
  // grants them, so the menu never lists two ways to do the same thing.
  const isOwnWork = typeof onResolve === 'function';
  const statusLower = String(ticket?.status || '').toLowerCase();
  const isWorking = WORKING_STATUSES.includes(statusLower);
  const isOnHold = ON_HOLD_STATUSES.includes(statusLower);
  const pendingHold = ticket?.hold_request_state === 'pending' || Boolean(ticket?.pending_hold_request);
  const showResolve = isOwnWork;
  const canResolve = isWorking && !pendingHold;
  const showRequestHold = isOwnWork && !isOnHold && !flags.canHold;
  const canRequestHold = isWorking && !pendingHold;
  const showResume = flags.canResume || (isOwnWork && isOnHold);

  // Escalate stays visible on the team lead's own ticket and whenever the server says why it is
  // blocked, greyed out with the reason, so the option never silently disappears.
  const { escalatedToBranchAdmin, noBranchAdmin } = escalationRowFlags(ticket);
  const showEscalate = flags.canEscalate || escalatedToBranchAdmin || noBranchAdmin || isOwnWork;
  const escalateBlockedReason = flags.canEscalate
    ? ''
    : escalatedToBranchAdmin
      ? 'The branch admin already has this ticket'
      : noBranchAdmin
        ? 'This branch has no branch admin to escalate to'
        : 'Only a ticket In Progress with you can be escalated to the branch admin';

  const workItems = showResolve || showRequestHold;
  const menuHasItems = workItems || showEscalate || flags.canAcknowledge || flags.canHold || showResume || flags.canClose;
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

  // The branch admin holds the ticket: the modal is read only for the team lead until it is sent back.
  if (escalatedToBranchAdmin && !dialog) {
    return (
      <span
        className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-[#252578]/30 bg-[#252578]/5 text-xs font-semibold text-[#252578]"
        title="You can act on this ticket again after the branch admin sends it back."
        data-testid="manager-with-branch-admin"
      >
        <ShieldCheck className="w-3.5 h-3.5" />
        With Branch Admin
      </span>
    );
  }

  const ticketId = Number(ticket?.ticket_ID);
  const endsTicket = flags.canClose;
  const hasSupervisorItems = showEscalate || flags.canAcknowledge || flags.canHold || showResume;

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
            {showResolve && (
              <DropdownMenuItem
                disabled={!canResolve}
                title={
                  pendingHold
                    ? 'Wait for or cancel the pending On Hold request first'
                    : canResolve ? 'Submit proof of completion' : `Cannot resolve while ${ticket?.status}`
                }
                onSelect={() => onResolve(ticket)}
                data-testid="manager-action-resolve"
              >
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Resolve
              </DropdownMenuItem>
            )}
            {showRequestHold && (
              <DropdownMenuItem
                disabled={!canRequestHold}
                title={
                  pendingHold
                    ? 'On Hold request pending Customer Service review'
                    : canRequestHold ? 'Request On Hold from Customer Service' : `Cannot request On Hold while ${ticket?.status}`
                }
                onSelect={() => open('requestHold')}
                data-testid="manager-action-request-hold"
              >
                <PauseCircle className="w-4 h-4 mr-2" />
                On Hold
              </DropdownMenuItem>
            )}
            {workItems && hasSupervisorItems && <DropdownMenuSeparator />}
            {showEscalate && (
              <DropdownMenuItem
                disabled={!flags.canEscalate}
                title={escalateBlockedReason || undefined}
                onSelect={() => open('escalate')}
                data-testid="manager-action-escalate"
              >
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
            {showResume && (
              <DropdownMenuItem onSelect={() => open('resume')} data-testid="manager-action-resume">
                <PlayCircle className="w-4 h-4 mr-2" />
                Resume
              </DropdownMenuItem>
            )}
            {(workItems || hasSupervisorItems) && endsTicket && <DropdownMenuSeparator />}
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

        <HoldRequestModal
          isOpen={dialog === 'requestHold'}
          ticket={dialog === 'requestHold' ? ticket : null}
          onClose={closeDialog}
          onSubmitted={() => {
            setDialog(null);
            onDone?.(`On Hold request sent for ${label(ticket)}. Customer Service will review it.`);
          }}
        />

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
