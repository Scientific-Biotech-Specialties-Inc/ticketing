import React from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import SlaStatusBadge from '@/components/sla/SlaStatusBadge';
import { holdRequestDisplayStatus } from '@/utils/holdRequestStatus';
import EscalationRowActions from '@/components/manager/EscalationRowActions';

/**
 * Tickets the manager accepted and works themself. Each row offers Update (the full update view)
 * and Escalate; the row's ticket modal offers Resolve, On Hold, and Resume under More actions. CS evaluates
 * proof before the ticket closes.
 */
export default function ManagerMyTicketsPanel({
  tickets,
  loading,
  managerBase = '/service-manager',
  onOpen,
  onChanged,
}) {
  const inRouter = useInRouterContext();
  const navigate = inRouter ? useNavigate() : null;

  const openUpdate = (t) => {
    if (navigate) {
      navigate(`${managerBase}/ticket-update`, {
        state: { ticketId: t.ticket_ID, ticket: t, returnTo: `${managerBase}/tickets` },
      });
    } else {
      onOpen?.(t);
    }
  };

  return (
    <div className="space-y-3" data-testid="manager-my-tickets">
      {/* The tab already names the view, so only the helper line sits above the table (as on CS Incoming). */}
      <p className="text-sm text-muted-foreground">
        Tickets you accepted. Open a ticket to request On Hold or submit proof to resolve. Customer Service evaluates the proof before the ticket closes.
      </p>
      <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
      <div className="overflow-x-auto">
        <Table className="min-w-[960px] w-full">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[140px]">Ticket ID</TableHead>
              <TableHead className="min-w-[200px]">Subject</TableHead>
              <TableHead className="w-[100px]">Priority</TableHead>
              <TableHead className="w-[140px]">Status</TableHead>
              <TableHead className="w-[160px]">SLA Compliance</TableHead>
              <TableHead className="w-[200px] text-right">Action</TableHead>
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
                const badgeLabel = holdRequestDisplayStatus(t, t.custom_status?.name || t.status);

                return (
                  <TableRow
                    key={t.ticket_ID}
                    data-testid={`manager-my-ticket-${t.ticket_ID}`}
                    onClick={() => onOpen(t)}
                    className="cursor-pointer hover:bg-muted/50 transition-colors duration-150"
                  >
                    <TableCell className="font-semibold text-primary whitespace-nowrap">{t.id}</TableCell>
                    <TableCell>
                      {/* Title only; the description shows in the ticket modal. */}
                      <p className="font-medium text-foreground truncate max-w-[18rem]" title={t.title}>{t.title}</p>
                    </TableCell>
                    <TableCell>
                      <PriorityBadge priority={t.priority} color={t.priority_color} />
                    </TableCell>
                    <TableCell>
                      <Badge variant={getStatusBadgeVariant(holdRequestDisplayStatus(t))}>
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
                        <EscalationRowActions ticket={t} onChanged={onChanged} escalateOnly />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        </div>
      </div>
    </div>
  );
}
