import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Search,
  UserCheck,
  UserPlus,
  ArrowLeft,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  ClipboardList,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import Pagination from '@/components/Pagination';
import { useAuth } from '@/context/AuthContext';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import SlaStatusBadge, { getTicketSlaDueDate } from '@/components/sla/SlaStatusBadge';
import { AssignModal } from '@/components/CSModals';
import { DepartmentQueueSwitch } from '@/components/DepartmentQueueTab';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import EscalationRowActions from '@/components/manager/EscalationRowActions';
import ManagerTicketActions from '@/components/manager/ManagerTicketActions';
import { EscalationCountdownBadge } from '@/components/escalation/EscalationCountdown';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import ProofCompletionModal from '@/components/employee/ProofCompletionModal';
import MyTicketsPanel, { ManagerMyTicketWorkActions } from '@/components/manager/ManagerMyTicketsPanel';
import ManagerReassignmentDecision from '@/components/manager/ManagerReassignmentDecision';
import {
  getManagerTickets,
  getAssignableEmployees,
  assignTicketToEmployees,
  acceptTicket,
  claimDepartmentTicket,
  departmentRoutingErrorMessage,
} from '@/services/ticketService';
import { cn } from '@/lib/utils';
import { holdRequestDisplayStatus } from '@/utils/holdRequestStatus';

const PRIORITY_IDS = { Low: 1, Medium: 2, High: 3, Critical: 4 };

/**
 * Shared live ticket queue for department managers (Service & IT): All Tickets, My Tickets,
 * and Department Queue, scoped by GET /manager/tickets.
 */
