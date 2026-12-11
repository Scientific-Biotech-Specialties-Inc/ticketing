import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Search, X, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  getEmployeeAssignedTickets,
  getInternalTickets,
  getMachineTicketHistory,
  clearEmployeeTicketsCache,
} from '@/services/ticketService';
import { useAuth } from '@/context/AuthContext';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import { formatDisplayDate, sortTicketsByMostRecent } from '@/utils/dateUtils';
import { PageHeader } from '@/components/ui/page-header';
import { OriginPillToggle } from '@/components/ui/OriginPillToggle';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import Pagination from '@/components/Pagination';

const HISTORY_STATUSES = ['Closed', 'Resolved'];

const isClosedOrResolved = (status) => {
  const s = String(status || '').trim().toLowerCase();
  return s === 'closed' || s === 'resolved';
};

const getDisplayStatus = (ticket) => ticket.status;

const normalizeMachineFilter = (raw) => {
  if (!raw) return null;
  if (typeof raw === 'object') {
    const ticketId = raw.ticketId ?? raw.ticket_id ?? null;
    const machineId = raw.machineId ?? raw.machine_id ?? raw.machine_ID ?? null;
    const machineName = String(raw.machineName ?? raw.machine_name ?? '').trim();
    const serialNumber = String(raw.serialNumber ?? raw.serial_number ?? '').trim();
    if (!ticketId && !machineId && !machineName && !serialNumber) return null;
    return { ticketId, machineId, machineName, serialNumber };
  }
  return { ticketId: null, machineId: raw, machineName: '', serialNumber: '' };
};

const matchesMachineFilter = (ticket, filter) => {
  if (!filter) return true;

  const ticketMachineId = ticket.machine_ID ?? ticket.machine_id ?? null;
  if (filter.machineId && ticketMachineId) {
    return Number(ticketMachineId) === Number(filter.machineId);
  }

  const serial = filter.serialNumber && filter.serialNumber !== 'N/A' ? filter.serialNumber.toLowerCase() : '';
  const ticketSerial = String(ticket.serial_number || '').trim().toLowerCase();
  const ticketEquipment = String(ticket.equipment || '').trim().toLowerCase();

  if (serial) {
    if (ticketSerial && ticketSerial === serial) return true;
    if (ticketEquipment && ticketEquipment.includes(serial)) return true;
    return false;
  }

  const name = filter.machineName ? filter.machineName.toLowerCase() : '';
  if (name) {
    const ticketMachineName = String(ticket.machine_name || '').trim().toLowerCase();
    if (ticketMachineName && ticketMachineName === name) return true;
    if (ticketEquipment && (ticketEquipment === name || ticketEquipment.startsWith(`${name} -`))) return true;
    return false;
  }

  return false;
};

