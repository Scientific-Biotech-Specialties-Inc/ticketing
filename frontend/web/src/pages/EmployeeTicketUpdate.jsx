import { safeUrl } from '@/utils/safeUrl';
import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
  Paperclip,
  UploadCloud,
  X,
  FileText,
  Clock,
  ArrowUpDown,
  AlertTriangle,
  Loader2,
  Share2,
  Pin,
  MessageSquare,
  History,
  UserCheck,
  Download,
  ReceiptText,
  PauseCircle,
  PlayCircle,
} from 'lucide-react';
import { formatDisplayDate, getManilaDateString } from '@/utils/dateUtils';
import { getTicketDetails, updateEmployeeTicket, saveWorkLog, getAssignableEmployees, acceptTicket, getInternalNotes, cancelHoldRequest, resumeTicket } from '@/services/ticketService';
import { getTicketMessages } from '@/services/messagingService';
import ProofCompletionModal from '@/components/employee/ProofCompletionModal';
import SermsReimbursementModal from '@/components/employee/SermsReimbursementModal';
import useTicketReimbursement from '@/hooks/useTicketReimbursement';
import ActionErrorModal, { getActionError } from '@/components/employee/ActionErrorModal';
import ReassignmentModal from '@/components/employee/ReassignmentModal';
import HoldRequestModal from '@/components/employee/HoldRequestModal';
import DelegateTicketModal from '@/components/employee/DelegateTicketModal';
import ReassignmentDisapprovalBanner from '@/components/employee/ReassignmentDisapprovalBanner';
import { isReassignmentDenied, hasPendingReassignment } from '@/utils/reassignmentUtils';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import useMaxFileCount from '@/hooks/useMaxFileCount';
import { useAuth, checkIsTeamLead } from '@/context/AuthContext';
import FilePreviewModal from '@/components/FilePreviewModal';
import InternalNotesSection from '@/components/InternalNotesSection';
import TicketFeedbackSection from '@/components/feedback/TicketFeedbackSection';
import { hasFeedbackBeenSubmitted } from '@/data/mockFeedbackData';
import { PageHeader } from '@/components/ui/page-header';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { Skeleton } from '@/components/ui/skeleton';
import CustomerInfoPanel from '@/components/employee/CustomerInfoPanel';

// Spec 0048 (AC-1): Pending and On Hold need CS approval, so employees use "Request On Hold" instead.
const STATUS_OPTIONS = ['In Progress', 'Resolved'];
const HOLD_PENDING_MESSAGE = 'On Hold request pending CS review';

