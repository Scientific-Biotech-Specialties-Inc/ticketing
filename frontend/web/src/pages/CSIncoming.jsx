import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import TicketStatusBadge from '@/components/TicketStatusBadge';
import { useNavigate, useLocation } from 'react-router-dom';
import { Search, RotateCcw, Loader2, AlertTriangle, Clock, CheckCircle2, PauseCircle, ArrowUpDown, Lock, ChevronDown, ChevronRight } from 'lucide-react';
import Pagination from '@/components/Pagination';
import { TicketSummary, AssignModal } from '@/components/CSModals';
import SlaStatusBadge, { getTicketSlaStatus, getTicketSlaDueDate } from '@/components/sla/SlaStatusBadge';
import { formatDisplayDate, parseUTCDate } from '@/utils/dateUtils';
import { useAuth } from '@/context/AuthContext';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import { PageHeader } from '@/components/ui/page-header';
import { OriginPillToggle } from '@/components/ui/OriginPillToggle';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Button } from '@/components/ui/button';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import { ticketBroadcast } from '@/services/ticketBroadcast';
import { ExpiredAtOpenBadge } from '@/components/ticket-modal/ContractInfoCard';
import TicketActivityTimeline from '@/components/TicketActivityTimeline';
import {
  getCSQueuePage,
  getAssignableEmployees,
  getDepartments,
  acceptTicket,
  getTicketFormOptions,
  prefetchTicketFormOptions,
  respondReassignment,
  getTicketDetails,
  updateTicket,
  getCSFilterOptions,
  closeTicket,
  cancelTicket,
  acquireTriageLock,
  releaseTriageLock,
  CS_TICKET_REFRESH_EVENT,
} from '@/services/ticketService';
import { holdRequestDisplayStatus } from '@/utils/holdRequestStatus';

const normalizeDepartmentName = (value = '') => value.trim().toLowerCase().replace(/\s+/g, ' ');

const buildIncomingSignature = (list = []) => list
  .map((ticket) => [
    ticket.id ?? ticket.ticket_ID,
    ticket.status,
    ticket.updated_at ?? ticket.last_update ?? ticket.created_at ?? '',
    ticket.reassignmentRequested ? '1' : '0',
    ticket.triage_lock?.emp_id ?? '',
  ].join(':'))
  .join('|');

const buildEmployeeSignature = (list = []) => list
  .map((employee) => [
    employee.id,
    employee.status,
    employee.department,
    employee.last_seen_at ?? '',
  ].join(':'))
  .join('|');

// Spec 0048: Pending On Hold / On Hold Rejected while an employee hold request is involved.
const getDisplayStatus = (ticket) => holdRequestDisplayStatus(ticket);

const buildTicketSearchString = (t) => {
  if (!t) return '';
  const id = String(t.id || t.ticket_ID || t.ticket_number || '');
  const customer = String(
    t.customer ||
    t.customer_name ||
    t.requestor ||
    t.created_by_name ||
    (typeof t.customer === 'object' ? t.customer?.name : '') ||
    ''
  ) + (t.customer_email ? ` ${t.customer_email}` : '');
  const isInternal = Boolean(
    t.title?.startsWith('[Internal]') ||
    t.is_internal ||
    t.ticket_type === 'Internal' ||
    t.type === 'Internal'
  );
  const typeStr = isInternal ? 'internal' : 'external';
  const title = String(t.title || '');
  const category = String(t.category || '');
  const rawStatus = String(t.status || '');
  const displayStatus = String(
    getDisplayStatus(t) === 'Reopen' ? 'Reopened' : (getDisplayStatus(t) || '')
  );
  const reassignmentBadge = t.reassignmentRequested ? 'pending reassignment' : '';
  const customStatusName = t.custom_status?.name ? String(t.custom_status.name) : '';
  const statusStr = `${rawStatus} ${displayStatus} ${customStatusName} ${reassignmentBadge}`;
  const dept = String(t.department || '');
  const equip = String(t.equipment || t.machine_name || '');
  const facility = String(t.facility || '');

  const dateValue = t.date || t.created_at || t.submitted_at || '';
  const rawDate = String(dateValue);
  const formattedDate = formatDisplayDate(dateValue);
  let extraDates = '';
  try {
    const parsed = parseUTCDate(dateValue);
    if (parsed && !isNaN(parsed.getTime())) {
      extraDates = [
        parsed.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
        parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        parsed.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }),
        parsed.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' }),
      ].join(' ');
    }
  } catch (e) {}

  return [
    id,
    customer,
    typeStr,
    title,
    category,
    statusStr,
    dept,
    equip,
    facility,
    rawDate,
    formattedDate,
    extraDates,
  ]
    .join(' ')
    .toLowerCase();
};

/* Modals are imported from @/components/CSModals */

