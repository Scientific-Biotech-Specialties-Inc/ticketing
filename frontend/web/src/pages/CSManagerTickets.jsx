import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  RefreshCw,
  UserCheck,
  UserPlus,
  ArrowLeft,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { EscalationCountdownBadge } from '@/components/escalation/EscalationCountdown';
import EscalationRowActions from '@/components/manager/EscalationRowActions';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import Pagination from '@/components/Pagination';
import { useAuth } from '@/context/AuthContext';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import SlaStatusBadge, { getTicketSlaDueDate } from '@/components/sla/SlaStatusBadge';
import { AssignModal, TicketSummary } from '@/components/CSModals';
import {
  getManagerTickets,
  getTicketDetails,
  getAssignableEmployees,
  assignTicketToEmployees,
  getDepartments,
  updateTicket,
  closeTicket,
  cancelTicket,
  respondReassignment,
} from '@/services/ticketService';
import { cn } from '@/lib/utils';
import { holdRequestDisplayStatus } from '@/utils/holdRequestStatus';

const PRIORITY_IDS = { Low: 1, Medium: 2, High: 3, Critical: 4 };
const STATUS_IDS = {
  Open: 1,
  'In Progress': 2,
  Resolved: 3,
  Closed: 4,
  Escalated: 5,
  'Pending Evaluation': 6,
  Pending: 7,
  Reopened: 8,
  Reopen: 8,
  'Pending Assignment': 10,
};

