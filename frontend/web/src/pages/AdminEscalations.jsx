import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  CornerDownLeft,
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
import { AssignModal, ResolveRemarksDialog } from '@/components/CSModals';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import ReturnEscalationDialog from '@/components/admin/ReturnEscalationDialog';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  ADMIN_ESCALATIONS_CHANGED,
  assignTicketToEmployees,
  closeTicket,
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
    <p className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground" data-testid="escalation-trail">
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
        <Badge variant="medium-muted" className="text-[10px]">Returned to {to}</Badge>
        {ticket.returned.note && (
          <p className="text-[11px] text-muted-foreground line-clamp-2" title={ticket.returned.note}>{ticket.returned.note}</p>
        )}
      </div>
    );
  }
  return (
    <Badge variant={getStatusBadgeVariant(ticket.status)} className="text-[10px]">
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
  const [returnTicket, setReturnTicket] = useState(null);
  const [resolveTicket, setResolveTicket] = useState(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState('');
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
    setReturnTicket(null);
    toast.success(
      `${ticketLabel(t)} was sent back to ${target === 'team_lead' ? 'the team lead' : 'Customer Service'}.`,
      'Sent Back'
    );
    await afterAction();
  };

  const handleResolve = async (remarks) => {
    setResolving(true);
    setResolveError('');
    try {
      await closeTicket(resolveTicket.ticket_ID, remarks);
      toast.success(`${ticketLabel(resolveTicket)} was resolved.`, 'Resolved');
      setResolveTicket(null);
      await afterAction();
    } catch (err) {
      setResolveError(err?.response?.data?.message || 'Failed to resolve the ticket.');
    } finally {
      setResolving(false);
    }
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

      <div role="tablist" aria-label="Escalation views" className="flex gap-4 border-b border-border">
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
                'text-xs font-bold pb-2 px-1 border-b-2 transition-all flex items-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                isActive ? 'border-primary text-primary' : 'border-transparent text-slate-muted hover:text-slate-dark'
              )}
            >
              {t.label}
              {t.key === 'open' && openCount > 0 && (
                <span className="rounded-full bg-[#2E85D8] px-2 text-[10px] leading-4 text-white">{openCount}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="bg-card rounded-xl border border-border p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-4">
          <div className="relative flex-1 min-w-[240px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              aria-label="Search escalations"
              placeholder="Search by ticket ID, subject, customer, reason..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-4 py-2 text-xs rounded-lg border border-border bg-page text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground font-medium">
            Priority:
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="h-9 rounded-lg border border-border bg-page px-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer"
            >
              <option value="All">All Priorities</option>
              {['Critical', 'High', 'Medium', 'Low'].map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground font-medium">
            Department:
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="h-9 rounded-lg border border-border bg-page px-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer"
            >
              <option value="All">All Departments</option>
              {departmentOptions.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          {hasActiveFilters && (
            <Button variant="outline" size="sm" onClick={resetFilters} className="h-9 text-xs gap-2 cursor-pointer">
              <RotateCcw className="w-4 h-4" />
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

      <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden min-h-[480px] flex flex-col justify-between">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50 border-b border-border">
                <TableHead className="w-28 font-semibold text-xs">Ticket ID</TableHead>
                <TableHead className="min-w-[240px] font-semibold text-xs">Subject &amp; Customer</TableHead>
                <TableHead className="w-24 font-semibold text-xs">Priority</TableHead>
                <TableHead className="min-w-[260px] font-semibold text-xs">Escalation</TableHead>
                <TableHead className="min-w-[160px] font-semibold text-xs">Assigned</TableHead>
                <TableHead className="w-32 font-semibold text-xs">{isOpenTab ? 'SLA' : 'Outcome'}</TableHead>
                <TableHead className="w-56 text-right font-semibold text-xs">{isOpenTab ? 'Action' : ''}</TableHead>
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
                      'cursor-pointer hover:bg-slate-50/80 transition-colors duration-150',
                      isOpenTab && t.is_breached && 'bg-rose-50/20 hover:bg-rose-50/40'
                    )}
                  >
                    <TableCell className="font-mono text-xs font-bold text-primary">{ticketLabel(t)}</TableCell>

                    <TableCell>
                      <div className="space-y-1">
                        <p className="text-xs font-bold text-foreground line-clamp-1" title={t.title}>{t.title}</p>
                        <p className="text-[11px] text-muted-foreground line-clamp-1">{t.customer}</p>
                      </div>
                    </TableCell>

                    <TableCell>
                      <PriorityBadge priority={t.priority} color={t.priority_color} className="text-[10px]" />
                    </TableCell>

                    <TableCell>
                      <div className="space-y-1">
                        <p className="text-xs font-semibold text-foreground">
                          {t.escalated_automatically ? 'Moved up automatically' : `By ${t.escalated_by}`}
                          {t.escalated_at && (
                            <span className="font-normal text-muted-foreground"> · {formatDateTime(t.escalated_at)}</span>
                          )}
                        </p>
                        {t.escalation_reason && (
                          <p className="text-[11px] text-muted-foreground line-clamp-2" title={t.escalation_reason}>
                            {t.escalation_reason}
                          </p>
                        )}
                        <EscalationTrail ticket={t} />
                      </div>
                    </TableCell>

                    <TableCell>
                      {(t.assignees || []).length === 0 ? (
                        <span className="inline-flex items-center px-2 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                          Unassigned
                        </span>
                      ) : (
                        <div className="space-y-1">
                          <p className="text-xs font-semibold text-foreground line-clamp-1">
                            {t.assignees.map((a) => a.name).join(', ')}
                          </p>
                          <p className="text-[11px] text-muted-foreground">{(t.departments || []).join(', ')}</p>
                        </div>
                      )}
                    </TableCell>

                    <TableCell>
                      {isOpenTab ? <SlaStatusBadge ticket={t} /> : <Outcome ticket={t} />}
                    </TableCell>

                    <TableCell className="text-right">
                      {isOpenTab && t.can_act && (
                        <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                          <Button
                            size="sm"
                            onClick={() => openAssign(t)}
                            className="text-xs h-7 px-2 bg-[#252578] hover:bg-[#1d1d60] text-white font-medium gap-1 cursor-pointer"
                          >
                            <UserCheck className="w-3 h-3" />
                            <span>Reassign</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setReturnTicket(t)}
                            className="text-xs h-7 px-2 font-medium gap-1 cursor-pointer"
                          >
                            <CornerDownLeft className="w-3 h-3" />
                            <span>Send Back</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => { setResolveError(''); setResolveTicket(t); }}
                            className="text-xs h-7 px-2 font-medium gap-1 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Resolve</span>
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
          <div className="px-4 py-2 border-t border-border bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Showing {(page - 1) * ITEMS_PER_PAGE + 1} to {Math.min(page * ITEMS_PER_PAGE, filteredTickets.length)} of{' '}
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

      {returnTicket && (
        <ReturnEscalationDialog
          ticket={returnTicket}
          onClose={() => setReturnTicket(null)}
          onReturned={handleReturned}
        />
      )}

      {resolveTicket && (
        <ResolveRemarksDialog
          isSaving={resolving}
          error={resolveError}
          onCancel={() => { setResolveTicket(null); setResolveError(''); }}
          onConfirm={handleResolve}
        />
      )}

      {detailTicket && (
        <CustomerTicketDetailModal
          ticket={detailTicket}
          isOpen={Boolean(detailTicket)}
          showMessagesTab={true}
          onClose={() => setDetailTicket(null)}
        />
      )}
    </div>
  );
}
