import React, { useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { CheckCircle2, PauseCircle, Pencil, PlayCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import SlaStatusBadge from '@/components/sla/SlaStatusBadge';
import { holdRequestDisplayStatus } from '@/utils/holdRequestStatus';
import EscalationRowActions from '@/components/manager/EscalationRowActions';
import HoldRequestModal from '@/components/employee/HoldRequestModal';
import { resumeTicket } from '@/services/ticketService';

// Proof and On Hold requests can only be submitted while the ticket is actively being worked.
const WORKING_STATUSES = ['in progress', 'reopened'];
const ON_HOLD_STATUSES = ['on hold', 'pending'];

/**
 * Tickets the manager accepted and works themself. They can open the full update view, request
 * On Hold (or resume an On Hold ticket), or submit proof to resolve; CS evaluates proof before closing.
 */
export default function ManagerMyTicketsPanel({
  tickets,
  loading,
  managerBase = '/service-manager',
  onOpen,
  onResolve,
  onChanged,
  onNotice,
}) {
  const inRouter = useInRouterContext();
  const navigate = inRouter ? useNavigate() : null;
  const [holdTarget, setHoldTarget] = useState(null);
  const [resumeTarget, setResumeTarget] = useState(null);
  const [resuming, setResuming] = useState(false);

  const openUpdate = (t) => {
    if (navigate) {
      navigate(`${managerBase}/ticket-update`, {
        state: { ticketId: t.ticket_ID, ticket: t, returnTo: `${managerBase}/tickets` },
      });
    } else {
      onOpen?.(t);
    }
  };

  const handleResume = async () => {
    if (!resumeTarget) return;
    setResuming(true);
    try {
      await resumeTicket(resumeTarget.ticket_ID);
      onNotice?.({
        tone: 'success',
        text: `${resumeTarget.id} was resumed and is back In Progress.`,
      });
      await onChanged?.();
    } catch (err) {
      onNotice?.({
        tone: 'error',
        text: err?.response?.data?.message || 'Failed to resume the ticket. Please try again.',
      });
    } finally {
      setResuming(false);
      setResumeTarget(null);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden" data-testid="manager-my-tickets">
      <div className="p-4 border-b border-border">
        <h2 className="text-sm font-bold text-slate-dark">My Tickets</h2>
        <p className="text-xs text-slate-muted">
          Tickets you accepted. Update status, request On Hold, or submit proof to resolve. Customer Service evaluates the proof before the ticket closes.
        </p>
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 border-b border-border">
              <TableHead className="w-28 font-semibold text-xs">Ticket ID</TableHead>
              <TableHead className="min-w-[260px] font-semibold text-xs">Subject &amp; Equipment</TableHead>
              <TableHead className="w-28 font-semibold text-xs">Priority</TableHead>
              <TableHead className="w-36 font-semibold text-xs">Status</TableHead>
              <TableHead className="w-36 font-semibold text-xs">SLA Due Date</TableHead>
              <TableHead className="w-64 text-right font-semibold text-xs">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <DataTableSkeleton columns={6} rows={4} />
            ) : tickets.length === 0 ? (
              <DataTableEmptyState
                colSpan={6}
                title="You have no accepted tickets"
                description="Accept a ticket from All Tickets or the Department Queue and it shows up here."
              />
            ) : (
              tickets.map((t) => {
                const statusLower = String(t.status || '').toLowerCase();
                const isWorking = WORKING_STATUSES.includes(statusLower);
                const isOnHold = ON_HOLD_STATUSES.includes(statusLower);
                const pendingHold = t.hold_request_state === 'pending' || Boolean(t.pending_hold_request);
                const canResolve = isWorking && !pendingHold;
                const canRequestHold = isWorking && !pendingHold;
                const badgeLabel = holdRequestDisplayStatus(t, t.custom_status?.name || t.status);

                return (
                  <TableRow
                    key={t.ticket_ID}
                    data-testid={`manager-my-ticket-${t.ticket_ID}`}
                    onClick={() => onOpen(t)}
                    className="cursor-pointer hover:bg-slate-50/80 transition-colors duration-150"
                  >
                    <TableCell className="font-mono text-xs font-bold text-primary">{t.id}</TableCell>
                    <TableCell>
                      <p className="text-xs font-bold text-foreground line-clamp-1" title={t.title}>{t.title}</p>
                      <p className="text-[11px] text-muted-foreground line-clamp-1">
                        {t.description || 'No equipment details provided.'}
                      </p>
                    </TableCell>
                    <TableCell>
                      <PriorityBadge priority={t.priority} color={t.priority_color} className="text-[10px]" />
                    </TableCell>
                    <TableCell>
                      <Badge variant={getStatusBadgeVariant(holdRequestDisplayStatus(t))} className="text-[10px]">
                        {badgeLabel}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <SlaStatusBadge ticket={t} dueDate={t.dueDate} />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          title="Open full ticket update view (status, notes, work logs, hold)"
                          onClick={(e) => {
                            e.stopPropagation();
                            openUpdate(t);
                          }}
                          className="text-xs h-7 px-2 gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Update</span>
                        </Button>
                        {isOnHold ? (
                          <Button
                            size="sm"
                            variant="outline"
                            title="Resume this ticket back to In Progress"
                            onClick={(e) => {
                              e.stopPropagation();
                              setResumeTarget(t);
                            }}
                            className="text-xs h-7 px-2 gap-1 cursor-pointer"
                          >
                            <PlayCircle className="w-3 h-3" />
                            <span>Resume</span>
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canRequestHold}
                            title={
                              pendingHold
                                ? 'On Hold request pending Customer Service review'
                                : isWorking
                                  ? 'Request On Hold from Customer Service'
                                  : `Cannot request On Hold while ${t.status}`
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (canRequestHold) setHoldTarget(t);
                            }}
                            className="text-xs h-7 px-2 gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <PauseCircle className="w-3 h-3" />
                            <span>On Hold</span>
                          </Button>
                        )}
                        <Button
                          size="sm"
                          disabled={!canResolve}
                          title={
                            pendingHold
                              ? 'Wait for or cancel the pending On Hold request first'
                              : canResolve
                                ? 'Submit proof of completion'
                                : `Cannot resolve while ${t.status}`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            if (canResolve) onResolve(t);
                          }}
                          className="text-xs h-7 px-2 bg-[#252578] hover:bg-[#1d1d60] text-white font-medium gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Resolve</span>
                        </Button>
                        <EscalationRowActions ticket={t} onChanged={onChanged} />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <HoldRequestModal
        isOpen={Boolean(holdTarget)}
        ticket={holdTarget}
        onClose={() => setHoldTarget(null)}
        onSubmitted={async () => {
          const target = holdTarget;
          setHoldTarget(null);
          onNotice?.({
            tone: 'success',
            text: `On Hold request sent for ${target?.id}. Customer Service will review it.`,
          });
          await onChanged?.();
        }}
      />

      <ConfirmationModal
        isOpen={Boolean(resumeTarget)}
        onClose={() => !resuming && setResumeTarget(null)}
        onConfirm={handleResume}
        title="Resume this ticket?"
        description={resumeTarget ? `${resumeTarget.id} returns to In Progress and its SLA clock resumes.` : ''}
        confirmLabel="Resume Ticket"
        variant="primary"
        loading={resuming}
      />
    </div>
  );
}