/* ─────────────────────────────────────────────
   MAIN PAGE
───────────────────────────────────────────── */
export default function CSIncoming() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [tickets, setTickets] = useState([]);
  const [closeNotice, setCloseNotice] = useState('');
  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [priorityOptions, setPriorityOptions] = useState(['Low','Medium','High','Critical']);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [customerFilter, setCustomerFilter] = useState('All Customers');
  const [category, setCategory] = useState('All Categories');
  const [slaFilter, setSlaFilter] = useState('All SLA Statuses');
  const [sortOrder, setSortOrder] = useState('default');
  const [machineFilter, setMachineFilter] = useState('All Machines');
  const [departmentFilter, setDepartmentFilter] = useState('All Departments');
  const [assignmentFilter, setAssignmentFilter] = useState('All');
  const [csFilterOptions, setCsFilterOptions] = useState({
    departments: [],
    statuses: [],
    machines: [],
    categories: [],
    customers: [],
  });
  const [incomingTab, setIncomingTab] = useState('open'); // 'open' | 'pending_assignment' | 'all'
  const [newTicketId, setNewTicketId] = useState(null);
  // Row to highlight after a redirect (e.g. CS approved a reassignment on the Assigned page).
  const [highlightTicketId, setHighlightTicketId] = useState(null);
  const highlightScrolledRef = useRef(false);
  const highlightTimerRef = useRef(null);

  // Highlight a ticket's row for a few seconds (after a redirect or an assignment) and scroll to it.
  const flashHighlight = useCallback((ticketId) => {
    const numericId = Number(String(ticketId ?? '').replace(/\D/g, ''));
    if (!numericId) return;
    clearTimeout(highlightTimerRef.current);
    highlightScrolledRef.current = false;
    setHighlightTicketId(numericId);
    highlightTimerRef.current = setTimeout(() => setHighlightTicketId(null), 6000);
  }, []);

  useEffect(() => () => clearTimeout(highlightTimerRef.current), []);
  const newTicketTimerRef = useRef(null);
  const [typeFilter, setTypeFilter] = useState('all');

  // Spec 0037: the server applies the tab, filters, SLA filter, sort, and pagination,
  // and counts the tab badges and SLA cards, so the cards match the rows on every page.
  const ITEMS_PER_PAGE = 10;
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [lastPage, setLastPage] = useState(1);
  const [serverSlaSummary, setServerSlaSummary] = useState(null);
  const [tabCounts, setTabCounts] = useState(null);
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Handle incoming URL SLA query parameter (e.g. from Dashboard SLA Breached card click)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const slaParam = params.get('sla');
    if (slaParam) {
      if (['Breached', 'At Risk', 'On Track', 'Paused', 'No SLA'].includes(slaParam)) {
        setSlaFilter(slaParam);
      }
    }
  }, [location.search]);

  // modal state: null | { mode: 'assign'|'summary', ticket, readOnly?: boolean, triageLockNotice?: string }
  const [modal, setModal] = useState(null);
  const [modalLoading, setModalLoading] = useState(false);
  const activeTriageLockIdRef = useRef(null);
  const currentEmpId = Number(user?.emp_id || user?.id || 0);
  useLockBodyScroll(modalLoading);

  const closeModal = useCallback(({ skipRelease = false } = {}) => {
    const lockedId = activeTriageLockIdRef.current;
    activeTriageLockIdRef.current = null;
    if (!skipRelease && lockedId && typeof releaseTriageLock === 'function') {
      releaseTriageLock(lockedId).catch(() => {});
    }
    setModal(null);
  }, []);

  useEffect(() => {
    if (modal?.mode !== 'assign') return undefined;
    const numericId = Number(modal.ticket?.ticket_ID || String(modal.ticket?.id || '').replace(/\D/g, ''));
    if (!numericId) return undefined;

    const heartbeat = typeof acquireTriageLock === 'function'
      ? window.setInterval(() => {
          acquireTriageLock(numericId).catch(() => {});
        }, 60 * 1000)
      : null;

    return () => {
      if (heartbeat) window.clearInterval(heartbeat);
    };
  }, [modal?.mode, modal?.ticket?.ticket_ID, modal?.ticket?.id]);

  useEffect(() => () => {
    const lockedId = activeTriageLockIdRef.current;
    activeTriageLockIdRef.current = null;
    if (lockedId && typeof releaseTriageLock === 'function') {
      releaseTriageLock(lockedId).catch(() => {});
    }
  }, []);

  const resetFilters = useCallback(() => {
    setSearch('');
    setCustomerFilter('All Customers');
    setCategory('All Categories');
    setSlaFilter('All SLA Statuses');
    setSortOrder('default');
    setMachineFilter('All Machines');
    setDepartmentFilter('All Departments');
    setAssignmentFilter('All');
    setTypeFilter('all');
    setPage(1);
  }, []);

  const clearFilter = useCallback((key) => {
    switch (key) {
      case 'search':
        setSearch('');
        break;
      case 'customer':
        setCustomerFilter('All Customers');
        break;
      case 'machine':
        setMachineFilter('All Machines');
        break;
      case 'department':
        setDepartmentFilter('All Departments');
        break;
      case 'category':
        setCategory('All Categories');
        break;
      case 'assignment':
        setAssignmentFilter('All');
        break;
      case 'type':
        setTypeFilter('all');
        break;
      default:
        break;
    }
    setPage(1);
  }, []);

  const loadStaticData = useCallback(async () => {
    const [depsResult, optionsResult, csOptsResult] = await Promise.allSettled([
      getDepartments(),
      prefetchTicketFormOptions(),
      getCSFilterOptions(),
    ]);

    if (depsResult.status === 'fulfilled') {
      setDepartments((depsResult.value || []).map((d) => d.name));
    }

    if (optionsResult.status === 'fulfilled') {
      setPriorityOptions((optionsResult.value?.ticket_priorities || []).map((p) => p.priority_name));
    }

    if (csOptsResult.status === 'fulfilled' && csOptsResult.value) {
      setCsFilterOptions({
        departments: csOptsResult.value.departments || [],
        statuses: csOptsResult.value.statuses || [],
        machines: csOptsResult.value.machines || [],
        categories: csOptsResult.value.categories || [],
        customers: csOptsResult.value.customers || [],
      });
      if (csOptsResult.value.departments?.length > 0) {
        setDepartments(csOptsResult.value.departments.map((d) => d.name || d.department_name || d));
      }
    }
  }, []);

  const sortParams = (order) => {
    if (order === 'sla_urgent') return { sortBy: 'sla_urgent' };
    if (order === 'sla_due_asc') return { sortBy: 'sla_due_date', sortDir: 'asc' };
    if (order === 'sla_due_desc') return { sortBy: 'sla_due_date', sortDir: 'desc' };
    return {};
  };

  const queueQuery = useMemo(() => ({
    scope: 'incoming',
    page,
    limit: ITEMS_PER_PAGE,
    tab: incomingTab,
    search: debouncedSearch,
    category: category !== 'All Categories' ? category : undefined,
    customerName: customerFilter !== 'All Customers' ? customerFilter : undefined,
    machine: machineFilter !== 'All Machines' ? machineFilter : undefined,
    department: departmentFilter !== 'All Departments' ? departmentFilter : undefined,
    type: typeFilter,
    sla: slaFilter !== 'All SLA Statuses' && slaFilter !== 'All SLA' ? slaFilter : undefined,
    assignment: assignmentFilter !== 'All' ? assignmentFilter : undefined,
    ...sortParams(sortOrder),
  }), [page, incomingTab, debouncedSearch, category, customerFilter, machineFilter, departmentFilter, typeFilter, slaFilter, assignmentFilter, sortOrder]);

  const queueQueryRef = useRef(queueQuery);
  queueQueryRef.current = queueQuery;

  const loadLiveData = useCallback(async ({ forceRefresh = false, source = 'manual' } = {}) => {
    if (source !== 'websocket' && source !== 'poll') {
      setLoading(true);
    }
    setError('');

    const seq = ++requestSeqRef.current;
    const [incomingResult, assigneesResult] = await Promise.allSettled([
      getCSQueuePage(queueQueryRef.current),
      getAssignableEmployees({ forceRefresh }),
    ]);

    // A newer request (for example the user changed a filter) owns the screen now.
    if (seq !== requestSeqRef.current) {
      return;
    }

    if (incomingResult.status === 'fulfilled') {
      const result = incomingResult.value;
      setTickets(result.tickets);
      setTotalCount(result.total);
      setLastPage(result.lastPage);
      setServerSlaSummary(result.slaSummary);
      setTabCounts(result.tabCounts);
    }

    if (assigneesResult.status === 'fulfilled') {
      setEmployees(
        assigneesResult.value.map((row) => ({
          id: Number(row.id ?? row.emp_id),
          name: row.name || `${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email,
          status: row.account_active === false ? 'inactive' : 'active',
          presence: row.presence || (row.is_active ? 'online' : 'offline'),
          is_active: Boolean(row.is_active || row.account_active),
          department: row.department?.trim() || 'Unassigned',
          branch: row.branch || row.branch_name || 'Main',
          position_level: (row.position_level && !['senior', 'mid', 'junior'].includes(String(row.position_level).toLowerCase()))
            ? row.position_level
            : (row.role?.toLowerCase().includes('manager') ? 'Manager' : ((row.department || '').toLowerCase() === 'service' ? 'Engineer' : 'Employee')),
          technical_role: row.technical_role || row.role || 'Service Technician',
          availability: row.availability || (row.is_active || row.status === 'active' ? 'Available' : 'Unavailable'),
        }))
      );
    }

    if (incomingResult.status === 'rejected') {
      setError('Unable to load incoming tickets from ticket-service.');
    }

    if (source !== 'websocket' && source !== 'poll') {
      setLoading(false);
    }
  }, []);

  const handleRealtimeUpdate = useCallback((context) => {
    if (context && context.source === 'websocket') {
      const payload = context.payload;
      if (!payload) return;

      // Check if it's an employee status update
      if (payload.email && payload.role) {
        const updatedEmp = payload;
        setEmployees((prev) =>
          prev.map((e) =>
            e.id === Number(updatedEmp.id)
              ? {
                  ...e,
                  status: updatedEmp.is_active ? 'active' : 'inactive',
                  department: updatedEmp.department?.trim() || 'Unassigned',
                }
              : e
          )
        );
        return;
      }

      // Check if it's a ticket event
      if (payload.action) {
        const { action, ticket } = payload;
        if (!ticket) return;

        if (action === 'triage_lock_changed') {
          const lockTicketId = Number(payload.ticket_id || ticket.ticket_ID || ticket.id);
          if (lockTicketId) {
            setTickets((prev) =>
              prev.map((row) => {
                const rowId = Number(row.ticket_ID || String(row.id || '').replace(/\D/g, ''));
                return rowId === lockTicketId ? { ...row, triage_lock: payload.triage_lock ?? null } : row;
              })
            );
          }
          return;
        }

        if (action === 'created') {
          // The server decides whether the new ticket belongs on this page and filter.
          loadLiveData({ forceRefresh: true, source: 'websocket' });

          // Set highlight timer
          if (newTicketTimerRef.current) {
            clearTimeout(newTicketTimerRef.current);
          }
          setNewTicketId(ticket.id);
          newTicketTimerRef.current = setTimeout(() => {
            setNewTicketId(null);
          }, 5000);
        } else {
          // Any other ticket change (status, assignment, escalation, hold, SLA) can move the
          // ticket between tabs, counts and SLA cards, so refetch instead of whitelisting actions.
          loadLiveData({ forceRefresh: true, source: 'websocket' });
        }
      }
    } else {
      // Background poll: refresh silently. Without the source, loadLiveData shows the full skeleton every 30s.
      loadLiveData({ forceRefresh: true, source: context?.source || 'poll' });
    }
  }, [loadLiveData]);

  useEffect(() => {
    loadStaticData();
  }, [loadStaticData]);

  useEffect(() => {
    loadLiveData({ forceRefresh: true });
  }, [queueQuery, loadLiveData]);

  // Redirect target: open the requested tab and highlight the ticket's row for a few seconds.
  useEffect(() => {
    const targetId = location.state?.highlightTicketId;
    if (!targetId) return undefined;
    const requestedTab = location.state?.tab;
    if (['open', 'pending_assignment', 'all'].includes(requestedTab)) {
      setIncomingTab(requestedTab);
      setPage(1);
    }
    flashHighlight(targetId);
    window.history.replaceState({}, document.title);
    return undefined;
  }, [location.state, flashHighlight]);

  // Bring the highlighted row into view once it has rendered.
  useEffect(() => {
    if (!highlightTicketId || highlightScrolledRef.current) return;
    const row = document.querySelector(`[data-ticket-row="${highlightTicketId}"]`);
    if (row) {
      highlightScrolledRef.current = true;
      row.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightTicketId, tickets]);

  // A row still listed as Open can be stale: another CS agent may have assigned it since the list
  // loaded. When the fresh status says so, show the ticket where it now lives instead of assigning it again.
  const redirectIfAlreadyAssigned = useCallback((rowTicket, details) => {
    const rowStatus = String(rowTicket?.status || '').toLowerCase().trim();
    const freshStatus = String(details?.status || '').trim();
    if (rowStatus !== 'open' || !freshStatus || freshStatus.toLowerCase() === 'open') return false;

    const ticketId = rowTicket.ticket_ID || Number(String(rowTicket.id || '').replace(/\D/g, ''));
    const toPending = freshStatus.toLowerCase() === 'pending assignment';
    closeModal({ skipRelease: true });
    setIncomingTab(toPending ? 'pending_assignment' : 'all');
    setPage(1);
    flashHighlight(ticketId);
    setCloseNotice(
      `Ticket ${rowTicket.ticket_number || rowTicket.id} was already assigned. ${toPending ? 'It is now in Pending Assignment.' : `Its status is now ${freshStatus}.`}`
    );
    setTimeout(() => setCloseNotice(''), 5000);
    loadLiveData({ forceRefresh: true, source: 'poll' });
    return true;
  }, [closeModal, flashHighlight, loadLiveData]);

  const openTicketForTriage = useCallback(async (rowTicket, details) => {
    const mergedTicket = {
      ...rowTicket,
      ...(details || {}),
      description: details?.description || rowTicket?.description,
      attachments: details?.attachments || rowTicket?.attachments || [],
      proofAttachments: details?.proofAttachments || [],
    };
    const ticketId = Number(mergedTicket.ticket_ID || String(mergedTicket.id || '').replace(/\D/g, ''));

    if (ticketId && typeof acquireTriageLock === 'function') {
      try {
        const lockResp = await acquireTriageLock(ticketId);
        activeTriageLockIdRef.current = ticketId;
        const lockObj = lockResp?.triage_lock ?? null;
        if (lockObj) {
          setTickets((prev) =>
            prev.map((row) => {
              const rowId = Number(row.ticket_ID || String(row.id || '').replace(/\D/g, ''));
              return rowId === ticketId ? { ...row, triage_lock: lockObj } : row;
            })
          );
        }
      } catch (lockErr) {
        if (lockErr?.response?.status === 409) {
          const holder = lockErr?.response?.data?.triage_lock || null;
          const holderName = holder?.name || 'Another CS agent';
          const notice = `${holderName} is currently reviewing this ticket. Opened in read-only mode to prevent conflicts.`;
          if (holder) {
            setTickets((prev) =>
              prev.map((row) => {
                const rowId = Number(row.ticket_ID || String(row.id || '').replace(/\D/g, ''));
                return rowId === ticketId ? { ...row, triage_lock: holder } : row;
              })
            );
          }
          setCloseNotice(notice);
          setTimeout(() => setCloseNotice(''), 5000);
          setModal({
            mode: 'summary',
            ticket: { ...mergedTicket, triage_lock: holder },
            readOnly: true,
            triageLockNotice: notice,
          });
          return;
        }
      }
    }

    setModal({
      mode: 'assign',
      ticket: mergedTicket,
    });
  }, []);

  useEffect(() => {
    // assignTicketId (from a notification's Assign button) opens the assignment modal directly.
    const assignId = location.state?.assignTicketId;
    const focusId = location.state?.focusTicketId;
    const targetId = assignId ?? focusId;
    if (targetId && tickets.length > 0) {
      const numericTarget = Number(String(targetId).replace(/\D/g, ''));
      const match = tickets.find(t =>
        t.id === targetId || t.ticket_ID === targetId ||
        (numericTarget && Number(t.ticket_ID) === numericTarget)
      );
      if (match) {
        window.history.replaceState({}, document.title);
        if (assignId) {
          openTicketForTriage(match, match);
        } else {
          setModal({ mode: 'summary', ticket: match });
        }
      } else if (numericTarget) {
        // The list is paged on the server, so the ticket may be on another page.
        window.history.replaceState({}, document.title);
        getTicketDetails(numericTarget, { forceRefresh: true })
          .then((details) => {
            if (!details) return;
            const merged = { ...details, ticket_ID: details.ticket_ID ?? numericTarget };
            if (assignId) {
              openTicketForTriage(merged, merged);
            } else {
              setModal({ mode: 'summary', ticket: merged });
            }
          })
          .catch(() => {});
      }
    }
  }, [location.state, tickets, openTicketForTriage]);

  useEffect(() => {
    const handleRefreshEvent = () => {
      loadLiveData({ forceRefresh: true, source: 'poll' });
    };
    window.addEventListener(CS_TICKET_REFRESH_EVENT, handleRefreshEvent);
    return () => {
      window.removeEventListener(CS_TICKET_REFRESH_EVENT, handleRefreshEvent);
    };
  }, [loadLiveData]);

  useRealtimeRefresh({
    refresh: handleRealtimeUpdate,
    channels: [
      { name: 'ticket-updates', event: 'ticket.changed' },
      { name: 'employee-status', event: 'employee.status.changed' },
    ],
    intervalMs: 30000,
    deferRefresh: false,
  });

  const customers = useMemo(() => {
    const fromTickets = tickets.map((t) => t.customer || t.requestor || t.created_by_name).filter(Boolean);
    const list = Array.from(new Set([...(csFilterOptions.customers || []), ...fromTickets]));
    return ['All Customers', ...list.sort()];
  }, [tickets, csFilterOptions.customers]);

  const categories = useMemo(
    () => ['All Categories', ...Array.from(new Set([...(csFilterOptions.categories || []), ...tickets.map((t) => t.category).filter(Boolean)]))],
    [tickets, csFilterOptions.categories]
  );

  const machines = useMemo(() => {
    const fromTickets = tickets.map((t) => t.equipment || t.machine_name).filter(Boolean);
    const fromBackend = (csFilterOptions.machines || []).map((m) => m.machine_name || m.label || m.name || m);
    return ['All Machines', ...Array.from(new Set([...fromTickets, ...fromBackend])).sort()];
  }, [tickets, csFilterOptions.machines]);

  const statuses = useMemo(() => {
    const defaultStatuses = ['Open', 'In Progress', 'Pending Assignment', 'On Hold', 'Pending Evaluation', 'Resolved', 'Closed', 'Reopened'];
    const fromBackend = (csFilterOptions.statuses || []).map((s) => s.status_name || s.name || s);
    return ['All Statuses', ...Array.from(new Set([...defaultStatuses, ...fromBackend]))];
  }, [csFilterOptions.statuses]);

  const departmentOptions = useMemo(() => {
    return ['All Departments', 'IT', 'Customer Service', 'Service'];
  }, []);

  const hasActiveFilters = Boolean(
    search.trim() ||
    customerFilter !== 'All Customers' ||
    machineFilter !== 'All Machines' ||
    departmentFilter !== 'All Departments' ||
    category !== 'All Categories' ||
    assignmentFilter !== 'All' ||
    typeFilter !== 'all' ||
    slaFilter !== 'All SLA Statuses' ||
    sortOrder !== 'default'
  );

  const slaOptions = ['All SLA Statuses', 'Breached', 'At Risk', 'On Track', 'Paused', 'No SLA'];

  const slaSummary = {
    breached: serverSlaSummary?.breached ?? 0,
    at_risk: serverSlaSummary?.at_risk ?? 0,
    on_track: serverSlaSummary?.on_track ?? 0,
    paused: serverSlaSummary?.paused ?? 0,
  };

  const counts = {
    open: tabCounts?.open ?? 0,
    pending: tabCounts?.pending ?? 0,
    all: tabCounts?.all ?? 0,
  };

  const EXCLUDED_STATUSES = useMemo(
    () => ['in progress', 'resolved', 'closed', 'discarded', 'discarded by customer'],
    []
  );

  // Filter out in progress, resolved, closed, and discarded tickets from the Incoming triage queue.
  // A reopened ticket nobody has been assigned to yet is In Progress (CS-owned) but still needs
  // triage, so the server sends it here and it must stay visible.
  const filtered = useMemo(() => {
    return (tickets || []).filter(
      (t) => t.reopened_awaiting_cs || !EXCLUDED_STATUSES.includes(String(t.status || '').trim().toLowerCase())
    );
  }, [tickets, EXCLUDED_STATUSES]);

  // Rows whose activity timeline is expanded (chevron in the first column).
  const [expandedTicketIds, setExpandedTicketIds] = useState(() => new Set());
  const toggleTimeline = useCallback((rowId) => {
    setExpandedTicketIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);

  const totalPages = lastPage;

  useEffect(() => {
    if (page > totalPages) setPage(1);
  }, [totalPages, page]);

  const paginated = filtered;

  const isTicketAssigned = (t) => {
    if (!t) return false;
    // Tickets with an active reassignment request should open the CS triage decision card in summary view
    if (t.reassignmentRequested) return true;
    const rawStatus = String(t.status || '').toLowerCase().trim();
    if (rawStatus === 'pending assignment' || rawStatus === 'open') return false;
    if (rawStatus === 'on hold') return true;
    if (Array.isArray(t.assigned_employees) && t.assigned_employees.length > 0) return true;
    if (Array.isArray(t.assigned) && t.assigned.length > 0) return true;
    if (t.assigned_to && String(t.assigned_to).toLowerCase() !== 'unassigned') return true;
    if (t.assigned_employee && String(t.assigned_employee).toLowerCase() !== 'unassigned') return true;
    if (t.assigned_to_name && String(t.assigned_to_name).toLowerCase() !== 'unassigned') return true;
    return false;
  };

  const handleRowAction = async (t) => {
    const assigned = isTicketAssigned(t);
    if (!assigned) {
      setModalLoading(true);
      try {
        const ticketId = t.ticket_ID || Number(String(t.id).replace(/\D/g, ''));
        const details = await getTicketDetails(ticketId, { forceRefresh: true });
        if (redirectIfAlreadyAssigned(t, details)) return;
        await openTicketForTriage(t, details);
      } catch (err) {
        console.warn('Failed to load full ticket details for assign, fallback to list item:', err);
        await openTicketForTriage(t, null);
      } finally {
        setModalLoading(false);
      }
    } else {
      setModalLoading(true);
      try {
        const ticketId = t.ticket_ID || Number(String(t.id).replace(/\D/g, ''));
        const details = await getTicketDetails(ticketId, { forceRefresh: true });
        setModal({ mode: 'summary', ticket: details });
      } catch (err) {
        console.warn('Failed to load full ticket details, fallback to list item:', err);
        setModal({ mode: 'summary', ticket: t });
      } finally {
        setModalLoading(false);
      }
    }
  };

  const handleSave = async (updated) => {
    const priorityMap = {
      Low: 1,
      Medium: 2,
      High: 3,
      Critical: 4,
    };

    const isMock = !!updated.isMock;
    if (isMock) {
      const refreshed = {
        ...updated,
        status: 'Pending Assignment',
      };
      ticketBroadcast.emit('assigned', refreshed);
      setTickets((prev) => prev.map((t) => (t.ticket_ID === updated.ticket_ID || t.id === updated.id ? refreshed : t)));
      setModal(null);
      setIncomingTab('pending_assignment');
      setPage(1);
      flashHighlight(updated.ticket_ID || updated.id);
      return true;
    }

    setError(null);
    try {
      const targetTicketId = updated.ticket_ID || Number(String(updated.id || '').replace(/\D/g, ''));
      await acceptTicket({
        ticketId: targetTicketId,
        employeeIds: updated.assigned,
        assignedByEmail: user?.email,
        priorityId: priorityMap[updated.priority] ?? 1,
        expectedUpdatedAt: updated.updated_at ?? updated.last_updated ?? updated.lastUpdate ?? null,
      });

      // Optimistically update tickets immediately so the UI reflects Pending Assignment with zero delay
      const refreshedTicket = {
        ...updated,
        ticket_ID: targetTicketId,
        status: 'Pending Assignment',
        assigned: updated.assigned,
        accepted: false,
        triage_lock: null,
      };

      setTickets((prev) =>
        prev.map((t) => (t.ticket_ID === targetTicketId || t.id === updated.id ? { ...t, ...refreshedTicket } : t))
      );
      ticketBroadcast.emit('assigned', refreshedTicket);
      closeModal({ skipRelease: true });
      setIncomingTab('pending_assignment');
      setPage(1);
      // Show where the ticket went: highlight its row in the Pending Assignment tab.
      flashHighlight(targetTicketId);

      window.dispatchEvent(new Event('notifications:updated'));

      // Reconcile with the server (the tab and page change above also trigger a reload).
      loadLiveData({ forceRefresh: true, source: 'poll' });
      return true;
    } catch (err) {
      // The assignment may have failed because someone else assigned the ticket while the modal was open.
      try {
        const targetTicketId = updated.ticket_ID || Number(String(updated.id || '').replace(/\D/g, ''));
        const rowTicket = tickets.find((t) => (t.ticket_ID || Number(String(t.id || '').replace(/\D/g, ''))) === targetTicketId) || updated;
        const fresh = await getTicketDetails(targetTicketId, { forceRefresh: true });
        if (redirectIfAlreadyAssigned(rowTicket, fresh)) return true;
      } catch {
        // Fall through to the original error.
      }
      const errMsg = err?.response?.data?.message || 'Failed to assign ticket. Please try again.';
      setError(errMsg);
      console.error(err);
      if (err?.response?.status === 409) {
        loadLiveData({ forceRefresh: true, source: 'poll' });
        throw err;
      }
      return false;
    }
  };

  const handleRespondReassignment = async (ticketId, action) => {
    const ticket = tickets.find(t => {
      const tId = t.ticket_ID || Number(String(t.id).replace(/\D/g, ''));
      const targetId = Number(String(ticketId).replace(/\D/g, ''));
      return tId === targetId;
    });
    const isMock = ticket ? !!ticket.isMock : false;
    if (isMock) {
      setTickets((prev) => prev.filter((t) => t.ticket_ID !== ticketId && t.id !== ticketId));
      setModal(null);
      window.alert(`Reassignment request ${action}ed successfully.`);
      return;
    }

    try {
      await respondReassignment({ ticketId, action });
      setModal(null);
      loadLiveData({ forceRefresh: true, source: 'poll' });
      if (action === 'approve') {
        try {
          const numericId = Number(String(ticketId).replace(/\D/g, ''));
          const details = await getTicketDetails(numericId, { forceRefresh: true });
          if (details) {
            setModal({ mode: 'assign', ticket: { ...(ticket || {}), ...details, ticket_ID: details.ticket_ID ?? numericId } });
          }
        } catch {
          // The list reload above still shows the ticket in its new state.
        }
      }
    } catch (err) {
      setError(`Failed to respond to reassignment request: ${err.message}`);
    }
  };

  // Resolve an incoming ticket without assigning it (CS remarks are required). Errors (e.g. the
  // Transition Matrix does not allow Open -> Closed) are re-thrown so the modal can show them.
  const handleCloseWithoutAssigning = async (ticket, remarks) => {
    const ticketId = ticket.ticket_ID || Number(String(ticket.id).replace(/\D/g, ''));
    await closeTicket(ticketId, remarks, ticket.updated_at ?? ticket.last_updated ?? ticket.lastUpdate ?? null);
    setTickets((prev) => prev.filter((t) => (t.ticket_ID || t.id) !== (ticket.ticket_ID || ticket.id)));
    loadLiveData({ forceRefresh: true, source: 'poll' });
    closeModal({ skipRelease: true });
    setCloseNotice(`Ticket ${ticket.ticket_number || ticket.id} was resolved.`);
    setTimeout(() => setCloseNotice(''), 5000);
  };

  const handleCancelTicket = async (ticket, reason) => {
    const ticketId = ticket.ticket_ID || Number(String(ticket.id).replace(/\D/g, ''));
    await cancelTicket(ticketId, reason, ticket.updated_at ?? ticket.last_updated ?? ticket.lastUpdate ?? null);
    setTickets((prev) => prev.filter((t) => (t.ticket_ID || t.id) !== (ticket.ticket_ID || ticket.id)));
    loadLiveData({ forceRefresh: true, source: 'poll' });
    closeModal({ skipRelease: true });
    setCloseNotice(`Ticket ${ticket.ticket_number || ticket.id} was cancelled.`);
    setTimeout(() => setCloseNotice(''), 5000);
  };

  return (
    <div className="space-y-6 w-full min-w-0 max-w-full">
      {closeNotice && (
        <div role="status" className="rounded-xl border border-success-border bg-success-bg px-4 py-3 text-sm font-medium text-success">
          {closeNotice}
        </div>
      )}
      <PageHeader
        title="Incoming Tickets"
        subtitle="Triage and assign new support tickets"
        actions={
          <OriginPillToggle
            value={typeFilter}
            onChange={(val) => setTypeFilter(val)}
          />
        }
      />

      {error && (
        <div className="rounded-lg bg-destructive/10 text-destructive border border-destructive/20 px-4 py-3 text-sm font-medium">
          {error}
        </div>
      )}

      {/* Tabs placed at top, matching Assign Ticket page standard */}
      <div className="flex border-b border-border gap-2 overflow-x-auto scrollbar-none shrink-0">
        <button
          type="button"
          onClick={() => { setIncomingTab('open'); setPage(1); }}
          className={`pb-3 px-4 text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-2 shrink-0 ${
            incomingTab === 'open'
              ? 'border-primary text-primary'
              : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
          }`}
        >
          <span>Open / Unassigned</span>
          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
            incomingTab === 'open' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
          }`}>
            {counts.open}
          </span>
        </button>
        <button
          type="button"
          onClick={() => { setIncomingTab('pending_assignment'); setPage(1); }}
          className={`pb-3 px-4 text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-2 shrink-0 ${
            incomingTab === 'pending_assignment'
              ? 'border-accent text-accent'
              : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
          }`}
        >
          <span>Pending Assignment</span>
          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
            incomingTab === 'pending_assignment' ? 'bg-accent/15 text-accent' : 'bg-muted text-muted-foreground'
          }`}>
            {counts.pending}
          </span>
        </button>
        <button
          type="button"
          onClick={() => { setIncomingTab('all'); setPage(1); }}
          className={`pb-3 px-4 text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-2 shrink-0 ${
            incomingTab === 'all'
              ? 'border-primary text-primary'
              : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
          }`}
        >
          <span>All Incoming</span>
          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
            incomingTab === 'all' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
          }`}>
            {counts.all}
          </span>
        </button>
      </div>

      {/* Filter toolbar */}
      <div className="w-full space-y-3 shrink-0">
        <div className="relative w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by ID, customer, keyword..."
            className="w-full rounded-lg border border-border bg-card pl-9 pr-4 py-2.5 text-sm text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2.5 w-full">
          {/* SLA Compliance Status Filter dropdown */}
          <select
            value={slaFilter}
            onChange={(e) => { setSlaFilter(e.target.value); setPage(1); }}
            className={`h-10 flex-1 min-w-[140px] rounded-lg border px-3 text-xs font-semibold outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors ${
              slaFilter === 'Breached'
                ? 'border-rose-300 bg-rose-50 text-rose-700'
                : slaFilter === 'At Risk'
                ? 'border-amber-300 bg-amber-50 text-amber-700'
                : slaFilter === 'On Track'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                : slaFilter === 'Paused'
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-border bg-card text-foreground'
            }`}
            title="Filter by SLA status"
          >
            {slaOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>

          <select
            value={departmentFilter}
            onChange={(e) => { setDepartmentFilter(e.target.value); setPage(1); }}
            className="h-10 flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors"
            title="Filter by department"
          >
            <option value="All Departments">All Departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>

          <select
            value={machineFilter}
            onChange={(e) => { setMachineFilter(e.target.value); setPage(1); }}
            className="h-10 flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors"
            title="Filter by machine"
          >
            {machines.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>

          <select
            value={category}
            onChange={(e) => { setCategory(e.target.value); setPage(1); }}
            className="h-10 flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors"
            title="Filter by category"
          >
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <select
            value={assignmentFilter}
            onChange={(e) => { setAssignmentFilter(e.target.value); setPage(1); }}
            className="h-10 flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors"
            title="Filter by assignment status"
          >
            <option value="All">All Assignments</option>
            <option value="Pending Assignment">Pending Assignment</option>
            <option value="Pending Reassign">Pending Reassign</option>
            <option value="Pending Evaluation">Pending Evaluation</option>
          </select>

          {/* Sort Control */}
          <select
            value={sortOrder}
            onChange={(e) => { setSortOrder(e.target.value); setPage(1); }}
            className="h-10 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent shrink-0 transition-colors"
            title="Sort incoming tickets queue"
          >
            <option value="default">Sort: Default</option>
            <option value="sla_urgent">Sort: SLA Urgent First</option>
            <option value="sla_due_asc">Sort: SLA Due Soonest</option>
            <option value="sla_due_desc">Sort: SLA Due Latest</option>
          </select>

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
      <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs w-full min-w-0 max-w-full">
        <Table className="min-w-[960px] w-full">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[48px]">
                <span className="sr-only">Timeline</span>
              </TableHead>
              <TableHead className="w-[140px]">Ticket ID</TableHead>
              <TableHead className="min-w-[200px]">Title</TableHead>
              <TableHead className="w-[100px]">Priority</TableHead>
              <TableHead className="w-[120px]">Category</TableHead>
              <TableHead className="w-[120px]">Status</TableHead>
              <TableHead className="w-[160px]">
                <button
                  type="button"
                  onClick={() => {
                    setSortOrder((prev) => (prev === 'sla_due_asc' ? 'sla_due_desc' : prev === 'sla_due_desc' ? 'default' : 'sla_due_asc'));
                    setPage(1);
                  }}
                  className="inline-flex items-center gap-1.5 font-semibold hover:text-foreground transition-colors cursor-pointer"
                  title="Toggle SLA due sort"
                >
                  <span>SLA Compliance</span>
                  <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              </TableHead>
              <TableHead className="w-[140px]">Date Submitted</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <DataTableSkeleton columns={8} rows={6} />
            ) : filtered.length === 0 ? (
              <DataTableEmptyState
                colSpan={8}
                message="No tickets match your search or filter criteria. Try adjusting your filters or resetting them to view the full queue."
              />
            ) : (
              paginated.map((t, idx) => {
                const isNew = t.id === newTicketId || t.ticket_ID === newTicketId;
                const rowNumericId = Number(t.ticket_ID || String(t.id || '').replace(/\D/g, ''));
                const isHighlighted = highlightTicketId != null && rowNumericId === highlightTicketId;
                const isExpanded = expandedTicketIds.has(rowNumericId);
                const timelinePanelId = `incoming-timeline-${rowNumericId}`;

                return (
                  <React.Fragment key={t.id}>
                  <TableRow
                    data-ticket-row={rowNumericId || undefined}
                    aria-current={isHighlighted ? 'true' : undefined}
                    onClick={() => handleRowAction(t)}
                    className={`cursor-pointer hover:bg-muted/50 transition-colors duration-700 ${
                      isHighlighted
                        ? 'bg-accent/10 shadow-[inset_4px_0_0_0_#2E85D8]'
                        : isNew ? 'bg-primary/5' : idx === 0 && page === 1 ? 'bg-muted/20' : ''
                    }`}
                  >
                    <TableCell className="w-[48px]">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTimeline(rowNumericId);
                        }}
                        aria-expanded={isExpanded}
                        aria-controls={timelinePanelId}
                        aria-label={`${isExpanded ? 'Hide' : 'Show'} timeline for ${t.id}`}
                        title={isExpanded ? 'Hide timeline' : 'Show timeline'}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
                      >
                        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>
                    </TableCell>
                    <TableCell className="font-semibold text-primary whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5">
                          <span>{t.id}</span>
                          {isNew && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                              New
                            </span>
                          )}
                        </div>
                        {t.is_reopened && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border border-accent/30 bg-accent/10 text-accent w-fit"
                            data-testid="reopened-badge"
                            title={t.reopen_reason ? `Reopen reason: ${t.reopen_reason}` : undefined}
                          >
                            <RotateCcw className="w-3 h-3 shrink-0" />
                            <span>{t.reopen_count > 1 ? `Reopened ×${t.reopen_count}` : 'Reopened'}</span>
                          </span>
                        )}
                        {t.reassignmentRequested && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-warning/15 text-warning w-fit">
                            Pending Reassignment
                          </span>
                        )}
                        {/* Spec 0051 (AC-15): routed to a department, no manager has acted yet. */}
                        {t.waiting_on_department && (
                          <span className="text-[10px] font-semibold px-1 py-0.5 rounded border border-primary/20 bg-primary/5 text-primary w-fit" data-testid="waiting-on-department">
                            Waiting on {t.waiting_on_department}
                          </span>
                        )}
                        {t.triage_lock && Number(t.triage_lock.emp_id) !== currentEmpId && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-900 w-fit"
                            data-testid="triage-lock-badge"
                          >
                            <Lock className="w-3 h-3 shrink-0" />
                            <span>In review by {t.triage_lock.name}</span>
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-medium text-foreground max-w-[18rem]">
                      <div className="flex flex-col gap-1">
                        <span className="truncate">{t.title}</span>
                        <ExpiredAtOpenBadge ticket={t} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <PriorityBadge priority={t.priority || 'Medium'} color={t.priority_color} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {t.category}
                    </TableCell>
                    <TableCell>
                      {t.reopened_awaiting_cs ? (
                        <Badge variant={getStatusBadgeVariant('Reopened')}>Reopened</Badge>
                      ) : t.custom_status ? (
                        <TicketStatusBadge ticket={t} />
                      ) : (
                        <Badge variant={getStatusBadgeVariant(getDisplayStatus(t))}>
                          {getDisplayStatus(t) === 'Reopen' ? 'Reopened' : getDisplayStatus(t)}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <SlaStatusBadge ticket={t} showDueDate={false} />
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {formatDisplayDate(t.date || t.created_at)}
                    </TableCell>
                  </TableRow>
                  {isExpanded && (
                    <TableRow className="bg-page hover:bg-page">
                      <TableCell colSpan={8} className="p-0">
                        <div id={timelinePanelId} className="p-4 space-y-3">
                          {t.is_reopened && (
                            <div className="rounded-lg border border-accent/30 bg-accent/5 p-3 text-xs text-foreground">
                              <div className="flex items-center gap-1.5 font-semibold">
                                <RotateCcw className="w-3.5 h-3.5 text-accent" />
                                <span>
                                  Reopened{t.reopen_count > 1 ? ` ${t.reopen_count} times` : ''}
                                  {t.reopened_at ? ` · ${formatDisplayDate(t.reopened_at)}` : ''}
                                </span>
                              </div>
                              {t.reopen_reason && (
                                <p className="mt-1 text-muted-foreground break-words">Reason: {t.reopen_reason}</p>
                              )}
                            </div>
                          )}
                          <TicketActivityTimeline ticketId={rowNumericId} pageSize={8} />
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                  </React.Fragment>
                );
              })
            )}
          </TableBody>
        </Table>

        {!loading && filtered.length > 0 && (
          <div className="px-4 py-3 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-xs text-muted-foreground">
              Showing {(page - 1) * ITEMS_PER_PAGE + 1} -{' '}
              {Math.min(page * ITEMS_PER_PAGE, totalCount)} of {totalCount} tickets
            </div>
            <Pagination
              totalItems={totalCount}
              itemsPerPage={ITEMS_PER_PAGE}
              currentPage={page}
              onPageChange={(p) => setPage(p)}
            />
          </div>
        )}
      </div>

      {/* Modals */}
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
          employees={employees}
          readOnly={Boolean(modal.readOnly)}
          triageLockNotice={modal.triageLockNotice || ''}
          onClose={() => closeModal()}
          onEdit={() => openTicketForTriage(modal.ticket, modal.ticket)}
          onStatusUpdate={async (updatedFields) => {
            setModal((prev) => prev ? { ...prev, ticket: { ...prev.ticket, ...updatedFields } } : null);

            setTickets((prev) => prev.map((t) => (
              (t.id === (updatedFields.id || modal.ticket.id) || t.ticket_ID === (updatedFields.ticket_ID || modal.ticket.ticket_ID)) ? { ...t, ...updatedFields } : t
            )));
            setModal((prev) => (prev ? { ...prev, ticket: { ...prev.ticket, ...updatedFields } } : null));

            // If the status is 'On Hold', resumed, or classification was updated,
            // the dedicated endpoint (POST /hold, POST /resume, or PATCH /classification) was already executed directly in TicketSummary.
            if (updatedFields.status === 'On Hold' || updatedFields.status === 'Escalated' || updatedFields.hold_reason !== undefined || updatedFields.category || updatedFields.priority) {
              loadLiveData({ forceRefresh: true, source: 'poll' });
              return;
            }

            try {
              const numericId = modal.ticket.ticket_ID || Number(String(updatedFields.id || modal.ticket.id).replace(/\D/g, ''));
              
              if (updatedFields.reassignmentStatus) {
                // TicketSummary's decision card already called reassign-respond.
                if (!updatedFields.reassignmentHandled) await respondReassignment({
                  ticketId: numericId,
                  action: updatedFields.reassignmentStatus === 'Approved' ? 'approve' : 'deny',
                  reason: updatedFields.reassignmentDenyReason ?? '',
                });
              } else {
                const statusMap = {
                  'Open': 1,
                  'In Progress': 2,
                  'Resolved': 3,
                  'Closed': 4,
                  'Escalated': 5,
                  'Pending Evaluation': 6,
                  'Pending': 7,
                  'Reopened': 8,
                  'Reopen': 8,
                  'Pending Assignment': 9,
                };
                
                await updateTicket({
                  ticketId: numericId,
                  statusId: statusMap[updatedFields.status] ?? 2,
                  assignedByEmail: user?.email,
                  proof_rejected: updatedFields.proofRejected ?? false,
                  rejection_reason: updatedFields.rejectionReason ?? null,
                });
              }
            } catch (err) {
              console.error('Failed to update ticket status on backend:', err);
            }
          }}
          onRespondReassignment={handleRespondReassignment}
        />
      )}

      {!modalLoading && modal?.mode === 'assign' && (
        <AssignModal
          ticket={modal.ticket}
          employees={employees.filter(e => e.id !== modal.ticket?.requested_by)}
          departments={departments}
          priorityOptions={priorityOptions}
          onClose={() => closeModal()}
          onSave={handleSave}
          onCloseTicket={handleCloseWithoutAssigning}
          onCancelTicket={handleCancelTicket}
          onHeld={(heldTicket) => {
            const targetId = heldTicket.ticket_ID || Number(String(heldTicket.id || '').replace(/\D/g, ''));
            setTickets((prev) =>
              prev.map((t) => {
                const rowId = t.ticket_ID || Number(String(t.id || '').replace(/\D/g, ''));
                return rowId === targetId ? { ...t, ...heldTicket, status: 'On Hold', triage_lock: null } : t;
              })
            );
            loadLiveData({ forceRefresh: true, source: 'poll' });
            closeModal({ skipRelease: true });
            setCloseNotice(`Ticket ${heldTicket.ticket_number || heldTicket.id} was placed on hold.`);
            setTimeout(() => setCloseNotice(''), 5000);
          }}
          onRouted={() => {
            activeTriageLockIdRef.current = null;
            loadLiveData({ forceRefresh: true, source: 'poll' });
          }}
          onEscalated={(escalatedTicket, meta) => {
            const targetId = escalatedTicket.ticket_ID || Number(String(escalatedTicket.id || '').replace(/\D/g, ''));
            setTickets((prev) =>
              prev.map((t) => {
                const rowId = t.ticket_ID || Number(String(t.id || '').replace(/\D/g, ''));
                return rowId === targetId ? { ...t, ...escalatedTicket, status: 'Escalated', triage_lock: null } : t;
              })
            );
            loadLiveData({ forceRefresh: true, source: 'poll' });
            closeModal({ skipRelease: true });
            setCloseNotice(`Ticket ${escalatedTicket.ticket_number || escalatedTicket.id} escalated to ${meta?.recipientText || 'the team lead'}.`);
            setTimeout(() => setCloseNotice(''), 5000);
          }}
        />
      )}
    </div>
  );
}