export default function DepartmentManagerTickets({
  defaultDepartment,
  routeBase,
  title,
  subtitle,
  searchPlaceholder,
  subjectColumnLabel = 'Subject & Equipment',
  emptyTitle,
  emptyDescription,
  // Hide the row's Escalate button (rows keep Assign/Reassign and Acknowledge; the ticket modal
  // still offers escalation).
  hideRowEscalate = false,
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [tickets, setTickets] = useState([]);
  const [serverTime, setServerTime] = useState(null);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [priorityFilter, setPriorityFilter] = useState('All');
  const [assigneeFilter, setAssigneeFilter] = useState('All');
  const [page, setPage] = useState(1);
  const itemsPerPage = 10;

  const [assignModalTicket, setAssignModalTicket] = useState(null);
  const [assignEmployees, setAssignEmployees] = useState([]);
  const [assignDepartments, setAssignDepartments] = useState([]);
  const [detailModalTicket, setDetailModalTicket] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [managerId, setManagerId] = useState(() => Number(user?.emp_id ?? 0) || null);
  const [managerDepartment, setManagerDepartment] = useState(defaultDepartment);

  const [view, setView] = useState(() => location.state?.view || 'department');
  const [acceptTarget, setAcceptTarget] = useState(null);
  const [accepting, setAccepting] = useState(false);
  const [resolveTarget, setResolveTarget] = useState(null);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (location.state?.view) {
      setView(location.state.view);
    }
  }, [location.state?.view]);

  const loadTickets = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const data = await getManagerTickets();
      setTickets(Array.isArray(data?.tickets) ? data.tickets : []);
      setServerTime(data?.server_time || null);
      if (data?.manager_id) setManagerId(Number(data.manager_id));
      if (data?.scope?.department) setManagerDepartment(data.scope.department);
    } catch (err) {
      console.error('Failed to load manager tickets:', err);
      setTickets([]);
      setLoadError(err?.response?.data?.message || 'Failed to load your department tickets. Please refresh.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  useRealtimeRefresh({
    refresh: () => loadTickets({ silent: true }),
    channels: [
      { name: 'ticket-updates', event: 'ticket.changed' },
      { name: 'employee-status', event: 'employee.status.changed' },
    ],
    intervalMs: 30000,
  });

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
            department: e.department || defaultDepartment,
          }))
        );
        setAssignDepartments(['IT', 'Customer Service', 'Service']);
      });
  }, [defaultDepartment]);

  const assignableStaff = useMemo(
    () => assignEmployees.filter((e) => !managerId || Number(e.id) !== Number(managerId)),
    [assignEmployees, managerId]
  );

  const evaluatedTickets = useMemo(() => {
    return tickets.map((t) => {
      const assignees = Array.isArray(t.assignees) ? t.assignees : [];
      const isUnassigned = assignees.length === 0;
      const assigneeName = isUnassigned ? 'Unassigned' : assignees.map((a) => a.name).join(', ');
      const dueDate = getTicketSlaDueDate(t);

      return {
        ...t,
        assigned: assignees.map((a) => a.id),
        isUnassigned,
        assigneeName,
        dueDate,
        isBreached: Boolean(t.is_breached),
        isEscalated: Boolean(t.is_escalated),
        canReassign: Boolean(t.can_reassign),
        canAccept: Boolean(t.can_accept),
        assignedToMe: Boolean(t.assigned_to_me),
      };
    });
  }, [tickets]);

  const filteredTickets = useMemo(() => {
    return evaluatedTickets.filter((t) => {
      if (search) {
        const q = search.toLowerCase();
        const matchesId = String(t.id || t.ticket_ID || '').toLowerCase().includes(q);
        const matchesTitle = (t.title || '').toLowerCase().includes(q);
        const matchesDesc = (t.description || '').toLowerCase().includes(q);
        const matchesAssignee = (t.assigneeName || '').toLowerCase().includes(q);
        const matchesCategory = (t.category || '').toLowerCase().includes(q);
        if (!matchesId && !matchesTitle && !matchesDesc && !matchesAssignee && !matchesCategory) {
          return false;
        }
      }

      if (statusFilter !== 'All') {
        const status = (t.status || '').toLowerCase();
        if (statusFilter === 'Pending Assignment' && !t.isUnassigned && !status.includes('pending assignment')) {
          return false;
        }
        if (statusFilter !== 'Pending Assignment' && !status.includes(statusFilter.toLowerCase())) {
          return false;
        }
      }

      if (priorityFilter !== 'All' && (t.priority || '').toLowerCase() !== priorityFilter.toLowerCase()) {
        return false;
      }

      if (assigneeFilter !== 'All') {
        if (assigneeFilter === 'Unassigned') {
          if (!t.isUnassigned) return false;
        } else if (!t.assigneeName.toLowerCase().includes(assigneeFilter.toLowerCase())) {
          return false;
        }
      }

      return true;
    });
  }, [evaluatedTickets, search, statusFilter, priorityFilter, assigneeFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, priorityFilter, assigneeFilter]);

  const paginatedTickets = useMemo(() => {
    const start = (page - 1) * itemsPerPage;
    return filteredTickets.slice(start, start + itemsPerPage);
  }, [filteredTickets, page, itemsPerPage]);

  const assigneeOptions = useMemo(() => {
    const names = new Set();
    evaluatedTickets.forEach((t) => {
      if (!t.isUnassigned && t.assigneeName && t.assigneeName !== 'Unassigned') {
        names.add(t.assigneeName);
      }
    });
    return Array.from(names);
  }, [evaluatedTickets]);

  const hasActiveFilters = search || statusFilter !== 'All' || priorityFilter !== 'All' || assigneeFilter !== 'All';

  const handleResetFilters = () => {
    setSearch('');
    setStatusFilter('All');
    setPriorityFilter('All');
    setAssigneeFilter('All');
  };

  const myTickets = useMemo(
    () => evaluatedTickets.filter((t) => t.assignedToMe && !t.canAccept),
    [evaluatedTickets]
  );

  const handleAccept = async () => {
    if (!acceptTarget) return;
    const ticketId = Number(acceptTarget.ticket_ID);
    setAccepting(true);
    try {
      if (acceptTarget.routed_to_department) {
        await claimDepartmentTicket(ticketId);
      } else {
        await acceptTicket({ ticketId });
      }
      setNotice({ tone: 'success', text: `You accepted ${acceptTarget.id}. It is now In Progress under My Tickets.` });
      setView('mine');
      window.dispatchEvent(new Event('notifications:updated'));
    } catch (err) {
      setNotice({ tone: 'error', text: departmentRoutingErrorMessage(err, 'Failed to accept the ticket.') });
    } finally {
      setAcceptTarget(null);
      setAccepting(false);
      await loadTickets({ silent: true });
    }
  };

  const inManagerDept = (a) =>
    String(a?.department || '').trim().toLowerCase() === String(managerDepartment).trim().toLowerCase();

  const otherDeptAssigneeIds = (t) =>
    (Array.isArray(t?.assignees) ? t.assignees : []).filter((a) => !inManagerDept(a)).map((a) => Number(a.id));

  const openAssignModal = (t) => {
    const ownIds = (Array.isArray(t.assignees) ? t.assignees : []).filter(inManagerDept).map((a) => Number(a.id));
    setAssignModalTicket({ ...t, department: managerDepartment, assigned: ownIds });
  };

  const handleAssignSave = async (updated) => {
    const ticketId = Number(updated?.ticket_ID || String(updated?.id || '').replace(/\D/g, ''));
    const selectedIds = (updated?.assigned || []).map(Number).filter(Boolean);
    if (!ticketId || selectedIds.length === 0) return false;
    const employeeIds = Array.from(new Set([...selectedIds, ...otherDeptAssigneeIds(assignModalTicket)]));

    await assignTicketToEmployees({
      ticketId,
      employeeIds,
      assignedByEmail: user?.email,
      priorityId: PRIORITY_IDS[updated?.priority] ?? undefined,
    });
    await loadTickets({ silent: true });
    return true;
  };

  return (
    <div className="w-full max-w-full space-y-6">
      <PageHeader
        pattern="B"
        title={title}
        subtitle={subtitle}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`${routeBase}/dashboard`)}
            className="text-xs gap-1.5 cursor-pointer text-[#252578] border-[#252578]/30 hover:bg-[#252578]/5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>SLA Dashboard</span>
          </Button>
        }
      />

      {notice && (
        <div
          role="status"
          className={cn(
            'p-4 rounded-xl border text-xs flex items-start gap-2',
            notice.tone === 'error' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          )}
        >
          {notice.tone === 'error' ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-semibold underline cursor-pointer">Dismiss</button>
        </div>
      )}

      <DepartmentQueueSwitch
        allLabel="All Tickets"
        view={view}
        onViewChange={setView}
        onClaimed={(_ticket, text) => {
          setNotice({ tone: 'success', text: `${text} Find it under My Tickets.` });
          setView('mine');
          window.dispatchEvent(new Event('notifications:updated'));
          loadTickets({ silent: true });
        }}
        extraTabs={[
          {
            key: 'mine',
            label: `My Tickets (${myTickets.length})`,
            icon: <ClipboardList className="w-4 h-4" />,
            content: (
              <MyTicketsPanel
                tickets={myTickets}
                loading={loading}
                managerBase={routeBase}
                onOpen={setDetailModalTicket}
                onChanged={() => loadTickets({ silent: true })}
              />
            ),
          },
        ]}
      >
        <>
          <div className="bg-card rounded-xl border border-border p-4 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[240px]">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  placeholder={searchPlaceholder}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-border bg-page text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground font-medium whitespace-nowrap">Status:</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="h-9 rounded-lg border border-border bg-page px-3 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                >
                  <option value="All">All Statuses</option>
                  <option value="Pending Assignment">Pending Assignment</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Escalated">Escalated</option>
                  <option value="On Hold">On Hold</option>
                  <option value="Pending Evaluation">Pending Evaluation</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground font-medium whitespace-nowrap">Priority:</span>
                <select
                  value={priorityFilter}
                  onChange={(e) => setPriorityFilter(e.target.value)}
                  className="h-9 rounded-lg border border-border bg-page px-3 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                >
                  <option value="All">All Priorities</option>
                  <option value="Critical">Critical</option>
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground font-medium whitespace-nowrap">Assignee:</span>
                <select
                  value={assigneeFilter}
                  onChange={(e) => setAssigneeFilter(e.target.value)}
                  className="h-9 rounded-lg border border-border bg-page px-3 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                >
                  <option value="All">All Assignees</option>
                  <option value="Unassigned">Unassigned Only</option>
                  {assigneeOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>

              {hasActiveFilters && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleResetFilters}
                  className="h-9 text-xs gap-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
                >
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

          <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden min-h-[500px] flex flex-col justify-between">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/50 border-b border-border">
                    <TableHead className="w-28 font-semibold text-xs">Ticket ID</TableHead>
                    <TableHead className="min-w-[260px] font-semibold text-xs">{subjectColumnLabel}</TableHead>
                    <TableHead className="w-28 font-semibold text-xs">Priority</TableHead>
                    <TableHead className="w-32 font-semibold text-xs">Status</TableHead>
                    <TableHead className="min-w-[180px] font-semibold text-xs">Assigned Engineer</TableHead>
                    <TableHead className="w-36 font-semibold text-xs">SLA Due Date</TableHead>
                    <TableHead className="w-36 text-right font-semibold text-xs">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <DataTableSkeleton columns={7} rows={6} />
                  ) : filteredTickets.length === 0 ? (
                    <DataTableEmptyState
                      colSpan={7}
                      title={emptyTitle}
                      description={hasActiveFilters ? 'Try adjusting your search query or status filter.' : emptyDescription}
                    />
                  ) : (
                    paginatedTickets.map((t) => (
                      <TableRow
                        key={t.id || t.ticket_ID}
                        onClick={() => setDetailModalTicket(t)}
                        className={cn(
                          'cursor-pointer hover:bg-slate-50/80 transition-colors duration-150',
                          t.isBreached && 'bg-rose-50/20 hover:bg-rose-50/40'
                        )}
                      >
                        <TableCell className="font-mono text-xs font-bold text-primary">
                          {t.id || `TKT-${String(t.ticket_ID).padStart(4, '0')}`}
                        </TableCell>

                        <TableCell>
                          <div className="space-y-0.5">
                            <p
                              onClick={() => setDetailModalTicket(t)}
                              className="text-xs font-bold text-foreground hover:text-accent cursor-pointer transition-colors line-clamp-1"
                              title={t.title}
                            >
                              {t.title}
                            </p>
                            <p className="text-[11px] text-muted-foreground line-clamp-1">
                              {t.description || 'No additional details.'}
                            </p>
                          </div>
                        </TableCell>

                        <TableCell>
                          <PriorityBadge priority={t.priority} color={t.priority_color} className="text-[10px]" />
                        </TableCell>

                        <TableCell>
                          <div className="flex flex-col items-start gap-1">
                            <Badge variant={getStatusBadgeVariant(holdRequestDisplayStatus(t))} className="text-[10px]">
                              {holdRequestDisplayStatus(t, t.custom_status?.name || t.status || 'Pending Assignment')}
                            </Badge>
                            {t.escalation_timer && (
                              <EscalationCountdownBadge timer={t.escalation_timer} serverTime={serverTime} className="text-[10px]" />
                            )}
                            {t.reassignmentRequested && (
                              <span
                                data-testid="pending-reassignment-badge"
                                className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-warning/15 text-warning w-fit"
                                title={[
                                  t.reassignmentRequestedBy ? `Requested by ${t.reassignmentRequestedBy}` : '',
                                  t.reassignmentReason ? `Reason: ${t.reassignmentReason}` : '',
                                ].filter(Boolean).join('. ')}
                              >
                                Pending Reassignment
                              </span>
                            )}
                          </div>
                        </TableCell>

                        <TableCell>
                          {t.isUnassigned ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                              Unassigned
                            </span>
                          ) : (
                            <div className="flex items-center gap-2">
                              <div className="w-5 h-5 rounded-full bg-[#252578]/10 text-[#252578] font-bold text-[10px] flex items-center justify-center shrink-0">
                                {t.assigneeName.charAt(0)}
                              </div>
                              <span className="text-xs font-semibold text-foreground truncate max-w-[140px]">
                                {t.assigneeName}
                              </span>
                            </div>
                          )}
                        </TableCell>

                        <TableCell>
                          <SlaStatusBadge ticket={t} dueDate={t.dueDate} />
                        </TableCell>

                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {t.canAccept && (
                              <Button
                                size="sm"
                                title="Take this ticket and work it yourself"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setNotice(null);
                                  setAcceptTarget(t);
                                }}
                                className="text-xs h-7 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-medium gap-1 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Accept</span>
                              </Button>
                            )}
                            <Button
                              size="sm"
                              disabled={!t.canReassign}
                              title={t.canReassign
                                ? (t.isEscalated ? 'Escalated: reassign this ticket' : 'SLA breached: reassign this ticket')
                                : 'Managers can reassign only escalated or SLA-breached tickets'}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!t.canReassign) return;
                                openAssignModal(t);
                              }}
                              className="text-xs h-7 px-2.5 bg-[#252578] hover:bg-[#1d1d60] text-white font-medium gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              {t.isUnassigned ? <UserPlus className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                              <span>{t.isUnassigned ? 'Assign' : 'Reassign'}</span>
                            </Button>
                            <EscalationRowActions
                              ticket={t}
                              onChanged={() => loadTickets({ silent: true })}
                              acknowledgeOnly={hideRowEscalate}
                            />
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>

            {!loading && filteredTickets.length > 0 && (
              <div className="px-4 py-3 border-t border-border bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>
                  Showing {(page - 1) * itemsPerPage + 1} to{' '}
                  {Math.min(page * itemsPerPage, filteredTickets.length)} of {filteredTickets.length} tickets
                </span>
                <Pagination
                  totalItems={filteredTickets.length}
                  itemsPerPage={itemsPerPage}
                  currentPage={page}
                  onPageChange={setPage}
                />
              </div>
            )}
          </div>
        </>
      </DepartmentQueueSwitch>

      {assignModalTicket && (
        <AssignModal
          ticket={assignModalTicket}
          employees={assignableStaff}
          departments={assignDepartments}
          priorityOptions={['Low', 'Medium', 'High', 'Critical']}
          onClose={() => setAssignModalTicket(null)}
          onSave={handleAssignSave}
          excludeEmployeeIds={managerId ? [managerId] : []}
          lockedDepartment={managerDepartment}
        />
      )}

      <ConfirmationModal
        isOpen={Boolean(acceptTarget)}
        onClose={() => !accepting && setAcceptTarget(null)}
        onConfirm={handleAccept}
        title="Accept this ticket?"
        description={acceptTarget ? `${acceptTarget.id} moves to In Progress under your name and shows in My Tickets.` : ''}
        confirmLabel="Accept Ticket"
        variant="primary"
        loading={accepting}
      />

      {resolveTarget && (
        <ProofCompletionModal
          ticket={resolveTarget}
          onClose={() => setResolveTarget(null)}
          onProofSubmitted={(_id, targetStatus) => {
            setNotice({
              tone: 'success',
              text: targetStatus === 'Resolved'
                ? `${resolveTarget.id} is now Resolved.`
                : `Proof sent for ${resolveTarget.id}. Customer Service will evaluate it and mark it Resolved.`,
            });
            loadTickets({ silent: true });
          }}
          onAfterSubmit={() => setView('mine')}
        />
      )}

      {detailModalTicket && (
        <CustomerTicketDetailModal
          ticket={detailModalTicket}
          isOpen={Boolean(detailModalTicket)}
          onClose={() => setDetailModalTicket(null)}
          hideMessageButton
          // Like the CS ticket modal: a pending reassignment request from the team lead's staff is
          // approved or rejected right here, at the top of the Details tab.
          decisionPanel={
            <ManagerReassignmentDecision
              ticket={detailModalTicket}
              staff={assignableStaff}
              department={managerDepartment}
              managerId={managerId}
              onDone={async (result) => {
                setDetailModalTicket(null);
                setNotice(result);
                window.dispatchEvent(new Event('notifications:updated'));
                await loadTickets({ silent: true });
              }}
            />
          }
          // While a reassignment request waits on the team lead, the only choices are in the decision
          // card (approve and reassign, reject, or take it myself): no other footer actions.
          extraActions={detailModalTicket.can_respond_reassignment ? null : (
            <>
              {detailModalTicket.assignedToMe && !detailModalTicket.canAccept && (
                <ManagerMyTicketWorkActions
                  ticket={detailModalTicket}
                  onResolve={(t) => {
                    setDetailModalTicket(null);
                    setNotice(null);
                    setResolveTarget(t);
                  }}
                  onNotice={(n) => {
                    setDetailModalTicket(null);
                    setNotice(n);
                  }}
                  onChanged={() => loadTickets({ silent: true })}
                />
              )}
              <ManagerTicketActions
                ticket={detailModalTicket}
                onDone={async (text) => {
                  setDetailModalTicket(null);
                  setNotice({ tone: 'success', text });
                  window.dispatchEvent(new Event('notifications:updated'));
                  await loadTickets({ silent: true });
                }}
                onError={async (text) => {
                  setDetailModalTicket(null);
                  setNotice({ tone: 'error', text });
                  await loadTickets({ silent: true });
                }}
              />
              {detailModalTicket.canAccept ? (
                <Button
                  type="button"
                  size="sm"
                  title="Accept the ticket assigned to you: stops the accept-by timer and moves it to My Tickets"
                  onClick={() => {
                    const t = detailModalTicket;
                    setDetailModalTicket(null);
                    setNotice(null);
                    setAcceptTarget(t);
                  }}
                  className="h-9 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold gap-1.5 cursor-pointer"
                  data-testid="detail-accept-ticket"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Accept</span>
                </Button>
              ) : null}
            </>
          )}
          assignLabel="Edit & reassign"
          onAssign={
            detailModalTicket.can_respond_reassignment
              || (detailModalTicket.assignedToMe && !detailModalTicket.canReassign && !detailModalTicket.canAccept)
              ? undefined
              : () => {
                  const t = detailModalTicket;
                  setDetailModalTicket(null);
                  openAssignModal(t);
                }
          }
        />
      )}
    </div>
  );
}
