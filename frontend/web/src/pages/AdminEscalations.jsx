import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  RefreshCw,
  RotateCcw,
  Search,
  UserCheck,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import Pagination from '@/components/Pagination';
import SlaStatusBadge from '@/components/sla/SlaStatusBadge';
import { AssignModal } from '@/components/CSModals';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import AdminEscalationActions from '@/components/admin/AdminEscalationActions';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  ADMIN_ESCALATIONS_CHANGED,
  assignTicketToEmployees,
  getAdminEscalations,
  getAssignableEmployees,
} from '@/services/ticketService';
import { cn } from '@/lib/utils';

const ITEMS_PER_PAGE = 10;
const PRIORITY_IDS = { Low: 1, Medium: 2, High: 3, Critical: 4 };
const TABS = [
  { key: 'open', label: 'Open' },
  { key: 'handled', label: 'Handled' },
];

const ticketLabel = (t) => t?.id || `Ticket #${t?.ticket_ID}`;

function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

/** CS -> team lead -> branch admin, as far as this ticket went. */
function EscalationTrail({ ticket }) {
  const steps = [];
  if (ticket.escalated_by_cs) steps.push(`CS: ${ticket.escalated_by_cs.name}`);
  if ((ticket.team_leads || []).length > 0) steps.push(`Team Lead: ${ticket.team_leads.map((p) => p.name).join(', ')}`);
  steps.push('Branch Admin');

  return (
    <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground" data-testid="escalation-trail">
      {steps.map((s, i) => (
        <React.Fragment key={s}>
          {i > 0 && <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />}
          <span>{s}</span>
        </React.Fragment>
      ))}
    </p>
  );
}

/** What happened to an escalation the branch admin no longer holds. */
function Outcome({ ticket }) {
  if (ticket.returned) {
    const to = ticket.returned.target === 'team_lead' ? 'Team Lead' : 'Customer Service';
    return (
      <div className="space-y-1">
        <Badge variant="medium-muted">Returned to {to}</Badge>
        {ticket.returned.note && (
          <p className="text-xs text-muted-foreground line-clamp-2" title={ticket.returned.note}>{ticket.returned.note}</p>
        )}
      </div>
    );
  }
  return (
    <Badge variant={getStatusBadgeVariant(ticket.status)}>
      {ticket.status}
    </Badge>
  );
}

/**
 * The branch admin's escalations, the last level of the chain. Open lists the escalations they hold
 * now: they reassign (any department in the branch), send it back to the team lead or CS, or
 * resolve it. Handled lists what already moved on.
 */
