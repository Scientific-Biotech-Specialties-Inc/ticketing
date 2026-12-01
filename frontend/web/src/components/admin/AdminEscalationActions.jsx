import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, CornerDownLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { ResolveRemarksDialog } from '@/components/CSModals';
import ReturnEscalationDialog from '@/components/admin/ReturnEscalationDialog';
import { closeTicket } from '@/services/ticketService';

const label = (ticket) => ticket?.id || `Ticket #${ticket?.ticket_ID}`;

/**
 * The branch admin's escalation actions inside the ticket modal, like the team lead's: a
 * "More actions" menu with Send back (to the team lead or Customer Service) and Resolve. Each one
 * opens its own confirmation dialog. Reassign is the modal's own primary button.
 * onReturned(ticket, target) and onResolved(ticket) run after a successful action.
 */
export default function AdminEscalationActions({ ticket, onReturned, onResolved }) {
  const [dialog, setDialog] = useState(null); // 'return' | 'resolve'
  const [saving, setSaving] = useState(false);
  const [resolveError, setResolveError] = useState('');

  const open = (name) => {
    setResolveError('');
    setDialog(name);
  };

  const handleResolve = async (remarks) => {
    setSaving(true);
    setResolveError('');
    try {
      await closeTicket(ticket.ticket_ID, remarks);
      setDialog(null);
      await onResolved?.(ticket);
    } catch (err) {
      setResolveError(err?.response?.data?.message || `Failed to resolve ${label(ticket)}.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            className="h-9 px-4 text-xs font-semibold gap-2 cursor-pointer"
            data-testid="admin-more-actions"
          >
            <span>More actions</span>
            <ChevronDown className="w-4 h-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="min-w-[220px]">
          <DropdownMenuItem onSelect={() => open('return')} data-testid="admin-action-send-back">
            <CornerDownLeft className="w-4 h-4 mr-2" />
            Send Back
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onSelect={() => open('resolve')} data-testid="admin-action-resolve">
            <CheckCircle2 className="w-4 h-4 mr-2" />
            Resolve Ticket
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Dialogs render in portals/fixed overlays; React events still bubble, so keep them contained. */}
      <span className="contents" onClick={(e) => e.stopPropagation()}>
        {dialog === 'return' && (
          <ReturnEscalationDialog
            ticket={ticket}
            onClose={() => setDialog(null)}
            onReturned={async (t, target) => {
              setDialog(null);
              await onReturned?.(t, target);
            }}
          />
        )}

        {dialog === 'resolve' && (
          <ResolveRemarksDialog
            isSaving={saving}
            error={resolveError}
            onCancel={() => { if (!saving) { setDialog(null); setResolveError(''); } }}
            onConfirm={handleResolve}
          />
        )}
      </span>
    </>
  );
}