export default function CSManagerTickets() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [tickets, setTickets] = useState([]);
  const [serverTime, setServerTime] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [priorityFilter, setPriorityFilter] = useState('All');
  const [assigneeFilter, setAssigneeFilter] = useState('All');
  const [page, setPage] = useState(1);
  const itemsPerPage = 10;

  const [assignEmployees, setAssignEmployees] = useState([]);
  const [assignDepartments, setAssignDepartments] = useState([]);
  const [modal, setModal] = useState(null); // { mode: 'assign' | 'summary', ticket }
  const [modalLoading, setModalLoading] = useState(false);
  const [acceptingId, setAcceptingId] = useState(null);

  const showNotice = useCallback((tone, text) => {
    setNotice({ tone, text });
  }, []);

  const loadTickets = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setRefreshing(true);
    setLoadError('');
    try {
      const data = await getManagerTickets();
      setTickets(Array.isArray(data?.tickets) ? data.tickets : []);
      setServerTime(data?.server_time || null);
    } catch (err) {
      console.error('Failed to load CS manager tickets:', err);
      setTickets([]);
      setLoadError(err?.response?.data?.message || 'Failed to load branch tickets. Please refresh.');
    } finally {
      setLoading(false);
      setRefreshing(false);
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
    Promise.all([
      getAssignableEmployees({ forceRefresh: false }).catch(() => []),
      getDepartments().catch(() => []),
    ]).then(([emps, deps]) => {
      setAssignEmployees(
        (emps || []).map((e) => ({
          id: Number(e.id ?? e.emp_id),
          name: e.name || `${e.first_name || ''} ${e.last_name || ''}`.trim() || e.email,
          email: e.email,
          role: e.role,
          department: e.department || 'Service',
        }))
      );
      setAssignDepartments(
        Array.isArray(deps) && deps.length > 0
          ? deps.map((d) => d.name || d)
          : ['IT', 'Customer Service', 'Service']
      );
    });
  }, []);

  const evaluatedTickets = useMemo(() => {
    return tickets.map((t) => {
      const assignees = Array.isArray(t.assignees) ? t.assignees : [];
      const isUnassigned = assignees.length === 0 && !t.assigned_department_id;
      const assigneeName = assignees.length > 0
        ? assignees.map((a) => a.name).join(', ')
        : t.assigned_department_id
          ? 'Department Queue'
          : 'Unassigned';
      const dueDate = getTicketSlaDueDate(t);
      const statusLower = String(t.status || '').trim().toLowerCase();
      const canCsAccept = isUnassigned && (statusLower === 'open' || statusLower === 'reopened');

      return {
        ...t,
        assigned: assignees.map((a) => a.id),
        isUnassigned,
        assigneeName,
        dueDate,
        isBreached: Boolean(t.is_breached),
        canCsAccept,
      };
    });
  }, [tickets]);

  const filteredTickets = useMemo(() => {
    return evaluatedTickets.filter((t) => {
      if (search.trim()) {
        const q = search.toLowerCase();
        const matchesId = String(t.id || t.ticket_ID || '').toLowerCase().includes(q);
        const matchesTitle = (t.title || '').toLowerCase().includes(q);
        const matchesDesc = (t.description || '').toLowerCase().includes(q);
        const matchesCustomer = (t.customer || '').toLowerCase().includes(q);
        const matchesAssignee = (t.assigneeName || '').toLowerCase().includes(q);
        const matchesCategory = (t.category || '').toLowerCase().includes(q);
        if (!matchesId && !matchesTitle && !matchesDesc && !matchesCustomer && !matchesAssignee && !matchesCategory) {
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
      if (t.assigneeName && t.assigneeName !== 'Unassigned') {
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

  const openTicketModal = async (t, mode = 'summary') => {
    setModalLoading(true);
    try {
      const ticketId = t.ticket_ID || Number(String(t.id || '').replace(/\D/g, ''));
      const details = await getTicketDetails(ticketId, { forceRefresh: true });
      setModal({
        mode,
        ticket: {
          ...t,
          ...(details || {}),
          ticket_ID: details?.ticket_ID ?? ticketId,
          assigned: details?.assigned || t.assigned || [],
        },
      });
    } catch (err) {
      console.warn('Failed to fetch live ticket details, falling back to row data:', err);
      setModal({ mode, ticket: t });
    } finally {
      setModalLoading(false);
    }
  };

  // CS Manager handles an Open/Reopened ticket directly as CS (In Progress, CS-owned).
  const handleCsAccept = async (t) => {
    const ticketId = Number(t.ticket_ID || String(t.id || '').replace(/\D/g, ''));
    setAcceptingId(ticketId);
    setNotice(null);
    try {
      await updateTicket({
        ticketId,
        statusId: STATUS_IDS['In Progress'],
        assignedByEmail: user?.email,
      });
      showNotice('success', `${t.id || `Ticket #${ticketId}`} is now In Progress (CS-owned).`);
      window.dispatchEvent(new Event('notifications:updated'));
      await loadTickets({ silent: true });
    } catch (err) {
      showNotice('error', err?.response?.data?.message || 'Failed to accept ticket as Customer Service.');
    } finally {
      setAcceptingId(null);
    }
  };

  const handleAssignSave = async (updated) => {
    const ticketId = Number(updated?.ticket_ID || String(updated?.id || '').replace(/\D/g, ''));
    const employeeIds = (updated?.assigned || []).map(Number).filter(Boolean);
    if (!ticketId || employeeIds.length === 0) return false;

    await assignTicketToEmployees({
      ticketId,
      employeeIds,
      assignedByEmail: user?.email,
      priorityId: PRIORITY_IDS[updated?.priority] ?? undefined,
    });
    showNotice('success', `Updated assignment for ${updated.id || `Ticket #${ticketId}`}.`);
    window.dispatchEvent(new Event('notifications:updated'));
    await loadTickets({ silent: true });
    return true;
  };

  const handleCloseTicket = async (ticket, remarks) => {
    const ticketId = ticket.ticket_ID || Number(String(ticket.id || '').replace(/\D/g, ''));
    await closeTicket(ticketId, remarks);
    setModal(null);
    showNotice('success', `Ticket ${ticket.ticket_number || ticket.id} was resolved.`);
    window.dispatchEvent(new Event('notifications:updated'));
    await loadTickets({ silent: true });
  };

  const handleCancelTicket = async (ticket, reason) => {
    const ticketId = ticket.ticket_ID || Number(String(ticket.id || '').replace(/\D/g, ''));
    await cancelTicket(ticketId, reason);
    setModal(null);
    showNotice('success', `Ticket ${ticket.ticket_number || ticket.id} was cancelled.`);
    window.dispatchEvent(new Event('notifications:updated'));
    await loadTickets({ silent: true });
  };

  const handleRespondReassignment = async (ticketId, action) => {
    try {
      await respondReassignment({ ticketId, action });
      setModal(null);
      await loadTickets({ silent: true });
      if (action === 'approve') {
        const numericId = Number(String(ticketId).replace(/\D/g, ''));
        const details = await getTicketDetails(numericId, { forceRefresh: true }).catch(() => null);
        if (details) {
          setModal({ mode: 'assign', ticket: { ...details, ticket_ID: details.ticket_ID ?? numericId } });
        }
      }
    } catch (err) {
      showNotice('error', err?.response?.data?.message || 'Failed to respond to reassignment request.');
    }
  };

  const handleSummaryStatusUpdate = async (updatedFields) => {
    setModal((prev) => (prev ? { ...prev, ticket: { ...prev.ticket, ...updatedFields } } : null));

    if (
      updatedFields.status === 'On Hold'
      || updatedFields.status === 'Escalated'
      || updatedFields.category
      || updatedFields.priority
    ) {
      await loadTickets({ silent: true });
      return;
    }

    try {
      const numericId = modal?.ticket?.ticket_ID || Number(String(updatedFields.id || modal?.ticket?.id || '').replace(/\D/g, ''));
      if (updatedFields.reassignmentStatus) {
        if (!updatedFields.reassignmentHandled) {
          await respondReassignment({
            ticketId: numericId,
            action: updatedFields.reassignmentStatus === 'Approved' ? 'approve' : 'deny',
            reason: updatedFields.reassignmentDenyReason ?? '',
          });
        }
      } else if (updatedFields.status) {
        await updateTicket({
          ticketId: numericId,
          statusId: STATUS_IDS[updatedFields.status] ?? 2,
          assignedByEmail: user?.email,
          proof_rejected: updatedFields.proofRejected ?? false,
          rejection_reason: updatedFields.rejectionReason ?? null,
        });
      }
      await loadTickets({ silent: true });
    } catch (err) {
      showNotice('error', err?.response?.data?.message || 'Failed to update ticket status.');
    }
  };

  return (
    <div className="w-full max-w-full space-y-6">
      <PageHeader
        pattern="B"
        title="CS Ticket Queue & Assignment"
        subtitle="Triage incoming tickets, handle CS-owned tickets, assign to departments or engineers, and oversee branch SLA health."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate('/cs-manager/dashboard')}
              className="text-xs gap-1.5 cursor-pointer text-[#252578] border-[#252578]/30 hover:bg-[#252578]/5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>SLA Dashboard</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => loadTickets({ silent: false })}
              disabled={refreshing}
              className="text-xs gap-1.5 cursor-pointer"
            >
              <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
              <span>Refresh</span>
            </Button>
          </div>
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

      <div className="bg-card rounded-xl border border-border p-4 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder="Search by ticket ID, subject, customer, assignee..."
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
              <option value="Open">Open</option>
              <option value="Pending Assignment">Pending Assignment</option>
              <option value="In Progress">In Progress</option>
              <option value="On Hold">On Hold</option>
              <option value="Pending Evaluation">Pending Evaluation</option>
              <option value="Escalated">Escalated</option>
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
                <TableHead className="min-w-[260px] font-semibold text-xs">Subject &amp; Inquiry</TableHead>
                <TableHead className="w-28 font-semibold text-xs">Priority</TableHead>
                <TableHead className="w-32 font-semibold text-xs">Status</TableHead>
                <TableHead className="min-w-[180px] font-semibold text-xs">Assigned Agent / Team</TableHead>
                <TableHead className="w-36 font-semibold text-xs">SLA Due Date</TableHead>
                <TableHead className="w-48 text-right font-semibold text-xs">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <DataTableSkeleton columns={7} rows={6} />
              ) : filteredTickets.length === 0 ? (
                <DataTableEmptyState
                  colSpan={7}
                  title="No CS tickets found"
                  description={hasActiveFilters ? 'Try adjusting your search query or status filter.' : 'All Customer Support tickets in your branch are resolved.'}
                />
              ) : (
                paginatedTickets.map((t) => (
                  <TableRow
                    key={t.id || t.ticket_ID}
                    onClick={() => openTicketModal(t, 'summary')}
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
                        <p className="text-xs font-bold text-foreground hover:text-accent transition-colors line-clamp-1" title={t.title}>
                          {t.title}
                        </p>
                        <p className="text-[11px] text-muted-foreground line-clamp-1">
                          {t.customer ? `${t.customer} · ` : ''}{t.description || 'No additional inquiry details.'}
                        </p>
                      </div>
                    </TableCell>

                    <TableCell>
                      <PriorityBadge priority={t.priority} color={t.priority_color} className="text-[10px]" />
                    </TableCell>

                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={getStatusBadgeVariant(holdRequestDisplayStatus(t))} className="text-[10px]">
                          {holdRequestDisplayStatus(t, t.custom_status?.name || t.status || 'Open')}
                        </Badge>
                        {t.escalation_timer && (
                          <EscalationCountdownBadge timer={t.escalation_timer} serverTime={serverTime} className="text-[10px]" />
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
                        {t.canCsAccept && (
                          <Button
                            size="sm"
                            disabled={acceptingId === Number(t.ticket_ID)}
                            title="Accept and handle this ticket directly as Customer Service"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCsAccept(t);
                            }}
                            className="text-xs h-7 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-medium gap-1 cursor-pointer"
                          >
                            {acceptingId === Number(t.ticket_ID)
                              ? <Loader2 className="w-3 h-3 animate-spin" />
                              : <CheckCircle2 className="w-3 h-3" />}
                            <span>Accept</span>
                          </Button>
                        )}
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            openTicketModal(t, 'assign');
                          }}
                          className="text-xs h-7 px-2.5 bg-[#252578] hover:bg-[#1d1d60] text-white font-medium gap-1 cursor-pointer"
                        >
                          {t.isUnassigned ? <UserPlus className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                          <span>{t.isUnassigned ? 'Assign' : 'Reassign'}</span>
                        </Button>
                        <EscalationRowActions ticket={t} onChanged={() => loadTickets({ silent: true })} />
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

      {modalLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs">
          <div className="bg-card border border-border rounded-xl p-6 shadow-xl flex flex-col items-center gap-3 max-w-xs w-full mx-4">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm font-semibold text-foreground">Loading ticket details...</p>
          </div>
        </div>
      )}

      {!modalLoading && modal?.mode === 'summary' && (
        <TicketSummary
          ticket={modal.ticket}
          employees={assignEmployees}
          onClose={() => setModal(null)}
          onEdit={() => setModal((prev) => (prev ? { mode: 'assign', ticket: prev.ticket } : null))}
          onCloseTicket={handleCloseTicket}
          onCancelTicket={handleCancelTicket}
          onStatusUpdate={handleSummaryStatusUpdate}
          onRespondReassignment={handleRespondReassignment}
        />
      )}

      {!modalLoading && modal?.mode === 'assign' && (
        <AssignModal
          ticket={modal.ticket}
          employees={assignEmployees}
          departments={assignDepartments}
          priorityOptions={['Low', 'Medium', 'High', 'Critical']}
          onClose={() => setModal(null)}
          onSave={handleAssignSave}
          onCloseTicket={handleCloseTicket}
          onCancelTicket={handleCancelTicket}
          onHeld={async (heldTicket) => {
            setModal(null);
            showNotice('success', `Ticket ${heldTicket?.ticket_number || heldTicket?.id || ''} placed on hold.`);
            await loadTickets({ silent: true });
          }}
          onRouted={async (routedTicket, meta) => {
            setModal(null);
            showNotice('success', `Ticket ${routedTicket?.ticket_number || routedTicket?.id || ''} routed to ${meta?.departmentName || 'department'}.`);
            await loadTickets({ silent: true });
          }}
          onEscalated={async (escalatedTicket, meta) => {
            setModal(null);
            showNotice('success', `Ticket ${escalatedTicket?.ticket_number || escalatedTicket?.id || ''} escalated to ${meta?.recipientText || 'the team lead'}.`);
            await loadTickets({ silent: true });
          }}
        />
      )}
    </div>
  );
}