export default function AdminEscalations() {
  const { user } = useAuth();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [tab, setTab] = useState('open');
  const [tickets, setTickets] = useState([]);
  const [openCount, setOpenCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('All');
  const [departmentFilter, setDepartmentFilter] = useState('All');
  const [page, setPage] = useState(1);

  const [assignEmployees, setAssignEmployees] = useState([]);
  const [assignTicket, setAssignTicket] = useState(null);
  const [detailTicket, setDetailTicket] = useState(null);

  const loadTickets = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setRefreshing(true);
    setLoadError('');
    try {
      const data = await getAdminEscalations(tab);
      setTickets(Array.isArray(data?.tickets) ? data.tickets : []);
      setOpenCount(Number(data?.open_count) || 0);
    } catch (err) {
      setTickets([]);
      setLoadError(err?.response?.data?.message || 'Failed to load escalations. Please refresh.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tab]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  // A notification link (?ticket=<id>) opens that ticket once the list is in.
  const focusId = Number(searchParams.get('ticket')) || null;
  useEffect(() => {
    if (!focusId || loading) return;
    const match = tickets.find((t) => Number(t.ticket_ID) === focusId);
    if (match) {
      setDetailTicket(match);
    } else if (tab === 'open') {
      // Not held any more: look for it under Handled.
      setTab('handled');
      return;
    }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('ticket');
      return next;
    }, { replace: true });
  }, [focusId, loading, tickets, tab, setSearchParams]);

  // Staff directory for the assign modal; it checks eligibility itself and the server keeps it to this branch.
  useEffect(() => {
    getAssignableEmployees({ forceRefresh: false })
      .catch(() => [])
      .then((emps) => {
        setAssignEmployees(
          (emps || []).map((e) => ({
            id: Number(e.id ?? e.emp_id),
            name: e.name || `${e.first_name || ''} ${e.last_name || ''}`.trim() || e.email,
            email: e.email,
            role: e.role,
            department: e.department || 'Service',
          }))
        );
      });
  }, []);

  const afterAction = async () => {
    window.dispatchEvent(new Event(ADMIN_ESCALATIONS_CHANGED));
    await loadTickets({ silent: true });
  };

  const departmentOptions = useMemo(
    () => Array.from(new Set(tickets.flatMap((t) => t.departments || []))).sort(),
    [tickets]
  );

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((t) => {
      if (priorityFilter !== 'All' && t.priority !== priorityFilter) return false;
      if (departmentFilter !== 'All' && !(t.departments || []).includes(departmentFilter)) return false;
      if (!q) return true;
      return [t.id, t.title, t.customer, t.escalation_reason, t.escalated_by, ...(t.assignees || []).map((a) => a.name)]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [tickets, search, priorityFilter, departmentFilter]);

  useEffect(() => setPage(1), [search, priorityFilter, departmentFilter, tab]);

  const paginatedTickets = filteredTickets.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE);
  const hasActiveFilters = search !== '' || priorityFilter !== 'All' || departmentFilter !== 'All';
  const isOpenTab = tab === 'open';

  const resetFilters = () => {
    setSearch('');
    setPriorityFilter('All');
    setDepartmentFilter('All');
  };

  const openAssign = (t) => {
    setAssignTicket({
      ...t,
      // AssignModal pre-selects these employee ids and starts on the first working department.
      assigned: (t.assignees || []).map((a) => a.id),
      department: (t.departments || [])[0] || '',
    });
  };

  // AssignModal calls onSave(updatedTicket) and closes itself when this resolves truthy.
  const handleAssignSave = async (updated) => {
    const ticketId = Number(updated?.ticket_ID || String(updated?.id || '').replace(/\D/g, ''));
    const employeeIds = (updated?.assigned || []).map(Number).filter(Boolean);
    if (!ticketId || employeeIds.length === 0) return false;
    // Errors propagate: AssignModal shows the server message (an ineligible or out of branch employee).
    await assignTicketToEmployees({
      ticketId,
      employeeIds,
      assignedByEmail: user?.email,
      priorityId: PRIORITY_IDS[updated?.priority] ?? undefined,
    });
    toast.success(`${ticketLabel(updated)} was reassigned.`, 'Reassigned');
    await afterAction();
    return true;
  };

  const handleRouted = async () => {
    setAssignTicket(null);
    toast.success('The ticket was routed to the department.', 'Routed');
    await afterAction();
  };

  const handleReturned = async (t, target) => {
    toast.success(
      `${ticketLabel(t)} was sent back to ${target === 'team_lead' ? 'the team lead' : 'Customer Service'}.`,
      'Sent Back'
    );
    await afterAction();
  };

  const columns = 7;

  return (
    <div className="w-full max-w-full space-y-6">
      <PageHeader
        pattern="B"
        title="Escalations"
        subtitle="Tickets your team leads escalated to you. Reassign them, send them back, or resolve them."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => loadTickets({ silent: false })}
            disabled={refreshing}
            className="text-xs gap-2 cursor-pointer"
          >
            <RefreshCw className={cn('w-4 h-4', refreshing && 'animate-spin')} />
            <span>Refresh</span>
          </Button>
        }
      />

      {/* Same tab strip as the CS Incoming page: text tabs with a count pill. */}
      <div role="tablist" aria-label="Escalation views" className="flex border-b border-border gap-2 overflow-x-auto scrollbar-none">
        {TABS.map((t) => {
          const isActive = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setTab(t.key)}
              data-testid={`escalations-tab-${t.key}`}
              className={cn(
                'pb-3 px-4 text-sm font-semibold border-b-2 transition-all flex items-center gap-2 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                isActive ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
              )}
            >
              <span>{t.label}</span>
              {t.key === 'open' && (
                <span className={cn('px-2 py-0.5 rounded-full text-xs font-bold', isActive ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
                  {openCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Same filter toolbar as the CS Incoming page: a full-width search, then one row of filters. */}
      <div className="w-full space-y-3">
        <div className="relative w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            aria-label="Search escalations"
            placeholder="Search by ticket ID, subject, customer, reason..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-lg border border-border bg-card pl-9 pr-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2.5 w-full">
          <select
            aria-label="Priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="h-10 flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors cursor-pointer"
          >
            <option value="All">All Priorities</option>
            {['Critical', 'High', 'Medium', 'Low'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select
            aria-label="Department"
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="h-10 flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors cursor-pointer"
          >
            <option value="All">All Departments</option>
            {departmentOptions.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          {hasActiveFilters && (
            <Button variant="outline" size="sm" onClick={resetFilters} className="h-10 gap-1.5 text-xs text-muted-foreground hover:text-destructive shrink-0 cursor-pointer">
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </Button>
          )}
        </div>
      </div>

      {loadError && (
        <div role="alert" className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-2 text-xs font-semibold text-destructive">
          {loadError}
        </div>
      )}

      <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <Table className="min-w-[960px] w-full">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[140px]">Ticket ID</TableHead>
                <TableHead className="min-w-[200px]">Subject &amp; Customer</TableHead>
                <TableHead className="w-[100px]">Priority</TableHead>
                <TableHead className="min-w-[240px]">Escalation</TableHead>
                <TableHead className="min-w-[160px]">Assigned</TableHead>
                <TableHead className="w-[160px]">{isOpenTab ? 'SLA Compliance' : 'Outcome'}</TableHead>
                <TableHead className="w-[140px] text-right">{isOpenTab ? 'Action' : ''}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <DataTableSkeleton columns={columns} rows={6} />
              ) : filteredTickets.length === 0 ? (
                <DataTableEmptyState
                  colSpan={columns}
                  title={isOpenTab ? 'No open escalations' : 'No handled escalations'}
                  description={
                    hasActiveFilters
                      ? 'Try adjusting your search or filters.'
                      : isOpenTab
                        ? 'Nothing is waiting on you right now.'
                        : 'Escalations you return, reassign or resolve show up here.'
                  }
                />
              ) : (
                paginatedTickets.map((t) => (
                  <TableRow
                    key={t.ticket_ID}
                    onClick={() => setDetailTicket(t)}
                    className={cn(
                      'cursor-pointer hover:bg-muted/50 transition-colors duration-150',
                      isOpenTab && t.is_breached && 'bg-rose-50/20 hover:bg-rose-50/40'
                    )}
                  >
                    <TableCell className="font-semibold text-primary whitespace-nowrap">{ticketLabel(t)}</TableCell>

                    <TableCell>
                      <div className="space-y-1">
                        <p className="font-medium text-foreground truncate max-w-[18rem]" title={t.title}>{t.title}</p>
                        <p className="text-xs text-muted-foreground line-clamp-1">{t.customer}</p>
                      </div>
                    </TableCell>

                    <TableCell>
                      <PriorityBadge priority={t.priority} color={t.priority_color} />
                    </TableCell>

                    <TableCell>
                      <div className="space-y-1">
                        <p className="text-foreground">
                          {t.escalated_automatically ? 'Moved up automatically' : `By ${t.escalated_by}`}
                          {t.escalated_at && (
                            <span className="text-xs text-muted-foreground"> · {formatDateTime(t.escalated_at)}</span>
                          )}
                        </p>
                        {t.escalation_reason && (
                          <p className="text-xs text-muted-foreground line-clamp-2" title={t.escalation_reason}>
                            {t.escalation_reason}
                          </p>
                        )}
                        <EscalationTrail ticket={t} />
                      </div>
                    </TableCell>

                    <TableCell>
                      {(t.assignees || []).length === 0 ? (
                        <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
                          Unassigned
                        </Badge>
                      ) : (
                        <div className="space-y-1">
                          <p className="text-foreground line-clamp-1">
                            {t.assignees.map((a) => a.name).join(', ')}
                          </p>
                          <p className="text-xs text-muted-foreground">{(t.departments || []).join(', ')}</p>
                        </div>
                      )}
                    </TableCell>

                    <TableCell>
                      {isOpenTab ? <SlaStatusBadge ticket={t} /> : <Outcome ticket={t} />}
                    </TableCell>

                    <TableCell className="text-right">
                      {isOpenTab && t.can_act && (
                        // Every action (reassign, send back, resolve) is in the ticket modal.
                        <div className="flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
                          <Button
                            size="sm"
                            onClick={() => setDetailTicket(t)}
                            className="text-xs h-8 px-3 bg-[#252578] hover:bg-[#1d1d60] text-white font-medium gap-1 cursor-pointer"
                            data-testid="admin-escalation-manage"
                          >
                            <UserCheck className="w-3 h-3" />
                            <span>Manage</span>
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {!loading && filteredTickets.length > 0 && (
          <div className="px-4 py-3 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              Showing {(page - 1) * ITEMS_PER_PAGE + 1} - {Math.min(page * ITEMS_PER_PAGE, filteredTickets.length)} of{' '}
              {filteredTickets.length} escalations
            </span>
            <Pagination
              totalItems={filteredTickets.length}
              itemsPerPage={ITEMS_PER_PAGE}
              currentPage={page}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>

      {assignTicket && (
        <AssignModal
          ticket={assignTicket}
          employees={assignEmployees}
          departments={['IT', 'Customer Service', 'Service']}
          priorityOptions={['Low', 'Medium', 'High', 'Critical']}
          onClose={() => setAssignTicket(null)}
          onSave={handleAssignSave}
          onRouted={handleRouted}
        />
      )}

      {detailTicket && (
        // One modal for the whole escalation, like the team lead's: Reassign is the primary button
        // and Send back / Resolve sit under "More actions". Finished escalations open read only.
        <CustomerTicketDetailModal
          ticket={detailTicket}
          isOpen={Boolean(detailTicket)}
          showMessagesTab={true}
          onClose={() => setDetailTicket(null)}
          {...(isOpenTab && detailTicket.can_act ? {
            assignLabel: 'Reassign',
            onAssign: () => {
              const t = detailTicket;
              setDetailTicket(null);
              openAssign(t);
            },
            extraActions: (
              <AdminEscalationActions
                ticket={detailTicket}
                onReturned={async (t, target) => {
                  setDetailTicket(null);
                  await handleReturned(t, target);
                }}
                onResolved={async (t) => {
                  setDetailTicket(null);
                  toast.success(`${ticketLabel(t)} was resolved.`, 'Resolved');
                  await afterAction();
                }}
              />
            ),
          } : {})}
        />
      )}
    </div>
  );
}