export default function EmployeeTicketUpdate() {
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state;
  const { user } = useAuth();
  // A team lead decides on reassignment requests; they never ask to be reassigned themself.
  const isTeamLead = checkIsTeamLead(user);

  const queryTicketId = useMemo(() => {
    const params = new URLSearchParams(location.search);
    const val = params.get('ticketId') || params.get('id');
    return val ? Number(String(val).replace(/\D/g, '')) : null;
  }, [location.search]);

  const managerRouteBase = useMemo(() => {
    const p = location.pathname.toLowerCase();
    if (p.startsWith('/service-manager')) return '/service-manager';
    if (p.startsWith('/it-manager')) return '/it-manager';
    const role = String(user?.role || '').toLowerCase().trim();
    if (role === 'service_manager' || role === 'service manager' || role === 'service department manager') {
      return '/service-manager';
    }
    if (role === 'it_manager' || role === 'it manager' || role === 'it department manager') {
      return '/it-manager';
    }
    return null;
  }, [location.pathname, user?.role]);

  const [ticket, setTicket] = useState(state?.ticket ?? null);
  const [statusDraft, setStatusDraft] = useState(state?.ticket?.status ?? '');
  const [remarks, setRemarks] = useState('');
  const [attachedFiles, setAttachedFiles] = useState([]);
  const maxFileCount = useMaxFileCount();
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [showStatusConfirm, setShowStatusConfirm] = useState(false);
  const [actionError, setActionError] = useState(null);

  const [showProofModal, setShowProofModal] = useState(false);
  const [showSermsModal, setShowSermsModal] = useState(false);
  const { claim: existingReimbursement, refresh: refreshReimbursement } = useTicketReimbursement(
    ticket?.ticket_ID || ticket?.id,
    { enabled: Boolean(ticket) }
  );
  const [showReassignModal, setShowReassignModal] = useState(false);
  const [showHoldRequestModal, setShowHoldRequestModal] = useState(false);
  const [isCancellingHold, setIsCancellingHold] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [showResumeConfirm, setShowResumeConfirm] = useState(false);
  const [showDelegateModal, setShowDelegateModal] = useState(false);
  const [assignableEmployees, setAssignableEmployees] = useState([]);
  const [isDelegating, setIsDelegating] = useState(false);
  const [conversationMessages, setConversationMessages] = useState([]);
  const [conversationLoading, setConversationLoading] = useState(false);
  const [conversationError, setConversationError] = useState('');

  const [loading, setLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isAddingNote, setIsAddingNote] = useState(false);
  const [previewFile, setPreviewFile] = useState(null);

  // Work Log state
  const [workLogTask, setWorkLogTask] = useState('');
  const [workLogHours, setWorkLogHours] = useState('');
  const [workLogDate, setWorkLogDate] = useState(() => getManilaDateString());
  const [isSavingLog, setIsSavingLog] = useState(false);
  const [workLogError, setWorkLogError] = useState('');
  const [workLogSuccess, setWorkLogSuccess] = useState('');
  const [savedWorkLogs, setSavedWorkLogs] = useState([]);

  const numericId = useMemo(() => {
    if (state?.ticketId) {
      const parsed = Number(String(state.ticketId).replace(/\D/g, ''));
      if (parsed) return parsed;
    }
    if (ticket) {
      const parsed = ticket.ticket_ID || Number(String(ticket.id).replace(/\D/g, ''));
      if (parsed) return parsed;
    }
    if (queryTicketId) {
      return queryTicketId;
    }
    try {
      const saved = sessionStorage.getItem('current_employee_ticket_id');
      if (saved) {
        const parsed = Number(saved);
        if (parsed) return parsed;
      }
    } catch {
      // sessionStorage unavailable
    }
    return null;
  }, [state?.ticketId, ticket, queryTicketId]);

  // Persist current active numeric ticket ID into sessionStorage
  useEffect(() => {
    if (numericId) {
      try {
        sessionStorage.setItem('current_employee_ticket_id', String(numericId));
      } catch {
        // sessionStorage unavailable
      }
    }
  }, [numericId]);

  // Security: strip raw database ticket IDs from the browser address bar query parameters
  useEffect(() => {
    if (location.search && (location.search.includes('id=') || location.search.includes('ticketId='))) {
      window.history.replaceState(location.state, document.title, location.pathname);
    }
  }, [location.pathname, location.search, location.state]);

  // silent keeps the page on screen (no skeleton) for refreshes after an in-place action.
  const loadTicketData = useCallback(async ({ forceRefresh = false, silent = false } = {}) => {
    if (!numericId) return;
    if (!silent) setLoading(true);
    setErrorMessage('');
    try {
      const details = await getTicketDetails(numericId, { forceRefresh });
      let notes = [];
      try {
        if (typeof getInternalNotes === 'function') {
          const res = await getInternalNotes(numericId);
          notes = Array.isArray(res) ? res : [];
        }
      } catch {
        notes = [];
      }

      setTicket((prev) => ({
        ...(prev || {}),
        ...details,
        internalNotes: notes.length > 0 ? notes : (details?.internalNotes || prev?.internalNotes || []),
        timeline: details?.timeline || prev?.timeline,
        // The server is the source of truth for reassignment state, so a CS approve or deny replaces stale local values.
        reassignmentDenyReason: details ? details.reassignmentDenyReason : prev?.reassignmentDenyReason,
        disapprovalReason: details ? details.disapprovalReason : prev?.disapprovalReason,
        reassignmentStatus: details ? details.reassignmentStatus : prev?.reassignmentStatus,
        deniedReassignment: details ? details.deniedReassignment : prev?.deniedReassignment,
      }));
      if (Array.isArray(details?.worklogs)) {
        setSavedWorkLogs(details.worklogs);
      }
      if (!statusDraft && details?.status) {
        setStatusDraft(details.status);
      }

      // TS040: Automatically load complete customer and support conversation thread
      try {
        if (!silent) setConversationLoading(true);
        const msgs = await getTicketMessages(numericId);
        setConversationMessages(Array.isArray(msgs) ? msgs : []);
        setConversationError('');
      } catch (cErr) {
        console.warn('Could not load real-time conversation messages:', cErr);
        setConversationError('Unable to load customer conversation messages.');
      } finally {
        setConversationLoading(false);
      }
    } catch (err) {
      const msg = err?.response?.data?.message || 'Failed to load ticket details.';
      setErrorMessage(msg);
    } finally {
      setLoading(false);
    }
  }, [numericId, statusDraft]);

  useEffect(() => {
    if (!numericId) {
      navigate(managerRouteBase ? `${managerRouteBase}/tickets` : '/employee/machine', { replace: true });
    } else {
      loadTicketData();
    }
  }, [numericId, managerRouteBase]);

  useEffect(() => {
    if (ticket) {
      setStatusDraft(ticket.status);
    }
  }, [ticket?.status]);

  useRealtimeRefresh({
    // A ticket.changed event means the cached details are stale (e.g. CS decided a hold request).
    refresh: () => loadTicketData({ forceRefresh: true, silent: true }),
    channels: [{ name: 'ticket-updates', event: 'ticket.changed' }],
    intervalMs: 30000,
    shouldRefresh: ({ payload }) => {
      return (
        payload &&
        (Number(payload.ticketId) === numericId || Number(payload.ticket_ID) === numericId)
      );
    },
  });

  const isInternal =
    ticket?.title?.startsWith('[Internal]') ||
    ticket?.is_internal ||
    ticket?.ticket_type === 'Internal' ||
    ticket?.type === 'Internal';
  const isProofRejected =
    ticket?.proofRejected === true && ticket?.status === 'In Progress';

  const [timelineSortOrder, setTimelineSortOrder] = useState('asc');

  const timelineEvents = useMemo(() => {
    if (!ticket) return [];
    const events = [
      {
        id: 'creation',
        type: 'system',
        text: `Ticket created by ${ticket.customer || 'Customer'}.`,
        timestamp: ticket.date,
      },
    ];
    if (ticket.accepted) {
      events.push({
        id: 'acceptance',
        type: 'system',
        text: 'Assignment accepted by employee.',
        timestamp: ticket.date,
      });
    }
    if (ticket.timeline && Array.isArray(ticket.timeline)) {
      events.push(...ticket.timeline);
    }
    return events;
  }, [ticket]);

  const sortedTimelineEvents = useMemo(() => {
    const sorted = [...timelineEvents];
    sorted.sort((a, b) => {
      const dateA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const dateB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      return timelineSortOrder === 'asc' ? dateA - dateB : dateB - dateA;
    });
    return sorted;
  }, [timelineEvents, timelineSortOrder]);

  // TS040: Prominently surfaced pinned delegation / escalation handoff context
  const pinnedHandoffNote = useMemo(() => {
    if (!ticket) return null;
    if (ticket.delegation_note) {
      return {
        text: ticket.delegation_note,
        author: ticket.delegated_by_name || 'Escalation Recipient',
        date: ticket.delegated_at ? formatDisplayDate(ticket.delegated_at) : 'Recent',
      };
    }
    const notes = ticket.internalNotes || ticket.internal_notes || [];
    const match = notes.find((n) => {
      const text = String(n.text || n.note || '');
      return text.includes('[Delegation Handoff Note]') || text.includes('[Escalation Context]');
    });
    if (match) {
      return {
        text: String(match.text || match.note || '').replace(/^\[(Delegation Handoff Note|Escalation Context)\]\s*/i, ''),
        author: match.author || 'Escalation Recipient',
        date: match.timestamp ? formatDisplayDate(match.timestamp) : 'Recent',
      };
    }
    return null;
  }, [ticket]);

  // TS034: Check if current ticket is in escalated state
  const isEscalated = Boolean(
    ticket?.escalated ||
    ticket?.is_escalated ||
    ticket?.status === 'Escalated' ||
    String(ticket?.ticket_status_ID) === '5'
  );

  const handleOpenDelegateModal = async () => {
    setErrorMessage('');
    try {
      const emps = await getAssignableEmployees();
      const list = Array.isArray(emps) ? emps : emps?.data || [];
      const normalized = list.map((e) => ({
        id: Number(e.id || e.emp_id),
        name: e.name || `${e.first_name || ''} ${e.last_name || ''}`.trim() || e.email,
        email: e.email,
        role: e.role || e.position || 'Specialist',
        department: e.department || e.dept || 'Engineering',
        activeTickets: Number(e.active_tickets_count ?? e.open_tickets_count ?? e.activeTickets ?? 0),
        status: e.is_active === false ? 'offline' : 'available',
      }));
      setAssignableEmployees(normalized);
      setShowDelegateModal(true);
    } catch (err) {
      setErrorMessage('Failed to load eligible delegate candidates. Please try again.');
    }
  };

  const handleConfirmDelegate = async ({ employee, note }) => {
    if (!employee || !numericId) return;
    setIsDelegating(true);
    setErrorMessage('');
    try {
      await acceptTicket({
        ticketId: numericId,
        employeeIds: [Number(employee.id)],
        assignedByEmail: user?.email,
      });

      const actorName = `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || user?.name || 'Escalation Recipient';
      const actorRole = user?.role || 'Lead Specialist';
      const targetName = employee.name || 'Assigned Specialist';
      const targetRole = employee.role || 'Specialist';

      const handoffNote = `[Delegation Handoff Note] Delegated from ${actorName} (${actorRole}) to ${targetName} (${targetRole})${note ? `: "${note}"` : '.'}`;

      const noteFormData = new FormData();
      noteFormData.append('internal_note', handoffNote);
      await updateEmployeeTicket(numericId, noteFormData).catch(() => {});

      setSuccessMessage(`Ticket successfully delegated to ${targetName}.`);
      setShowDelegateModal(false);
      await loadTicketData();
    } catch (err) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to delegate ticket. Ticket assignment remains unchanged.';
      setErrorMessage(msg);
      throw err;
    } finally {
      setIsDelegating(false);
    }
  };

  const currentAssignedName = ticket?.assigned_to_name || ticket?.assigned_employee || ticket?.employee_name || '';

  const isPreviousEmployee = (authorName, authorRole) => {
    if (!authorName) return false;
    const isTechRole = /technician|specialist|engineer|employee|staff/i.test(authorRole || '');
    const isDifferentFromCurrent = currentAssignedName && !authorName.toLowerCase().includes(currentAssignedName.toLowerCase());
    const isMentionedInTimelineReassign = sortedTimelineEvents.some((evt) =>
      evt.text && evt.text.toLowerCase().includes(authorName.toLowerCase()) && /reassign|delegat|transfer|escalat/i.test(evt.text)
    );
    return isMentionedInTimelineReassign || (isTechRole && isDifferentFromCurrent);
  };

  const validateFiles = (files) => {
    const ALLOWED = ['pdf', 'png', 'docx', 'doc'];
    const MAX_FILE_SIZE = 15 * 1024 * 1024;
    const MAX_TOTAL_SIZE = 45 * 1024 * 1024;

    let totalSize = 0;
    for (const file of files) {
      const ext = file.name.split('.').pop().toLowerCase();
      if (!ALLOWED.includes(ext)) {
        return `Invalid file type: "${file.name}". Allowed formats: PDF, PNG, Word (.docx, .doc).`;
      }
      if (file.size > MAX_FILE_SIZE) {
        return `File too large: "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB). Maximum allowed is 15MB per file.`;
      }
      totalSize += file.size || 0;
    }

    if (totalSize > MAX_TOTAL_SIZE) {
      return `Total attachments size exceeds 45MB limit (${(totalSize / (1024 * 1024)).toFixed(2)} MB). Please remove some files.`;
    }

    return null;
  };

  const handleFileChange = (e) => {
    const selected = Array.from(e.target.files);
    const fileError = selected.length > maxFileCount
      ? `You can attach a maximum of ${maxFileCount} files.`
      : validateFiles(selected);
    if (fileError) {
      setErrorMessage(fileError);
      setAttachedFiles([]);
      e.target.value = null;
    } else {
      setErrorMessage('');
      setAttachedFiles(selected);
    }
  };

  const handleStatusSave = async () => {
    if (statusDraft !== ticket.status && !remarks.trim()) {
      setErrorMessage('A remark is required when changing ticket status.');
      return;
    }
    const fileError = validateFiles(attachedFiles);
    if (fileError) {
      setErrorMessage(fileError);
      return;
    }

    setErrorMessage('');
    setSuccessMessage('');
    setIsSaving(true);

    const formData = new FormData();
    formData.append('status', statusDraft);
    formData.append('remarks', remarks.trim());
    attachedFiles.forEach((file) => {
      formData.append('attachments[]', file);
    });

    try {
      await updateEmployeeTicket(numericId, formData);
      setShowStatusConfirm(false);
      if (statusDraft === 'Resolved') {
        goToListAfterResolve('Resolved');
        return;
      }
      setSuccessMessage('Status updated successfully!');
      setRemarks('');
      setAttachedFiles([]);
      await loadTicketData({ silent: true });
    } catch (err) {
      // Every failed status change opens a modal explaining why.
      const notice = getActionError(err, 'Failed to update status.');
      setShowStatusConfirm(false);
      setActionError(notice);
      setErrorMessage(notice.inline);
    } finally {
      setIsSaving(false);
    }
  };

  // After a resolve, open the list that now holds the ticket: the manager's My Tickets, the
  // employee's Pending Evaluation tab (external proof awaits CS), or Ticket History (Resolved).
  const goToListAfterResolve = (targetStatus) => {
    if (managerRouteBase) {
      navigate(`${managerRouteBase}/tickets`, { state: { view: 'mine' } });
    } else if (targetStatus === 'Resolved') {
      navigate('/employee/progress');
    } else {
      navigate('/employee/machine', { state: { tab: 'pending_evaluation' } });
    }
  };

  const handleAddInternalNote = async (noteText) => {
    const trimmed = (noteText || '').trim();
    if (!trimmed) return;

    setErrorMessage('');
    setSuccessMessage('');
    setIsAddingNote(true);

    const optimisticNote = {
      id: `temp-${Date.now()}`,
      text: trimmed,
      author: `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || user?.name || 'Staff Member',
      role: user?.role || 'Technician',
      timestamp: new Date().toISOString(),
      isOptimistic: true,
    };

    setTicket((prev) => prev ? {
      ...prev,
      internalNotes: [...(prev.internalNotes || []), optimisticNote],
    } : prev);

    const formData = new FormData();
    formData.append('internal_note', trimmed);

    try {
      await updateEmployeeTicket(numericId, formData);
      setSuccessMessage('Internal note added successfully!');
      setTimeout(() => setSuccessMessage(''), 4000);
      // Refresh only the notes so the rest of the page stays put.
      const notes = await getInternalNotes(numericId).catch(() => null);
      if (Array.isArray(notes)) {
        setTicket((prev) => (prev ? { ...prev, internalNotes: notes } : prev));
      }
    } catch (err) {
      // Revert optimistic note
      setTicket((prev) => prev ? {
        ...prev,
        internalNotes: (prev.internalNotes || []).filter((n) => n.id !== optimisticNote.id),
      } : prev);
      const msg = err?.response?.data?.message || err?.message || 'Failed to add internal note.';
      setErrorMessage(msg);
      throw err; // Re-throw so InternalNotesSection preserves input text
    } finally {
      setIsAddingNote(false);
    }
  };

  // Spec 0048: hold request state comes from staff ticket details.
  const pendingHold = ticket?.pending_hold_request || null;
  const rejectedHold = !pendingHold ? (ticket?.latest_rejected_hold_request || null) : null;
  const myEmpId = Number(user?.emp_id ?? user?.id ?? 0);
  const isMyHoldRequest = Boolean(pendingHold && Number(pendingHold.requested_by?.id) === myEmpId);
  const canRequestHold =
    !pendingHold &&
    !hasPendingReassignment(ticket || {}) &&
    !['On Hold', 'Pending', 'Resolved', 'Closed', 'Pending Evaluation', 'Cancelled', 'Discarded'].includes(ticket?.status);

  // Display only: "Pending On Hold" (amber) while CS reviews, "On Hold Rejected" (red) after a rejection.
  const displayStatus = pendingHold ? 'Pending On Hold' : rejectedHold ? 'On Hold Rejected' : ticket?.status;

  // An On Hold ticket must be resumed before it can be resolved.
  const isOnHold = ['On Hold', 'Pending'].includes(ticket?.status);

  // SERMS expense reimbursement opens only once the work is done (Resolved, or Closed after it).
  // A claim already filed stays viewable even if the ticket is later reopened.
  const canUseReimbursement = ['Resolved', 'Closed'].includes(ticket?.status) || Boolean(existingReimbursement);

  const handleResumeTicket = async () => {
    setIsResuming(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      await resumeTicket(numericId);
      setShowResumeConfirm(false);
      setSuccessMessage('Ticket resumed. It is back In Progress and the SLA clock is running again.');
      setTimeout(() => setSuccessMessage(''), 4000);
      await loadTicketData({ forceRefresh: true });
    } catch (err) {
      setErrorMessage(err?.response?.data?.message || 'Failed to resume the ticket.');
    } finally {
      setIsResuming(false);
    }
  };

  const handleCancelHoldRequest = async () => {
    if (!pendingHold) return;
    setIsCancellingHold(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      await cancelHoldRequest(pendingHold.id, numericId);
      setSuccessMessage('Your On Hold request was cancelled.');
      setTimeout(() => setSuccessMessage(''), 4000);
      await loadTicketData();
    } catch (err) {
      setErrorMessage(err?.response?.data?.message || 'Failed to cancel the On Hold request.');
    } finally {
      setIsCancellingHold(false);
    }
  };

  if (!ticket) return null;

  const backDestination = () => {
    if (state?.returnTo) {
      return state.returnTo;
    }
    if (managerRouteBase) {
      return `${managerRouteBase}/tickets`;
    }
    const activeStatuses = ['In Progress', 'Pending', 'Pending Evaluation', 'On Hold'];
    const historyStatuses = ['Closed', 'Resolved'];
    if (ticket && activeStatuses.includes(ticket.status)) {
      return '/employee/machine';
    } else if (ticket && historyStatuses.includes(ticket.status)) {
      return '/employee/progress';
    }
    return '/employee/assigned';
  };

  const backLabel = () => {
    if (managerRouteBase) {
      return 'Back to My Tickets';
    }
    if (ticket && ['In Progress', 'Pending', 'Pending Evaluation', 'On Hold'].includes(ticket.status)) {
      return 'Back to Assigned Tickets';
    } else if (ticket && ['Closed', 'Resolved'].includes(ticket.status)) {
      return 'Back to Ticket History';
    }
    return 'Back to Incoming Tickets';
  };

  return (
    <div className="space-y-6 w-full max-w-5xl mx-auto pb-10">
      {/* Back button */}
      <div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate(backDestination(), managerRouteBase ? { state: { view: 'mine' } } : undefined)}
          className="text-primary hover:text-primary gap-2 -ml-2 font-medium"
        >
          <ArrowLeft className="h-4 w-4" />
          {backLabel()}
        </Button>
      </div>

      {loading ? (
        <div className="space-y-6">
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      ) : (
        <>
          {/* Ticket Header Card */}
          <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <span className="text-xs font-bold text-primary bg-primary/10 px-2.5 py-1 rounded-md">
                {ticket.id}
              </span>
              <Badge variant={getStatusBadgeVariant(displayStatus)}>
                {displayStatus}
              </Badge>
              <Badge
                variant={
                  ticket.priority?.toLowerCase() === 'critical'
                    ? 'destructive'
                    : ticket.priority?.toLowerCase() === 'high'
                    ? 'warning'
                    : 'secondary'
                }
              >
                {ticket.priority}
              </Badge>
              {isEscalated && (
                <Badge variant="destructive">
                  Escalated
                </Badge>
              )}
              {isEscalated && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleOpenDelegateModal}
                  className="bg-accent/10 border-accent/30 text-accent hover:bg-accent/20 text-xs font-semibold gap-1.5 ml-auto cursor-pointer"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Delegate Escalated Ticket
                </Button>
              )}
              {!isTeamLead && isReassignmentDenied(ticket) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowReassignModal(true)}
                  className={`border-destructive/30 text-destructive hover:bg-destructive/10 text-xs font-medium ${!isEscalated ? 'ml-auto' : 'ml-2'}`}
                >
                  Request Reassignment Again
                </Button>
              )}

              {canUseReimbursement && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowSermsModal(true)}
                  className={`border-[#252578]/30 bg-[#252578]/5 hover:bg-[#252578]/10 text-[#252578] text-xs font-semibold gap-1.5 cursor-pointer ${
                    !isEscalated && !isReassignmentDenied(ticket) ? 'ml-auto' : 'ml-2'
                  }`}
                >
                  <ReceiptText className="h-3.5 w-3.5 text-[#252578]" />
                  {existingReimbursement ? 'View Reimbursement' : 'Request Reimbursement'}
                </Button>
              )}
            </div>

            <h1 className="text-2xl font-bold text-foreground mb-1">{ticket.title}</h1>
            <p className="text-sm text-muted-foreground">
              {ticket.equipment && `${ticket.equipment} · `}
              {ticket.category}
            </p>

            {/* Info Grid */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6">
              <div className="bg-muted/40 rounded-lg p-3 border border-border/50">
                <p className="text-[11px] font-medium text-muted-foreground mb-0.5">Requestor</p>
                <p className="text-sm font-semibold text-foreground">{ticket.customer || '—'}</p>
                {ticket.facility && (
                  <p className="text-xs text-muted-foreground mt-0.5">{ticket.facility}</p>
                )}
              </div>
              <div className="bg-muted/40 rounded-lg p-3 border border-border/50">
                <p className="text-[11px] font-medium text-muted-foreground mb-0.5">Date Filed</p>
                <p className="text-sm font-semibold text-foreground">
                  {ticket.date ? formatDisplayDate(ticket.date) : '—'}
                </p>
              </div>
              <div className="bg-muted/40 rounded-lg p-3 border border-border/50">
                <p className="text-[11px] font-medium text-muted-foreground mb-0.5">SLA</p>
                <span className="inline-flex text-xs font-semibold px-2 py-0.5 rounded-md bg-card border border-border">
                  {ticket.slaStatus ?? '—'}
                </span>
              </div>
              <div className="bg-muted/40 rounded-lg p-3 border border-border/50">
                <p className="text-[11px] font-medium text-muted-foreground mb-0.5">Last Update</p>
                <p className="text-sm font-semibold text-foreground">
                  {ticket.lastUpdate || ticket.updated_at
                    ? formatDisplayDate(ticket.lastUpdate || ticket.updated_at)
                    : '—'}
                </p>
              </div>
            </div>

            {ticket.description && (
              <div className="mt-4 bg-muted/30 rounded-lg p-4 border border-border/50">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                  Description
                </p>
                <p className="text-sm text-foreground leading-relaxed whitespace-pre-line">
                  {ticket.description}
                </p>
              </div>
            )}
          </div>

          {/* Feedback messages */}
          {successMessage && (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 text-sm font-medium flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}
          {errorMessage && (
            <div className="rounded-lg bg-destructive/10 border border-destructive/20 text-destructive px-4 py-3 text-sm font-medium flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="space-y-6">
            {/* Reassignment disapproved banner */}
            <ReassignmentDisapprovalBanner
              ticket={ticket}
              onRequestReassignAgain={() => setShowReassignModal(true)}
            />

            {/* Customer & Machine Context Panel (TS029) */}
            <CustomerInfoPanel
              ticketId={numericId}
              ticket={ticket}
              user={user}
              onViewRelatedTicket={managerRouteBase ? undefined : (machineId) => {
                navigate('/employee/progress', { state: { machineFilter: machineId } });
              }}
            />

            {/* Reassignment pending banner */}
            {ticket.reassignmentRequested && !isReassignmentDenied(ticket) && (
              <div className="bg-warning/10 rounded-xl p-5 flex items-center gap-3 border border-warning/30 text-warning-foreground">
                <div className="w-2 h-2 rounded-full bg-warning animate-ping shrink-0" />
                <div className="text-sm">
                  <span className="font-bold">Reassignment Request Pending:</span>
                  {ticket.reassignmentReason && ` "${ticket.reassignmentReason}"`}
                  <p className="text-xs text-muted-foreground mt-1">
                    You cannot modify this ticket while a reassignment request is pending.
                  </p>
                </div>
              </div>
            )}

            {/* Spec 0048 (AC-6, AC-7): On Hold request pending CS review */}
            {pendingHold && (
              <div
                role="status"
                className="bg-warning/10 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-warning/30 text-warning-foreground"
              >
                <div className="flex items-start gap-4">
                  <PauseCircle className="h-5 w-5 text-warning shrink-0 mt-1" aria-hidden="true" />
                  <div className="text-sm">
                    <span className="font-bold">{HOLD_PENDING_MESSAGE}</span>
                    <p className="text-xs text-muted-foreground mt-1">
                      Requested by {pendingHold.requested_by?.name || 'the assigned employee'}
                      {pendingHold.requested_at ? ` on ${formatDisplayDate(pendingHold.requested_at)}` : ''}. The SLA keeps running until CS approves.
                    </p>
                    <p className="text-xs mt-2 italic break-words">&quot;{pendingHold.remarks}&quot;</p>
                  </div>
                </div>
                {isMyHoldRequest && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCancelHoldRequest}
                    loading={isCancellingHold}
                    className="shrink-0 self-start sm:self-center"
                  >
                    Cancel Request
                  </Button>
                )}
              </div>
            )}

            {/* On Hold: the employee must resume the ticket before resolving it */}
            {isOnHold && !ticket.reassignmentRequested && (
              <div
                role="status"
                className="bg-warning/10 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-warning/30 text-warning-foreground"
              >
                <div className="flex items-start gap-4">
                  <PauseCircle className="h-5 w-5 text-warning shrink-0 mt-1" aria-hidden="true" />
                  <div className="text-sm">
                    <span className="font-bold">This ticket is On Hold</span>
                    <p className="text-xs text-muted-foreground mt-1">
                      {ticket.hold_reason ? `Reason: "${ticket.hold_reason}". ` : ''}
                      Resume the ticket before resolving it. Resuming restarts the SLA clock.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setShowResumeConfirm(true)}
                  disabled={isResuming}
                  className="shrink-0 self-start sm:self-center gap-2"
                >
                  <PlayCircle className="w-4 h-4" aria-hidden="true" />
                  Resume Ticket
                </Button>
              </div>
            )}

            {/* Spec 0048 (AC-12): the latest rejected request, until a new request or a status change */}
            {rejectedHold && (
              <div role="status" className="bg-destructive/10 rounded-xl p-6 flex items-start gap-4 border border-destructive/20 text-destructive">
                <AlertCircle className="h-5 w-5 shrink-0 mt-1" aria-hidden="true" />
                <div className="text-sm">
                  <span className="font-bold">On Hold request rejected</span>
                  {rejectedHold.reviewed_by?.name ? ` by ${rejectedHold.reviewed_by.name}` : ''}
                  <p className="text-xs mt-1 break-words">Reason: &quot;{rejectedHold.review_note}&quot;</p>
                  <p className="text-xs text-muted-foreground mt-1">You can send a new request with more detail if work still cannot continue.</p>
                </div>
              </div>
            )}

            {/* Dedicated SERMS Expense Reimbursement Section (only once the ticket is resolved) */}
            {canUseReimbursement && (
            <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
              {(() => {
                const existingClaim = existingReimbursement;
                return (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3.5">
                      <div className="w-10 h-10 rounded-xl bg-[#252578] text-white flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
                        <ReceiptText className="w-5 h-5 text-white" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
                            Expense Reimbursement (SERMS)
                          </h3>
                          {existingClaim ? (
                            <Badge variant="outline" className="text-amber-800 bg-amber-50 border-amber-300 font-bold text-xs">
                              Claim #{existingClaim.claimNumber} · ₱{Number(existingClaim.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })} ({existingClaim.status})
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-emerald-700 bg-emerald-50 border-emerald-300 font-semibold text-xs">
                              Eligible for Claim
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
                          {existingClaim
                            ? `Claim filed on ${new Date(existingClaim.submittedAt).toLocaleDateString()} for ${existingClaim.category} (₱${Number(existingClaim.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}). Click to view details.`
                            : 'Incurred out-of-pocket expenses (transportation, emergency parts, meals) while resolving this ticket? Submit a reimbursement claim to SERMS.'}
                        </p>
                      </div>
                    </div>

                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      onClick={() => setShowSermsModal(true)}
                      className="bg-[#252578] hover:bg-[#1e1e62] text-white shrink-0 gap-2 font-bold text-xs h-9 px-4 self-start sm:self-center cursor-pointer"
                    >
                      <ReceiptText className="w-4 h-4" />
                      {existingClaim ? 'View Reimbursement' : 'Request Reimbursement'}
                    </Button>
                  </div>
                );
              })()}
            </div>
            )}

            {/* Proof of Completion Card (hidden while On Hold: resume first) */}
            {!isOnHold && (statusDraft === 'Resolved' ||
              ticket.status === 'Resolved' ||
              ticket.status === 'Pending Evaluation' ||
              isProofRejected) && (
              <div className="rounded-xl border border-border bg-card p-6 shadow-xs flex items-center justify-between flex-wrap gap-4">
                <div className="max-w-lg">
                  {isProofRejected && (
                    <div className="mb-2.5 flex items-center gap-2 bg-destructive/10 border border-destructive/20 text-destructive px-3 py-1.5 rounded-lg text-xs font-semibold">
                      <span className="w-1.5 h-1.5 rounded-full bg-destructive animate-pulse shrink-0" />
                      Proof Rejected: &quot;{ticket.rejectionReason}&quot;
                    </div>
                  )}
                  <h3 className="text-sm font-bold text-foreground">
                    {isProofRejected
                      ? 'Re-upload Proof of Completion'
                      : isInternal
                      ? 'Proof of Completion (Optional for Internal Tickets)'
                      : 'Proof of Completion Required'}
                  </h3>
                  <p className="text-xs text-muted-foreground mt-1">
                    {isInternal
                      ? 'Supporting documentation (PDF, PNG, Word up to 15MB each, 45MB total) is optional for internal tickets and can be attached if desired.'
                      : 'Supporting documentation (PDF, PNG, Word up to 15MB each, 45MB total) must be verified before the ticket can be resolved.'}
                  </p>
                </div>
                {ticket.reassignmentRequested || pendingHold ? (
                  <span className="text-xs text-warning bg-warning/10 border border-warning/20 px-3 py-2 rounded-lg font-medium">
                    {pendingHold
                      ? `Proof upload disabled: ${HOLD_PENDING_MESSAGE}`
                      : 'Proof upload disabled while reassignment is pending'}
                  </span>
                ) : (
                  <Button
                    onClick={() => setShowProofModal(true)}
                    disabled={isSaving}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
                  >
                    <UploadCloud className="h-4 w-4" />
                    {isProofRejected
                      ? 'Re-upload Proof'
                      : isInternal
                      ? 'Attach Proof Documents'
                      : 'Upload Proof Documents'}
                  </Button>
                )}

                {/* List of uploaded proofs */}
                {((ticket.proofAttachments && ticket.proofAttachments.length > 0) ||
                  (ticket.proofFiles && ticket.proofFiles.length > 0)) && (
                  <div className="w-full mt-4 border-t border-border pt-4 text-left">
                    <p className="text-xs font-bold text-muted-foreground mb-2">
                      Uploaded Proof Documents:
                    </p>
                    <div className="flex flex-col gap-2">
                      {(ticket.proofAttachments || ticket.proofFiles).map((file, idx) => {
                        const fName = typeof file === 'string' ? file.split('/').pop() : (file.name || file.file_name || `Proof-${idx + 1}`);
                        const fUrl = safeUrl(typeof file === 'string' ? file : (file.url || file.file_path || file.path || ''));
                        const isQuarantined = Boolean(
                          typeof file === 'object' && (file?.is_quarantined || file?.quarantined || file?.status === 'quarantined' || file?.virus_detected)
                        );

                        if (isQuarantined) {
                          return (
                            <div
                              key={file.id || file.proof_ID || idx}
                              className="flex items-center gap-2 text-xs font-semibold text-destructive bg-destructive/10 p-2.5 rounded-lg border border-destructive/20 w-fit cursor-not-allowed"
                              title="Proof file quarantined: Threat detected by antivirus scan"
                            >
                              <ShieldAlert className="w-4 h-4 shrink-0 text-destructive" />
                              <span className="line-through">{fName}</span>
                              <span className="text-[9px] bg-destructive/20 text-destructive px-1 py-0.5 rounded font-bold uppercase">Blocked</span>
                            </div>
                          );
                        }
                        return (
                          <a
                            key={file.id || file.proof_ID || idx}
                            href={fUrl || '#'}
                            onClick={(e) => {
                              e.preventDefault();
                              setPreviewFile({ name: fName, url: fUrl });
                            }}
                            className="flex items-center gap-2 text-xs font-semibold text-accent hover:underline bg-accent/5 p-2.5 rounded-lg border border-accent/20 w-fit cursor-pointer"
                          >
                            <FileText className="h-4 w-4 shrink-0 text-accent" />
                            <span>{fName}</span>
                          </a>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* SERMS Reimbursement Integration Banner (only once the ticket is resolved) */}
                {canUseReimbursement && (
                <div className="w-full mt-4 pt-4 border-t border-border">
                  {(() => {
                    const existingClaim = existingReimbursement;
                    return (
                      <div className="bg-gradient-to-r from-blue-50/70 to-indigo-50/70 border border-blue-200/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <div className="w-9 h-9 rounded-xl bg-[#252578] text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                            <ReceiptText className="w-5 h-5 text-white" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-bold text-[#252578] uppercase tracking-wider">
                                Expense Reimbursement (SERMS)
                              </span>
                              {existingClaim ? (
                                <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-full">
                                  Claim #{existingClaim.claimNumber} · ₱{Number(existingClaim.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })} ({existingClaim.status})
                                </span>
                              ) : (
                                <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                                  Eligible for Claim
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-600 mt-1">
                              {existingClaim
                                ? `Claim filed on ${new Date(existingClaim.submittedAt).toLocaleDateString()} for ${existingClaim.category}. Click to review details.`
                                : 'Incurred out-of-pocket expenses (transportation, emergency parts, meals)? Request reimbursement via SERMS.'}
                            </p>
                          </div>
                        </div>

                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          onClick={() => setShowSermsModal(true)}
                          className="bg-[#252578] hover:bg-[#1e1e62] text-white shrink-0 gap-1.5 self-start sm:self-center font-bold text-xs h-9 px-3.5"
                        >
                          <ReceiptText className="w-4 h-4" />
                          {existingClaim ? 'View Reimbursement' : 'Request Reimbursement'}
                        </Button>
                      </div>
                    );
                  })()}
                </div>
                )}
              </div>
            )}

            {/* Status Update Form */}
            {!ticket.reassignmentRequested &&
              !isOnHold &&
              ticket.status !== 'Pending Evaluation' &&
              ticket.status !== 'Resolved' && (
                <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider mb-4">
                    Update Ticket Status
                  </h3>

                  <div className="space-y-4">
                    {pendingHold && (
                      <p className="text-xs font-semibold text-warning bg-warning/10 border border-warning/20 rounded-lg px-4 py-2">
                        {HOLD_PENDING_MESSAGE}
                      </p>
                    )}
                    <div>
                      <label htmlFor="employee-status-select" className="block text-xs font-semibold text-muted-foreground mb-1.5">
                        Select new status
                      </label>
                      <select
                        id="employee-status-select"
                        value={statusDraft}
                        disabled={isSaving || Boolean(pendingHold)}
                        onChange={(e) => setStatusDraft(e.target.value)}
                        className="w-full text-sm border border-border rounded-lg px-3 py-2.5 bg-background text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {STATUS_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>

                    {statusDraft !== ticket.status && !pendingHold && (
                      <div className="space-y-4">
                        {(statusDraft !== 'Resolved' || isInternal) && (
                          <>
                            <div>
                              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                                Remarks / Notes <span className="text-destructive">*</span>{' '}
                                <span className="text-muted-foreground font-normal">
                                  (required on status change)
                                </span>
                              </label>
                              <textarea
                                placeholder="Provide detailed notes about this status change..."
                                value={remarks}
                                disabled={isSaving}
                                onChange={(e) => setRemarks(e.target.value)}
                                rows={4}
                                className="w-full text-sm border border-border rounded-lg p-3 bg-background text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent resize-none disabled:opacity-50"
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                                Supporting Documentation{' '}
                                <span className="text-muted-foreground font-normal">
                                  (optional · PDF, PNG, Word · max 15MB each, 45MB total)
                                </span>
                              </label>
                              <input
                                type="file"
                                multiple
                                accept=".pdf,.png,.docx,.doc"
                                disabled={isSaving}
                                onChange={handleFileChange}
                                className="w-full text-sm text-muted-foreground file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-primary/10 file:text-primary hover:file:bg-primary/20 file:cursor-pointer disabled:opacity-50"
                              />
                              {attachedFiles.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-2">
                                  {attachedFiles.map((file, idx) => (
                                    <span
                                      key={idx}
                                      className="inline-flex items-center gap-1.5 text-xs bg-muted border border-border rounded-md px-2.5 py-1 text-foreground"
                                    >
                                      <span>{file.name}</span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setAttachedFiles((prev) =>
                                            prev.filter((_, i) => i !== idx)
                                          )
                                        }
                                        className="text-muted-foreground hover:text-destructive"
                                        title="Remove file"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </>
                        )}

                        {statusDraft === 'Resolved' && !isInternal ? (
                          <div className="bg-warning/10 border border-warning/20 text-warning-foreground p-4 rounded-lg text-xs font-medium text-center">
                            You must submit a Proof of Completion to resolve external tickets.
                            Please click &quot;Upload Proof Documents&quot; in the card above.
                          </div>
                        ) : (
                          <Button
                            type="button"
                            disabled={isSaving}
                            onClick={() => {
                              if (!remarks.trim()) {
                                setErrorMessage('Remarks are required to change ticket status.');
                                return;
                              }
                              setErrorMessage('');
                              setShowStatusConfirm(true);
                            }}
                            className="w-full"
                          >
                            {isSaving ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                                Saving...
                              </>
                            ) : statusDraft === 'Resolved' ? (
                              'Resolve Internal Ticket'
                            ) : (
                              'Save Status Change'
                            )}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

            {/* Spec 0048 (AC-3): Request On Hold card, next to Request Reassignment */}
            {canRequestHold && (
              <div className="rounded-xl border border-border bg-card p-6 shadow-xs flex items-center justify-between flex-wrap gap-4">
                <div>
                  <h3 className="text-sm font-bold text-foreground">Request On Hold</h3>
                  <p className="text-xs text-muted-foreground mt-1">
                    Work cannot continue for now? Ask Customer Service to put this ticket On Hold. The SLA pauses only once they approve.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSaving}
                  onClick={() => setShowHoldRequestModal(true)}
                  className="gap-2"
                >
                  <PauseCircle className="h-4 w-4 text-warning" aria-hidden="true" />
                  Request On Hold
                </Button>
              </div>
            )}

            {/* Request Reassignment Card: never for a team lead */}
            {isTeamLead ? null : !hasPendingReassignment(ticket) ? (
              <div className="rounded-xl border border-border bg-card p-6 shadow-xs flex items-center justify-between flex-wrap gap-4">
                <div>
                  <h3 className="text-sm font-bold text-foreground">Request Reassignment</h3>
                  <p className="text-xs text-muted-foreground mt-1">
                    {pendingHold
                      ? HOLD_PENDING_MESSAGE
                      : 'Cannot complete this ticket? Request to have it reassigned to another technician.'}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSaving || Boolean(pendingHold)}
                  title={pendingHold ? HOLD_PENDING_MESSAGE : undefined}
                  onClick={() => setShowReassignModal(true)}
                  className="text-destructive border-destructive/30 hover:bg-destructive/10"
                >
                  Request Reassignment
                </Button>
              </div>
            ) : (
              <div className="bg-warning/10 border border-warning/30 rounded-xl p-4 flex items-center gap-3 text-xs text-warning-foreground shadow-xs">
                <div className="w-2 h-2 rounded-full bg-warning animate-ping shrink-0" />
                <div>
                  <span className="font-bold">Reassignment Request Pending:</span> &quot;
                  {ticket.reassignmentReason ||
                    ticket.reassignment_reason ||
                    'Awaiting CS coordinator review'}
                  &quot;
                </div>
              </div>
            )}

            {/* Ticket Attachments */}
            {ticket.attachments && ticket.attachments.length > 0 && (
              <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
                <h3 className="text-sm font-bold text-foreground uppercase tracking-wider mb-3">
                  Original Ticket Attachments
                </h3>
                <div className="flex flex-wrap gap-3">
                  {ticket.attachments.map((file, idx) => {
                    const fName = typeof file === 'string' ? file.split('/').pop() : (file.name || file.file_name || `Attachment-${idx + 1}`);
                    const fUrl = safeUrl(typeof file === 'string' ? file : (file.url || file.file_path || file.path || ''));
                    const isQuarantined = Boolean(
                      typeof file === 'object' && (file?.is_quarantined || file?.quarantined || file?.status === 'quarantined' || file?.virus_detected)
                    );

                    if (isQuarantined) {
                      return (
                        <div
                          key={file.id || file.attachment_id || idx}
                          className="flex items-center gap-2 text-xs font-semibold text-destructive bg-destructive/10 px-3 py-2 rounded-lg border border-destructive/20 cursor-not-allowed"
                          title="Attachment quarantined: Threat detected by antivirus scan"
                        >
                          <ShieldAlert className="w-4 h-4 text-destructive shrink-0" />
                          <span className="line-through">{fName}</span>
                          <span className="text-[9px] bg-destructive/20 text-destructive px-1 py-0.5 rounded font-bold uppercase">Blocked</span>
                        </div>
                      );
                    }
                    return (
                      <a
                        key={file.id || file.attachment_id || idx}
                        href={fUrl || '#'}
                        onClick={(e) => {
                          e.preventDefault();
                          setPreviewFile({ name: fName, url: fUrl });
                        }}
                        className="flex items-center gap-2 text-xs font-semibold text-foreground hover:text-primary bg-muted/50 hover:bg-muted px-3 py-2 rounded-lg border border-border transition-colors cursor-pointer"
                      >
                        <Paperclip className="h-4 w-4 text-muted-foreground" />
                        <span>{fName}</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TS040: Prominently Surfaced Pinned Delegation / Escalation Handoff Note */}
            {pinnedHandoffNote && (
              <div className="rounded-xl border-2 border-accent/40 bg-accent/5 p-5 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-lg bg-accent text-white flex items-center justify-center shrink-0">
                    <Pin className="h-4 w-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-accent uppercase tracking-wider">
                          Pinned Delegation Handoff Context
                        </span>
                        <Badge variant="outline" className="text-[10px] bg-accent/10 text-accent border-accent/30 font-semibold">
                          Surfaced for Immediate Context
                        </Badge>
                      </div>
                      <span className="text-[11px] text-muted-foreground font-medium flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {pinnedHandoffNote.date}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-foreground whitespace-pre-wrap leading-relaxed bg-card/60 p-3 rounded-lg border border-accent/20">
                      {pinnedHandoffNote.text}
                    </p>
                    <p className="text-xs text-muted-foreground mt-2">
                      Handoff context recorded by <span className="font-semibold text-foreground">{pinnedHandoffNote.author}</span>. No need to ask the requestor to repeat themselves.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* TS040: Customer & Support Conversation Summary */}
            <div className="rounded-xl border border-border bg-card p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-foreground">
                    Customer Conversation ({conversationMessages.length})
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {conversationMessages.length > 0
                      ? `Latest: "${(conversationMessages[conversationMessages.length - 1].message || conversationMessages[conversationMessages.length - 1].text || '').slice(0, 80)}${(conversationMessages[conversationMessages.length - 1].message || '').length > 80 ? '...' : ''}"`
                      : 'Customer and support communication thread recorded for this ticket.'}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => navigate(managerRouteBase ? `${managerRouteBase}/messages` : '/employee/messages', { state: { selectedTicketId: numericId, autoSelectTicketId: numericId } })}
                className="text-xs font-semibold gap-2 bg-[#252578] hover:bg-[#1d1d60] text-white shrink-0 cursor-pointer h-9 px-4"
              >
                <MessageSquare className="w-4 h-4" />
                <span>View conversation</span>
              </Button>
            </div>

            {/* Staff-Only Internal Notes */}
            <InternalNotesSection
              notes={ticket.internalNotes}
              onAddNote={handleAddInternalNote}
              isAdding={isAddingNote}
              userRole={user?.role}
              disabledReason={
                ticket.reassignmentRequested
                  ? 'Internal notes cannot be added while a reassignment request is pending.'
                  : null
              }
            />

            {/* Work Logs */}
            <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
              <h3 className="text-sm font-bold text-foreground uppercase tracking-wider mb-4 flex items-center gap-2">
                Work Log
                <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded-full font-bold uppercase border border-primary/20">
                  Staff Only
                </span>
              </h3>

              {savedWorkLogs.length > 0 && (
                <div className="space-y-2 mb-4 max-h-48 overflow-y-auto">
                  {savedWorkLogs.map((log, i) => (
                    <div key={i} className="bg-muted/40 border border-border rounded-lg p-3">
                      <div className="flex justify-between items-center text-xs text-muted-foreground mb-1">
                        <span className="font-bold text-primary">{String(log.log_date || '').slice(0, 10)}</span>
                        <span>{log.hours_spent}h</span>
                      </div>
                      <p className="text-sm text-foreground">{log.task_description}</p>
                    </div>
                  ))}
                </div>
              )}

              {!ticket.reassignmentRequested ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!workLogTask.trim() || !workLogHours || !workLogDate) {
                      setWorkLogError('Please fill in all fields.');
                      return;
                    }
                    setIsSavingLog(true);
                    setWorkLogError('');
                    setWorkLogSuccess('');
                    try {
                      const payload = {
                        ticket_id: numericId,
                        task_description: workLogTask.trim(),
                        hours_spent: parseFloat(workLogHours),
                        log_date: workLogDate,
                      };
                      const res = await saveWorkLog(payload);
                      // Show the saved log in place instead of reloading the page
                      // (loadTicketData swaps the whole view for the skeleton).
                      const rawLog = res?.work_log || { ...payload, created_at: new Date().toISOString() };
                      const savedLog = {
                        ...rawLog,
                        log_date: String(rawLog.log_date || payload.log_date || '').slice(0, 10),
                      };
                      setSavedWorkLogs((prev) => [savedLog, ...prev].sort((a, b) => (
                        String(b.log_date || '').localeCompare(String(a.log_date || ''))
                        || String(b.created_at || '').localeCompare(String(a.created_at || ''))
                      )));
                      setWorkLogTask('');
                      setWorkLogHours('');
                      setWorkLogDate(getManilaDateString());
                      setWorkLogSuccess('Work log saved successfully.');
                      setTimeout(() => setWorkLogSuccess(''), 3000);
                    } catch (err) {
                      const fieldError = err?.response?.data?.errors ? Object.values(err.response.data.errors).flat()[0] : null;
                      setWorkLogError(fieldError || err?.response?.data?.message || 'Failed to save work log.');
                    } finally {
                      setIsSavingLog(false);
                    }
                  }}
                  className="space-y-3"
                >
                  <textarea
                    placeholder="What did you work on? (e.g., Replaced faulty capacitor, ran diagnostics)"
                    value={workLogTask}
                    onChange={(e) => setWorkLogTask(e.target.value)}
                    rows={2}
                    disabled={isSavingLog}
                    className="w-full text-sm border border-border rounded-lg px-3 py-2.5 bg-background text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-50 resize-none"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] text-muted-foreground font-semibold uppercase tracking-wider block mb-1">
                        Hours Spent
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        max="24"
                        placeholder="e.g. 2.5"
                        value={workLogHours}
                        onChange={(e) => setWorkLogHours(e.target.value)}
                        disabled={isSavingLog}
                        className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground font-semibold uppercase tracking-wider block mb-1">
                        Date
                      </label>
                      <input
                        type="date"
                        value={workLogDate}
                        max={getManilaDateString()}
                        onChange={(e) => setWorkLogDate(e.target.value)}
                        disabled={isSavingLog}
                        className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-50"
                      />
                    </div>
                  </div>
                  {workLogError && <p className="text-xs text-destructive font-semibold">{workLogError}</p>}
                  {workLogSuccess && <p className="text-xs text-emerald-600 font-semibold">{workLogSuccess}</p>}
                  <Button
                    type="submit"
                    disabled={isSavingLog}
                    className="w-full"
                  >
                    {isSavingLog ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Saving...
                      </>
                    ) : (
                      'Save Work Log'
                    )}
                  </Button>
                </form>
              ) : (
                <p className="text-xs text-warning bg-warning/10 border border-warning/20 p-2.5 rounded-lg font-medium">
                  Work logs cannot be submitted while a reassignment request is pending.
                </p>
              )}
            </div>

            {/* Ticket Timeline */}
            <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
                  Ticket Timeline &amp; History
                </h3>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setTimelineSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="gap-1.5 text-xs text-primary"
                >
                  <ArrowUpDown className="h-3.5 w-3.5" />
                  {timelineSortOrder === 'asc' ? 'Oldest First' : 'Newest First'}
                </Button>
              </div>
              <div className="space-y-0 ml-1 py-1.5">
                {sortedTimelineEvents.map((evt, idx) => {
                  const isLast = idx === sortedTimelineEvents.length - 1;
                  return (
                    <div key={evt.id || idx} className="flex items-start gap-3.5 text-sm">
                      <div className="flex flex-col items-center self-stretch shrink-0 w-3.5">
                        <div className="w-2.5 h-2.5 rounded-full shrink-0 mt-1 border-2 border-card bg-primary" />
                        {!isLast && <div className="w-[2px] bg-border flex-1 my-0.5" />}
                      </div>
                      <div className={`flex-1 min-w-0 ${!isLast ? 'pb-4' : 'pb-1'}`}>
                        <div className="flex justify-between items-center text-xs text-muted-foreground mb-1">
                          <span className="font-bold text-primary uppercase text-[10px] tracking-wider">
                            {evt.type === 'system' ? 'System' : evt.type || 'Update'}
                          </span>
                          <span>{formatDisplayDate(evt.timestamp)}</span>
                        </div>
                        <p className="text-foreground leading-relaxed font-normal bg-muted/30 p-2.5 rounded-lg border border-border break-words whitespace-pre-wrap">
                          {evt.text}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Customer Satisfaction Feedback */}
            {(ticket.status === 'Resolved' || ticket.status === 'Closed' || hasFeedbackBeenSubmitted(ticket.id || ticket.ticket_ID)) && (
              <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
                <TicketFeedbackSection ticket={ticket} readOnly={true} />
              </div>
            )}
          </div>
        </>
      )}

      {/* Confirmation before resuming an On Hold ticket */}
      <ConfirmationModal
        isOpen={showResumeConfirm}
        onClose={() => !isResuming && setShowResumeConfirm(false)}
        loading={isResuming}
        variant="primary"
        icon={<PlayCircle className="h-6 w-6" />}
        title="Resume Ticket?"
        description={`Resume ${ticket.id || `ticket #${numericId}`} from On Hold? The ticket goes back In Progress and the SLA clock starts running again.`}
        confirmLabel="Yes, Resume Ticket"
        cancelLabel="Cancel"
        onConfirm={handleResumeTicket}
      />

      {/* Confirmation Modal for status change */}
      <ConfirmationModal
        isOpen={showStatusConfirm}
        onClose={() => setShowStatusConfirm(false)}
        loading={isSaving}
        title="Confirm Status Change"
        description={`Are you sure you want to change the status from "${ticket.status}" to "${statusDraft}"?`}
        confirmLabel={isSaving ? 'Saving...' : 'Yes, Save Changes'}
        cancelLabel="Cancel"
        onConfirm={handleStatusSave}
        isDestructive={false}
      />

      {showProofModal && (
        <ProofCompletionModal
          ticket={ticket}
          onClose={() => setShowProofModal(false)}
          onStatusChange={(id, newStatus) =>
            setTicket((prev) => ({ ...prev, status: newStatus }))
          }
          onAfterSubmit={goToListAfterResolve}
        />
      )}

      {showSermsModal && (
        <SermsReimbursementModal
          ticket={ticket}
          open={showSermsModal}
          onClose={() => {
            setShowSermsModal(false);
            refreshReimbursement();
          }}
          onReimbursementSubmitted={() => refreshReimbursement()}
        />
      )}

      <ActionErrorModal error={actionError} onClose={() => setActionError(null)} />

      <HoldRequestModal
        isOpen={showHoldRequestModal}
        ticket={ticket}
        onClose={() => setShowHoldRequestModal(false)}
        onSubmitted={async () => {
          setShowHoldRequestModal(false);
          setSuccessMessage('On Hold request sent. Customer Service will review your remark.');
          setTimeout(() => setSuccessMessage(''), 6000);
          await loadTicketData({ forceRefresh: true });
        }}
      />

      {showReassignModal && (
        <ReassignmentModal
          ticket={ticket}
          onClose={() => setShowReassignModal(false)}
          onReassignSuccess={(ticketId, reason) => {
            setTicket((prev) => ({
              ...prev,
              reassignmentRequested: true,
              reassignmentStatus: 'Pending',
              reassignmentReason: reason,
              status: 'Pending Reassignment',
              deniedReassignment: false,
              reassignmentDenied: false,
              disapprovalReason: null,
              reassignmentDenyReason: null,
            }));
            setShowReassignModal(false);
          }}
        />
      )}

      {showDelegateModal && (
        <DelegateTicketModal
          isOpen={showDelegateModal}
          onClose={() => setShowDelegateModal(false)}
          ticket={ticket}
          employees={assignableEmployees}
          onConfirmDelegate={handleConfirmDelegate}
          isDelegating={isDelegating}
        />
      )}

      {previewFile && (
        <FilePreviewModal
          file={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </div>
  );
}
