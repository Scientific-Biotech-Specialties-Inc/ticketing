import React, { useEffect, useMemo, useState, useCallback } from 'react';
import TicketStatusBadge from '@/components/TicketStatusBadge';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Filter, Plus, Search, Inbox, AlertTriangle, XCircle, UserPlus, RotateCcw } from 'lucide-react';
import TicketModal from '@/components/TicketModal';
import TicketDraftsPanel from '@/components/TicketDraftsPanel';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import { AssignModal } from '@/components/CSModals';
import { useAuth } from '@/context/AuthContext';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import {
  createInternalTicket,
  getInternalTickets,
  getCachedTicketFormOptions,
  getTicketFormOptions,
  getTicketDetails,
  getTicketDrafts,
  deleteTicketDraft,
  updateTicket,
  getAssignableEmployees,
  getDepartments,
  acceptTicket,
  assignTicketToEmployees,
  reopenTicket,
} from '@/services/ticketService';
import { statusColors } from '@/constants/employeeTickets';
import { getMaxOpenTicketsLimit, OPEN_STATUS_SET } from '@/data/ticketLimitConfig';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { DepartmentQueuePanel, useDepartmentQueue } from '@/components/DepartmentQueueTab';
import Pagination from '@/components/Pagination';

const STATUSES = ['Open', 'Pending Assignment', 'In Progress', 'Pending', 'Resolved', 'Closed', 'Discarded', 'On Hold'];
const HISTORY_STATUSES = ['Resolved', 'Closed'];

const formatDate = (value) => {
  if (!value) return '-';
  let dateStr = String(value);
  if (typeof value === 'string' && !value.includes('T') && !value.includes('Z')) {
    dateStr = value.replace(' ', 'T') + 'Z';
  }
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: '2-digit', year: 'numeric' }).format(new Date(dateStr));
};