export default function EmployeeProgress() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [activeMachineFilter, setActiveMachineFilter] = useState(() =>
    normalizeMachineFilter(location.state?.machineFilter)
  );
  const [typeScope, setTypeScope] = useState('all'); // 'all' | 'external' | 'internal'
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All Status');
  const [categoryFilter, setCategoryFilter] = useState('All Category');
  const [priorityFilter, setPriorityFilter] = useState('All Priority');
  const [dateFilter, setDateFilter] = useState('');
  const [page, setPage] = useState(1);
  const itemsPerPage = 10;

  const hasActiveFilters = Boolean(
    search.trim() ||
    statusFilter !== 'All Status' ||
    categoryFilter !== 'All Category' ||
    priorityFilter !== 'All Priority' ||
    dateFilter
  );

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('All Status');
    setCategoryFilter('All Category');
    setPriorityFilter('All Priority');
    setDateFilter('');
  };

  const loadHistory = useCallback(async ({ forceRefresh = false } = {}) => {
    const email = user?.email || 'frontend@example.com';
    setLoading(true);
    setLoadError('');
    try {
      if (activeMachineFilter?.ticketId && typeof getMachineTicketHistory === 'function') {
        try {
          const machineTickets = await getMachineTicketHistory(activeMachineFilter.ticketId);
          setTickets(Array.isArray(machineTickets) ? machineTickets : []);
          return;
        } catch {
          // Fall back to filtering employee-accessible tickets if machine history fetch fails
        }
      }

      const [assignedRes, internalRes] = await Promise.allSettled([
        getEmployeeAssignedTickets({ employeeEmail: email, forceRefresh }),
        getInternalTickets(),
      ]);

      const assignedList = assignedRes.status === 'fulfilled' ? (assignedRes.value || []) : [];
      const internalList = internalRes.status === 'fulfilled' ? (internalRes.value || []) : [];

      const seen = new Set();
      const combined = [];

      // 1. Process internal tickets (where employee is requestor)
      internalList.forEach((t) => {
        const id = t.ticket_ID || t.id;
        if (!id || seen.has(id)) return;
        seen.add(id);
        combined.push({
          ...t,
          is_internal: true,
          ticket_type: 'Internal',
          is_own_ticket: true,
          customer: t.customer || t.requestor || user?.name || 'You (Internal)',
        });
      });

      // 2. Process assigned tickets
      assignedList.forEach((t) => {
        const id = t.ticket_ID || t.id;
        if (!id || seen.has(id)) return;
        seen.add(id);
        const isInternal = Boolean(
          t.is_internal ||
          t.ticket_type === 'Internal' ||
          t.type === 'Internal' ||
          t.title?.startsWith('[Internal]')
        );
        combined.push({
          ...t,
          is_internal: isInternal,
          ticket_type: isInternal ? 'Internal' : 'External',
        });
      });

      setTickets(combined.filter((t) => isClosedOrResolved(t.status)));
    } catch {
      setLoadError('Unable to load ticket history.');
    } finally {
      setLoading(false);
    }
  }, [user?.email, user?.name, activeMachineFilter?.ticketId]);

  useEffect(() => {
    const next = normalizeMachineFilter(location.state?.machineFilter);
    if (next) {
      setActiveMachineFilter(next);
    }
  }, [location.state?.machineFilter]);

  useEffect(() => {
    loadHistory({ forceRefresh: true });
  }, [loadHistory]);

  useRealtimeRefresh({
    refresh: () => {
      clearEmployeeTicketsCache();
      loadHistory({ forceRefresh: true });
    },
    channels: [{ name: 'ticket-updates', event: 'ticket.changed' }],
    intervalMs: 30000,
  });

  const isInternalTicket = (t) =>
    Boolean(
      t.is_internal ||
      t.ticket_type === 'Internal' ||
      t.type === 'Internal' ||
      t.title?.startsWith('[Internal]') ||
      t.is_own_ticket ||
      t.requester_employee_name ||
      (t.requested_by && t.requested_by !== null)
    );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortTicketsByMostRecent(tickets.filter((t) => {
      const displayStatus = getDisplayStatus(t);

      // Origin filter (ALL / EXTERNAL / INTERNAL)
      const scope = String(typeScope || 'all').toLowerCase();
      if (scope === 'external' && isInternalTicket(t)) return false;
      if (scope === 'internal' && !isInternalTicket(t)) return false;

      // Only Closed and Resolved tickets belong in standard Ticket History;
      // machine-scoped history includes all prior tickets counted in past_ticket_count.
      if (!activeMachineFilter?.ticketId && !isClosedOrResolved(t.status)) return false;

      if (activeMachineFilter && !matchesMachineFilter(t, activeMachineFilter)) return false;

      if (statusFilter !== 'All Status' && displayStatus !== statusFilter) return false;
      if (categoryFilter !== 'All Category' && t.category !== categoryFilter) return false;
      if (priorityFilter !== 'All Priority' && t.priority !== priorityFilter) return false;
      if (dateFilter) {
        const rawDate = t.resolved_at || t.closed_at || t.updated_at || t.lastUpdate || t.date || t.created_at;
        if (!rawDate) return false;
        try {
          const d = new Date(rawDate);
          if (!isNaN(d.getTime())) {
            const iso = d.toISOString().split('T')[0];
            const local = d.toLocaleDateString('en-CA');
            if (iso !== dateFilter && local !== dateFilter) return false;
          }
        } catch {
          return false;
        }
      }
      if (q) {
        const blob =
          `${t.id} ${t.title} ${t.customer || ''} ${t.facility ?? ''}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    }));
  }, [tickets, search, statusFilter, categoryFilter, priorityFilter, dateFilter, typeScope, activeMachineFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, categoryFilter, priorityFilter, dateFilter, typeScope, activeMachineFilter]);

  const paged = useMemo(() => {
    const start = (page - 1) * itemsPerPage;
    return filtered.slice(start, start + itemsPerPage);
  }, [filtered, page, itemsPerPage]);

  const openDetail = (t) => {
    navigate(`/employee/history/${t.id}`, { state: { ticket: t, backPath: '/employee/progress' } });
  };

  return (
    <div className="space-y-6 w-full min-w-0 max-w-full">
      <PageHeader
        title="Ticket History"
        subtitle="Closed and resolved tickets you have handled."
        actions={
          <OriginPillToggle
            value={typeScope}
            onChange={(val) => setTypeScope(val)}
          />
        }
      />

      {loadError && (
        <div className="rounded-lg bg-destructive/10 text-destructive border border-destructive/20 px-4 py-3 text-sm">
          {loadError}
        </div>
      )}

      {activeMachineFilter && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs text-[#252578]">
          <span>
            Showing history for machine:{' '}
            <strong className="font-semibold">
              {activeMachineFilter.machineName || `Machine #${activeMachineFilter.machineId}`}
            </strong>
            {activeMachineFilter.serialNumber && activeMachineFilter.serialNumber !== 'N/A' && (
              <span className="ml-1.5 font-mono text-[11px] text-gray-600">
                (SN: {activeMachineFilter.serialNumber})
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => setActiveMachineFilter(null)}
            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 font-semibold text-[#252578] hover:bg-blue-50 transition cursor-pointer"
          >
            <X size={12} />
            Clear machine filter
          </button>
        </div>
      )}

      {/* Filter toolbar: Search bar in the same row as dropdown filters & date */}
      <div className="flex flex-col lg:flex-row items-center gap-2.5 w-full shrink-0">
        <div className="relative flex-1 w-full min-w-[200px]">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-slate" />
          <input
            type="search"
            placeholder="Search ID, title, customer..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-surface pl-10 pr-4 py-2 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent placeholder:text-muted-slate/60 h-10"
          />
        </div>
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 w-full lg:w-auto shrink-0">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 flex-1 sm:flex-initial min-w-[120px] rounded-xl border border-gray-200 bg-surface px-3 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer"
          >
            {['All Status', 'Closed', 'Resolved'].map((s) => (
              <option key={s} value={s}>{s === 'All Status' ? 'All Statuses' : s}</option>
            ))}
          </select>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-10 flex-1 sm:flex-initial min-w-[120px] rounded-xl border border-gray-200 bg-surface px-3 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer"
          >
            {[
              'All Category',
              'MRI',
              'CT Scan',
              'Ultrasound',
              'X-Ray',
              'Ventilator',
              'Defibrillator',
            ].map((c) => (
              <option key={c} value={c}>{c === 'All Category' ? 'All Categories' : c}</option>
            ))}
          </select>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="h-10 flex-1 sm:flex-initial min-w-[110px] rounded-xl border border-gray-200 bg-surface px-3 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer"
          >
            {['All Priority', 'Critical', 'High', 'Medium', 'Low'].map((p) => (
              <option key={p} value={p}>{p === 'All Priority' ? 'All Priorities' : p}</option>
            ))}
          </select>
          <div className="relative flex-1 sm:flex-initial">
            <input
              type="date"
              aria-label="Filter by date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className={`h-10 w-full sm:w-auto min-w-[130px] rounded-xl border border-gray-200 bg-surface px-3 ${dateFilter ? 'pr-9' : ''} text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer`}
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs px-1 font-bold cursor-pointer"
                title="Clear date"
              >
                ✕
              </button>
            )}
          </div>
          {hasActiveFilters && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={resetFilters}
              className="h-10 gap-1.5 text-xs text-muted-foreground hover:text-destructive shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </Button>
          )}
        </div>
      </div>

      {/* Table Card */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[130px]">Ticket ID</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Title</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-[150px]">Last Update</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <DataTableSkeleton columns={7} rows={5} />
            ) : filtered.length === 0 ? (
              <DataTableEmptyState
                colSpan={7}
                message={
                  activeMachineFilter
                    ? 'No closed or resolved history tickets assigned to you were found for this machine.'
                    : (typeScope || 'all').toLowerCase() === 'external'
                    ? 'No external customer history tickets found.'
                    : (typeScope || 'all').toLowerCase() === 'internal'
                    ? 'No internal tickets found where you are the requestor.'
                    : 'No history tickets found. Closed and resolved tickets will appear here.'
                }
              />
            ) : (
              paged.map((t) => (
                <TableRow
                  key={t.id}
                  onClick={() => openDetail(t)}
                  className="cursor-pointer hover:bg-muted/50 transition-colors"
                >
                  <TableCell className="font-semibold text-primary whitespace-nowrap">
                    <div className="flex flex-col min-w-0">
                      <span>{t.id}</span>
                      {Boolean(t.is_internal || t.ticket_type === 'Internal' || t.is_own_ticket) && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-[#252578] border border-blue-200 mt-1 w-fit">
                          Internal
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <p className="font-medium text-foreground text-sm truncate">{t.customer}</p>
                    <p className="text-xs text-muted-foreground truncate">{t.facility}</p>
                  </TableCell>
                  <TableCell className="font-medium text-foreground line-clamp-2 max-w-[16rem]">
                    {t.title}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{t.category}</TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        t.priority?.toLowerCase() === 'critical'
                          ? 'destructive'
                          : t.priority?.toLowerCase() === 'high'
                          ? 'warning'
                          : 'secondary'
                      }
                    >
                      {t.priority}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={getStatusBadgeVariant(getDisplayStatus(t))}>
                      {getDisplayStatus(t)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                    {formatDisplayDate(t.lastUpdate)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {!loading && filtered.length > 0 && (
          <div className="px-4 py-3 border-t border-border bg-card flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              Showing {(page - 1) * itemsPerPage + 1} to{' '}
              {Math.min(page * itemsPerPage, filtered.length)} of {filtered.length} history records
            </p>
            <Pagination
              totalItems={filtered.length}
              itemsPerPage={itemsPerPage}
              currentPage={page}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>
    </div>
  );
}