const statusClass = (s) => statusColors[s] ?? (s?.includes('Discarded') ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-700');

export default function EmployeeMyTickets({ roleContext }) {
  const { user } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const [tickets, setTickets] = useState([]);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [confirmCreated, setConfirmCreated] = useState(null);
  const [confirmDiscard, setConfirmDiscard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [modalLoading, setModalLoading] = useState(false);
  useLockBodyScroll(Boolean(confirmCreated || modalLoading));
  const [loadingText, setLoadingText] = useState('Loading...');
  const [error, setError] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingDraft, setEditingDraft] = useState(null);
  const [activeTab, setActiveTab] = useState(
    location.state?.tab === 'drafts' || searchParams.get('tab') === 'drafts' ? 'drafts' : 'tickets'
  );
  const [drafts, setDrafts] = useState([]);
  const [loadingDrafts, setLoadingDrafts] = useState(false);
  const [draftsSupported, setDraftsSupported] = useState(true);
  const draftsForbiddenRef = React.useRef(false);
  const [formOptions, setFormOptions] = useState(() => getCachedTicketFormOptions() || {});
  const isHistory = false;

  const isCsRole = useMemo(() => {
    const role = String(user?.role || roleContext || '').toLowerCase();
    return role.includes('cs') || role.includes('customer service') || role.includes('coordinator');
  }, [user?.role, roleContext]);

  // CS delegation state
  const [csAssignTicket, setCsAssignTicket] = useState(null);
  const [csEmployees, setCsEmployees] = useState([]);
  const [csDepartments, setCsDepartments] = useState([]);
  const [csPriorityOptions] = useState(['Low', 'Medium', 'High', 'Critical']);

  const loadDrafts = useCallback(async () => {
    if (draftsForbiddenRef.current) return;
    setLoadingDrafts(true);
    try {
      const list = await getTicketDrafts();
      setDrafts(list || []);
    } catch (err) {
      if (err?.response?.status === 403) {
        draftsForbiddenRef.current = true;
        setDraftsSupported(false);
        setDrafts([]);
        setActiveTab((prev) => (prev === 'drafts' ? 'tickets' : prev));
        return;
      }
      console.warn('Failed to load ticket drafts:', err);
    } finally {
      setLoadingDrafts(false);
    }
  }, []);

  useEffect(() => {
    loadDrafts();
    getTicketFormOptions({ forceRefresh: false })
      .then((opts) => {
        if (opts) setFormOptions(opts);
      })
      .catch(() => {});
  }, [loadDrafts]);

  useEffect(() => {
    const targetTab = location.state?.tab || searchParams.get('tab');
    if (targetTab) {
      setActiveTab(targetTab);
      if (targetTab === 'drafts') {
        loadDrafts();
      }
    }
  }, [location.state?.tab, location.state?.draftSavedAt, searchParams, loadDrafts]);

  const handleEditDraft = (draft) => {
    setEditingDraft(draft);
    setIsModalOpen(true);
  };

  const handleDeleteDraft = async (draft) => {
    if (!draft?.id) return;
    try {
      await deleteTicketDraft(draft.id);
      setDrafts((prev) => prev.filter((d) => d.id !== draft.id));
    } catch (err) {
      console.error('Failed to delete draft:', err);
      window.alert(err?.response?.data?.message || 'Failed to delete draft.');
    }
  };

  const getEquipmentName = (machineId) => {
    if (!machineId) return '—';
    const eqOpts = formOptions?.equipment_options || [];
    const found = eqOpts.find((o) => String(o.value) === String(machineId));
    if (found) return found.label;
    const mach = (formOptions?.machines || []).find((m) => String(m.machine_ID) === String(machineId));
    if (mach) return `${mach.machine_name} - ${mach.serial_number}`;
    return `Equipment #${machineId}`;
  };

  const getCategoryName = (catId) => {
    if (!catId) return '—';
    const catOpts = formOptions?.category_options || [];
    const found = catOpts.find((o) => String(o.value) === String(catId));
    if (found) return found.label;
    const cat = (formOptions?.problem_categories || []).find((c) => String(c.problem_category_ID) === String(catId));
    if (cat) return cat.category_name;
    return `Category #${catId}`;
  };

  const [filters, setFilters] = useState({
    status: '',
    category: '',
    priority: '',
    dateFrom: '',
    dateTo: '',
    search: '',
  });


  const loadTickets = useCallback(async ({ forceRefresh = false, source = 'manual' } = {}) => {
    // Realtime ticks (websocket/poll) refresh silently instead of flashing the skeleton.
    if (source !== 'websocket' && source !== 'poll') setLoading(true);
    setError('');
    try {
      const apiTickets = await getInternalTickets();
      const mapped = (apiTickets || []).map(t => ({
        ...t,
        date_created: t.date || t.created_at,
        last_updated: t.lastUpdate || t.updated_at,
        is_internal: true,
        ticket_type: 'Internal',
        can_discard: t.status === 'Open' && !t.assigned_to,
      }));
      setTickets(mapped);
    } catch (err) {
      setError('Failed to load tickets. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTickets({ forceRefresh: false });
  }, [loadTickets]);

  // Prefetch employees & departments for CS delegation
  useEffect(() => {
    if (!isCsRole) return;
    Promise.all([
      getAssignableEmployees({ forceRefresh: false }).catch(() => []),
      getDepartments({ forceRefresh: false }).catch(() => []),
    ]).then(([emps, deps]) => {
      setCsEmployees(
        (emps || []).map((row) => ({
          id: Number(row.id ?? row.emp_id),
          name: row.name || `${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email,
          status: row.is_active ? 'active' : 'inactive',
          department: row.department?.trim() || 'Unassigned',
        }))
      );
      const allowedDepts = ['Customer Service', 'IT', 'Service'];
      setCsDepartments((deps || []).filter(d => allowedDepts.includes(d.name)).map(d => d.name));
    });
  }, [isCsRole]);

  useEffect(() => {
    if (location.state?.openCreateModal) {
      setIsModalOpen(true);
      window.history.replaceState({}, document.title);
    }
  }, [location.state]);

  useRealtimeRefresh({
    refresh: loadTickets,
    channels: [{ name: 'ticket-updates', event: 'ticket.changed' }],
    intervalMs: 30000,
  });

  const categories = useMemo(() => {
    const unique = new Set(tickets.map((ticket) => ticket.category).filter(Boolean));
    return Array.from(unique).sort();
  }, [tickets]);

  const visibleTickets = useMemo(() => {
    return tickets.filter((ticket) => {
      const normalizedStatus = ticket.status === 'Discarded by Customer' ? 'Discarded' : ticket.status;
      if (isHistory && !HISTORY_STATUSES.includes(ticket.status)) return false;
      if (filters.status && normalizedStatus !== filters.status) return false;
      if (filters.category && ticket.category !== filters.category) return false;
      if (filters.priority) {
        const ticketPriority = (typeof ticket.priority === 'object' ? ticket.priority?.priority_name : ticket.priority) || ticket.priority_name || '';
        if (String(ticketPriority).toLowerCase() !== filters.priority.toLowerCase()) return false;
      }
      if (filters.dateFrom) {
        const ticketDateStr = ticket.date_created || ticket.created_at || ticket.date;
        if (ticketDateStr) {
          const d = new Date(ticketDateStr);
          const start = new Date(`${filters.dateFrom}T00:00:00`);
          const end = new Date(`${filters.dateFrom}T23:59:59.999`);
          if (d < start || d > end) return false;
        }
      } else if (filters.dateTo) {
        if (new Date(ticket.date_created) > new Date(`${filters.dateTo}T23:59:59`)) return false;
      }

      const search = filters.search.trim().toLowerCase();
      if (!search) return true;
      return (
        ticket.id?.toLowerCase().includes(search) ||
        ticket.title?.toLowerCase().includes(search) ||
        ticket.description?.toLowerCase().includes(search)
      );
    });
  }, [filters, isHistory, tickets]);

  const [page, setPage] = useState(1);
  const itemsPerPage = 10;

  useEffect(() => {
    setPage(1);
  }, [filters, isHistory]);

  const paginatedTickets = useMemo(() => {
    const start = (page - 1) * itemsPerPage;
    return visibleTickets.slice(start, start + itemsPerPage);
  }, [visibleTickets, page, itemsPerPage]);

  const updateFilter = (key, value) => {
    setFilters((current) => ({ ...current, [key]: value }));
  };

  const hasActiveFilters = Boolean(
    filters.search.trim() ||
    filters.status ||
    filters.category ||
    filters.priority ||
    filters.dateFrom ||
    filters.dateTo
  );

  const resetFilters = () => {
    setFilters({
      status: '',
      category: '',
      priority: '',
      dateFrom: '',
      dateTo: '',
      search: '',
    });
  };

  const currentEmployeeId = user?.id ?? user?.emp_id;

  const openInternalTicketsCount = useMemo(() => {
    return (tickets || []).filter((t) => {
      const isInternal = t.is_internal === true || t.ticket_type === 'Internal';
      const matchesEmp = !currentEmployeeId ||
        String(t.requested_by) === String(currentEmployeeId) ||
        String(t.created_by) === String(currentEmployeeId) ||
        (!t.requested_by && !t.created_by);
      return isInternal && matchesEmp && OPEN_STATUS_SET.includes(t.status);
    }).length;
  }, [tickets, currentEmployeeId]);

  const handleCreateTicket = async (payload) => {
    // TS096: Enforce max open internal tickets limit for Employee-as-Requestor
    const limitConfig = getMaxOpenTicketsLimit();
    if (!limitConfig.isUnlimited && openInternalTicketsCount >= limitConfig.limit) {
      throw new Error(`You've reached the maximum number of open tickets (${limitConfig.limit}). Resolve or close an existing ticket before submitting another.`);
    }

    setLoadingText('Submitting internal ticket...');
    setModalLoading(true);

    try {
      const options = getCachedTicketFormOptions() || await getTicketFormOptions();
      const category = options.category_options?.find((item) => String(item.value) === String(payload.problem_category_ID))?.label || 'General';
      const equipment = payload.equipment_name
        || options.equipment_options?.find((item) => String(item.value) === String(payload.machine_ID))?.label
        || 'Unspecified equipment';
      const response = await createInternalTicket(payload);
      const createdTicket = response.ticket || {};
      const numericTicketId = createdTicket.ticket_ID || Number(String(response.id || '').replace(/\D/g, ''));
      const now = new Date().toISOString();
      const createdAt = createdTicket.created_at || now;
      const updatedAt = createdTicket.updated_at || createdAt;
      const ticketRef = createdTicket.ticket_number || response.ticket_number || response.dashboard_ticket?.ticket_number || response.id || `TKT-${String(numericTicketId).padStart(4, '0')}`;

      const newTicket = {
        id: ticketRef,
        ticket_ID: numericTicketId,
        isMock: false,
        title: createdTicket.title || payload.title,
        category,
        equipment,
        status: 'Open',
        description: createdTicket.description || payload.description,
        date_created: createdAt,
        last_updated: updatedAt,
        date: createdAt,
        lastUpdate: updatedAt,
        attachments: response.attachments || [],
        is_internal: true,
        ticket_type: 'Internal',
        type: 'Internal',
        can_discard: true,
        requested_by: user?.id ?? user?.emp_id,
        // The assign window opens on this object, before the list reloads, and shows who raised the ticket.
        customer: user?.name || [user?.first_name, user?.last_name].filter(Boolean).join(' '),
        customer_email: user?.email || null,
        branch: user?.branch || null,
      };

      setTickets((prev) => [
        newTicket,
        ...prev.filter((ticket) => ticket.id !== newTicket.id && ticket.ticket_ID !== numericTicketId),
      ]);
      setIsModalOpen(false);

      if (isCsRole) {
        setCsAssignTicket(newTicket);
      } else {
        setConfirmCreated(newTicket);
      }
    } catch (err) {
      console.error('Failed to create internal ticket:', err);
      throw err;
    } finally {
      setModalLoading(false);
    }
  };

  const handleCsAssignSave = async (updated) => {
    const priorityMap = { Low: 1, Medium: 2, High: 3, Critical: 4 };
    try {
      const rawId = updated.ticket_ID || updated.id;
      const numericId = Number(String(rawId).replace(/\D/g, ''));
      await assignTicketToEmployees({
        ticketId: numericId,
        employeeIds: updated.assigned,
        assignedByEmail: user?.email,
        priorityId: priorityMap[updated.priority] ?? 1,
      });
      setCsAssignTicket(null);
      setTickets((prev) =>
        prev.map((t) =>
          t.id === updated.id || t.ticket_ID === numericId
            ? {
                ...t,
                status: 'Assigned',
                assigned_to: Array.isArray(updated.assigned) ? updated.assigned[0] : updated.assigned,
                assigned: updated.assigned,
                priority: updated.priority || t.priority,
              }
            : t
        )
      );
      loadTickets({ forceRefresh: true });
      setConfirmCreated({
        ...updated,
        assignedSuccess: true,
      });
      return true;
    } catch (err) {
      // AssignModal shows the reason inline.
      console.error('Failed to assign ticket:', err);
      throw err;
    }
  };

  const handleConfirmDiscard = async () => {
    if (!confirmDiscard) return;

    setLoadingText('Cancelling ticket...');
    setModalLoading(true);
    try {
      const ticketId = confirmDiscard.ticket_ID || parseInt(String(confirmDiscard.id || '').replace(/\D/g, ''), 10);
      await updateTicket({
        ticketId: ticketId,
        statusId: 9, // Discarded
      });
      setConfirmDiscard(null);
      setSelectedTicket(null);
      window.alert('Ticket cancelled successfully.');
      loadTickets({ forceRefresh: true });
    } catch (err) {
      console.error('Failed to cancel ticket.', err);
      window.alert(err?.response?.data?.message || 'Failed to cancel ticket.');
    } finally {
      setModalLoading(false);
    }
  };

  const handleViewTicket = async (t) => {
    setLoadingText('Loading ticket details...');
    setModalLoading(true);
    try {
      const ticketId = t.ticket_ID || parseInt(String(t.id || '').replace(/\D/g, ''), 10);
      const fullTicket = await getTicketDetails(ticketId);
      setSelectedTicket({
        ...t,
        ...fullTicket,
        id: fullTicket.id || t.id || `TKT-${String(ticketId).padStart(4, '0')}`,
        status: fullTicket.status || t.status,
        description: fullTicket.description || t.description || '',
        resolved_at: fullTicket.resolved_at || t.resolved_at || null,
        closed_at: fullTicket.closed_at || t.closed_at || null,
        proofAttachments: fullTicket.proofAttachments || [],
        proofFiles: fullTicket.proofFiles || [],
        attachments: fullTicket.attachments || fullTicket.ticket_attachments || t.attachments || [],
        can_discard: (fullTicket.status || t.status) === 'Open' && !fullTicket.assigned_to,
      });
    } catch (err) {
      console.warn('Could not load full ticket details, using row data:', err);
      setSelectedTicket({
        ...t,
        can_discard: t.status === 'Open' && !t.assigned_to,
      });
    } finally {
      setModalLoading(false);
    }
  };

  const handleResolveTicket = async (ticketId) => {
    setLoadingText('Resolving ticket...');
    setModalLoading(true);
    try {
      const numericId = Number(String(ticketId).replace(/\D/g, ''));
      await updateTicket({
        ticketId: numericId,
        statusId: 3, // Resolved
      });
      setSelectedTicket(null);
      window.alert('Ticket resolved successfully.');
      loadTickets({ forceRefresh: true });
    } catch (err) {
      console.error('Failed to resolve ticket:', err);
      window.alert(err?.response?.data?.message || 'Failed to resolve ticket.');
    } finally {
      setModalLoading(false);
    }
  };

  const handleCloseTicket = async (ticketId) => {
    setLoadingText('Closing ticket...');
    setModalLoading(true);
    try {
      const numericId = Number(String(ticketId).replace(/\D/g, ''));
      await updateTicket({
        ticketId: numericId,
        statusId: 4, // Closed
      });
      setSelectedTicket(null);
      window.alert('Ticket closed successfully.');
      loadTickets({ forceRefresh: true });
    } catch (err) {
      console.error('Failed to close ticket:', err);
      window.alert(err?.response?.data?.message || 'Failed to close ticket.');
    } finally {
      setModalLoading(false);
    }
  };

  // CS raising their own ticket is sent straight to the assign window. If that window was closed
  // before assigning, the ticket stays unassigned and this is the way back to it (the CS lead has
  // no Incoming page to assign it from).
  const canAssignOwnTicket = (ticket) => {
    if (!isCsRole || !ticket) return false;
    const status = String(ticket.status || '').toLowerCase();
    if (['resolved', 'closed', 'discarded', 'cancelled', 'canceled'].includes(status)) return false;
    const hasAssignee = Boolean(ticket.assigned_to)
      || (Array.isArray(ticket.assigned) && ticket.assigned.length > 0)
      || (Array.isArray(ticket.assignees) && ticket.assignees.length > 0);
    return !hasAssignee;
  };

  const openAssignForOwnTicket = (ticket) => {
    setSelectedTicket(null);
    // fromMyTickets: closing this window again just closes it (no "Ticket Submitted" confirmation).
    setCsAssignTicket({ ...ticket, assigned: [], fromMyTickets: true });
  };

  const handleReopenTicket = async (ticketId, reason) => {
    // A failure is thrown back to the reopen dialog, which shows it on the reason field.
    const source = selectedTicket;
    const result = await reopenTicket(ticketId, reason);
    loadTickets({ forceRefresh: true, source: 'poll' });

    if (!isCsRole || !source) return;

    // CS assigns the ticket again, starting from who and what it had before it was reopened.
    const previousIds = Array.isArray(source.assigned) ? source.assigned : [];
    const fallbackId = result?.previous_assigned_to;
    setSelectedTicket(null);
    setCsAssignTicket({
      ...source,
      status: 'In Progress',
      assigned: previousIds.length > 0 ? previousIds : (fallbackId ? [Number(fallbackId)] : []),
      reassignmentStatus: 'Approved',
      reopened: true,
      // Reopening changed the ticket, so the old timestamps would be rejected as a stale edit.
      updated_at: null,
      last_updated: null,
      lastUpdate: null,
    });
  };

  // Spec 0051 (AC-6): a manager of any department that accepts routed tickets gets a Department queue.
  const departmentQueue = useDepartmentQueue();
  const [myTicketsView, setMyTicketsView] = useState('all');
  const showDrafts = draftsSupported && activeTab === 'drafts';

  return (
    <div className="flex flex-col gap-6 font-sans text-dark-slate">
      <PageHeader
        title="My Tickets"
        subtitle="Track and manage your submitted support tickets."
        actions={
          <Button
            onClick={() => { setEditingDraft(null); setIsModalOpen(true); }}
            icon={<Plus className="h-4 w-4" />}
          >
            Create Ticket
          </Button>
        }
      />

      <div className="flex border-b border-gray-200 gap-2">
        <button
          type="button"
          onClick={() => { setMyTicketsView('all'); setActiveTab('tickets'); setSearchParams({}); }}
          className={`pb-3 px-4 text-sm font-bold transition-all border-b-2 -mb-px flex items-center gap-2 cursor-pointer ${
            (myTicketsView === 'department' && departmentQueue.available) || activeTab === 'drafts' ? 'border-transparent text-muted-slate hover:text-dark-slate' : 'border-brand-primary text-brand-primary'
          }`}
        >
          All Tickets
          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-primary/10 text-brand-primary">
            {visibleTickets.length}
          </span>
        </button>
        {departmentQueue.available && (
          <button
            type="button"
            onClick={() => { setMyTicketsView('department'); setActiveTab('tickets'); }}
            data-testid="my-tickets-department-queue"
            className={`pb-3 px-4 text-sm font-bold transition-all border-b-2 -mb-px flex items-center gap-2 cursor-pointer ${
              myTicketsView === 'department' && !showDrafts ? 'border-brand-primary text-brand-primary' : 'border-transparent text-muted-slate hover:text-dark-slate'
            }`}
          >
            Department Queue
            <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-primary/10 text-brand-primary">
              {departmentQueue.tickets.length}
            </span>
          </button>
        )}
        {draftsSupported && (
          <button
            type="button"
            onClick={() => {
              setActiveTab('drafts');
              setMyTicketsView('all');
              setSearchParams({ tab: 'drafts' });
              loadDrafts();
            }}
            className={`pb-3 px-4 text-sm font-bold transition-all border-b-2 -mb-px flex items-center gap-2 cursor-pointer ${
              activeTab === 'drafts'
                ? 'border-brand-primary text-brand-primary'
                : 'border-transparent text-muted-slate hover:text-dark-slate'
            }`}
          >
            My Drafts
            <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
              activeTab === 'drafts' ? 'bg-amber-100 text-amber-800' : 'bg-page text-muted-slate'
            }`}>
              {drafts.length}
            </span>
          </button>
        )}
      </div>

      {showDrafts && (
        <TicketDraftsPanel
          drafts={drafts}
          loading={loadingDrafts}
          getEquipment={(draft) => draft.equipment_name || getEquipmentName(draft.machine_ID)}
          getCategory={(draft) => getCategoryName(draft.problem_category_ID)}
          formatDate={formatDate}
          onContinue={handleEditDraft}
          onDelete={handleDeleteDraft}
        />
      )}

      {!showDrafts && myTicketsView === 'department' && departmentQueue.available && <DepartmentQueuePanel queue={departmentQueue} />}

      {!showDrafts && (myTicketsView !== 'department' || !departmentQueue.available) && (

        <>
          {/* Filter toolbar: Search bar in the same row as dropdown filters */}
          <div className="flex flex-col lg:flex-row items-center gap-2.5 w-full shrink-0">
            <div className="relative flex-1 w-full min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-slate" />
              <input
                type="search"
                placeholder="Search ID, title, or description..."
                value={filters.search}
                onChange={(event) => updateFilter('search', event.target.value)}
                className="w-full rounded-xl border border-gray-200 bg-surface pl-9 pr-4 py-2 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent placeholder:text-muted-slate/60 h-10"
              />
            </div>
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 w-full lg:w-auto shrink-0">
              <select
                value={filters.status}
                onChange={(event) => updateFilter('status', event.target.value)}
                className="h-10 flex-1 sm:flex-initial min-w-[130px] rounded-xl border border-gray-200 bg-surface px-3 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer"
              >
                <option value="">All Statuses</option>
                {STATUSES.map((status) => (
                  <option key={status} value={status}>{status}</option>
                ))}
              </select>
              <select
                value={filters.category}
                onChange={(event) => updateFilter('category', event.target.value)}
                className="h-10 flex-1 sm:flex-initial min-w-[130px] rounded-xl border border-gray-200 bg-surface px-3 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer"
              >
                <option value="">All Categories</option>
                {categories.map((category) => (
                  <option key={category} value={category}>{category}</option>
                ))}
              </select>
              <select
                value={filters.priority}
                onChange={(event) => updateFilter('priority', event.target.value)}
                className="h-10 flex-1 sm:flex-initial min-w-[130px] rounded-xl border border-gray-200 bg-surface px-3 text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer"
              >
                <option value="">All Priorities</option>
                {['Low', 'Medium', 'High', 'Critical'].map((priority) => (
                  <option key={priority} value={priority}>{priority}</option>
                ))}
              </select>
              <div className="relative flex-1 sm:flex-initial">
                <input
                  type="date"
                  aria-label="Filter by date"
                  value={filters.dateFrom}
                  onChange={(event) => {
                    const v = event.target.value;
                    setFilters((c) => ({ ...c, dateFrom: v, dateTo: v }));
                  }}
                  className={`h-10 w-full sm:w-auto min-w-[130px] rounded-xl border border-gray-200 bg-surface px-3 ${filters.dateFrom ? 'pr-9' : ''} text-sm text-dark-slate outline-none focus:border-transparent focus:ring-2 focus:ring-brand-accent cursor-pointer`}
                />
                {filters.dateFrom && (
                  <button
                    type="button"
                    onClick={() => setFilters((c) => ({ ...c, dateFrom: '', dateTo: '' }))}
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

          {error && <p className="text-sm text-red-600">{error}</p>}

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-surface shadow-xs">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[120px]">ID</TableHead>
                  <TableHead className="min-w-[240px]">Title</TableHead>
                  <TableHead className="w-[160px]">Category</TableHead>
                  <TableHead className="w-[140px]">Status</TableHead>
                  <TableHead className="w-[140px]">Date Created</TableHead>
                  <TableHead className="w-[140px]">Last Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleTickets.length === 0 && loading && (
                  <DataTableSkeleton columns={6} rows={4} />
                )}
                {visibleTickets.length === 0 && !loading && (
                  <DataTableEmptyState
                    colSpan={6}
                    icon={Inbox}
                    title="No tickets found"
                    description="No tickets match the current filters."
                  />
                )}
                {paginatedTickets.map((ticket) => (
                  <TableRow
                    key={ticket.id}
                    onClick={() => handleViewTicket(ticket)}
                    className="cursor-pointer hover:bg-muted/50 transition-colors"
                  >
                    <TableCell className="font-semibold text-brand-primary whitespace-nowrap">
                      {ticket.id}
                    </TableCell>
                    <TableCell className="max-w-[280px]">
                      <p className="font-medium text-dark-slate line-clamp-2">{ticket.title}</p>
                    </TableCell>
                    <TableCell className="text-muted-slate text-sm truncate">
                      {ticket.category}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <TicketStatusBadge ticket={ticket} />
                        {(() => {
                          const rawSla = ticket.sla_status || ticket.slaStatus || (ticket.sla_breached ? 'Breached' : null);
                          const normalized = rawSla ? String(rawSla).toLowerCase().replace(/[\s_-]+/g, '') : '';
                          if (normalized === 'breached' || normalized === 'violated') {
                            return (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                <AlertTriangle className="h-2.5 w-2.5 text-rose-600 shrink-0" />
                                <span>Breached</span>
                              </span>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-slate text-xs whitespace-nowrap">
                      {formatDate(ticket.date_created)}
                    </TableCell>
                    <TableCell className="text-muted-slate text-xs whitespace-nowrap">
                      {formatDate(ticket.last_updated)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!loading && visibleTickets.length > 0 && (
              <div className="px-4 py-3 border-t border-slate-200 bg-surface flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-slate">
                <span>
                  Showing {(page - 1) * itemsPerPage + 1} to{' '}
                  {Math.min(page * itemsPerPage, visibleTickets.length)} of {visibleTickets.length} tickets
                </span>
                <Pagination
                  totalItems={visibleTickets.length}
                  itemsPerPage={itemsPerPage}
                  currentPage={page}
                  onPageChange={setPage}
                />
              </div>
            )}
          </div>
        </>
      )}

      <TicketModal
        departmentFromCategory
        freeTextEquipment
        confirmBeforeSubmit
        isOpen={isModalOpen}
        allowDrafts={draftsSupported}
        initialDraft={editingDraft}
        onClose={() => { setIsModalOpen(false); setEditingDraft(null); }}
        onSubmit={async (payload) => {
          await handleCreateTicket(payload);
          // The modal deletes the submitted draft on the server.
          setDrafts((prev) => prev.filter((d) => d.id !== payload.draftId));
          setEditingDraft(null);
          setActiveTab('tickets');
          setSearchParams({});
        }}
        openTicketsCount={openInternalTicketsCount}
      />

      {/* Ticket Detail Summary Modal */}
      {selectedTicket && (
        <CustomerTicketDetailModal
          ticket={selectedTicket}
          onClose={() => setSelectedTicket(null)}
          onDiscard={(ticket) => setConfirmDiscard(ticket)}
          onReopen={(ticketId, reason) => handleReopenTicket(ticketId, reason)}
          onResolve={(ticketId) => handleResolveTicket(ticketId)}
          extraActions={canAssignOwnTicket(selectedTicket) ? (
            <button
              type="button"
              onClick={() => openAssignForOwnTicket(selectedTicket)}
              data-testid="my-ticket-assign"
              className="h-9 px-4 rounded-lg bg-[#252578] hover:bg-[#1a1a5c] text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-xs"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Assign Employee</span>
            </button>
          ) : null}
        />
      )}

      {confirmDiscard && (
        <ConfirmationModal
          isOpen={!!confirmDiscard}
          onClose={() => setConfirmDiscard(null)}
          title="Cancel this ticket?"
          description={`${confirmDiscard.id} will be cancelled. This cannot be undone.`}
          confirmLabel="Cancel Ticket"
          variant="destructive"
          icon={<XCircle className="h-6 w-6" />}
          onConfirm={handleConfirmDiscard}
        />
      )}

      {csAssignTicket && (
        <AssignModal
          ticket={csAssignTicket}
          employees={csEmployees}
          departments={csDepartments}
          priorityOptions={csPriorityOptions}
          onClose={() => {
            const t = csAssignTicket;
            setCsAssignTicket(null);
            // The modal also closes itself after a successful save; keep the assigned confirmation if it is already set.
            if (!t?.reopened && !t?.fromMyTickets) setConfirmCreated((prev) => prev ?? t);
          }}
          onSave={handleCsAssignSave}
        />
      )}

      {confirmCreated && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1.5px] overscroll-none animate-in fade-in duration-200">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl bg-surface p-6 text-center shadow-level-4 border border-slate-200">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 className="mt-4 text-lg font-bold text-dark-slate">
              {confirmCreated.reopened ? 'Ticket Reopened & Reassigned' : confirmCreated.assignedSuccess ? 'Ticket Created & Assigned' : 'Ticket Submitted'}
            </h2>
            <p className="mt-1.5 text-xs text-muted-slate">
              {confirmCreated.id || (confirmCreated.ticket_ID ? `TKT-${String(confirmCreated.ticket_ID).padStart(4, '0')}` : 'Ticket')} has been {confirmCreated.reopened ? 'reopened' : 'created'} {confirmCreated.assignedSuccess ? 'and assigned to the technician' : 'successfully'}.
            </p>
            <Button
              className="mt-6 w-full"
              onClick={() => setConfirmCreated(null)}
            >
              Done
            </Button>
          </div>
        </div>
      )}

      {modalLoading && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-[1.5px] animate-in fade-in duration-200">
          <div className="bg-surface rounded-2xl p-6 shadow-level-4 flex flex-col items-center gap-4 max-w-xs w-full mx-4 border border-slate-200">
            <div className="w-10 h-10 border-4 border-brand-primary/10 border-t-brand-primary rounded-full animate-spin" />
            <p className="text-sm font-semibold text-brand-primary text-center font-sans">
              {loadingText}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}