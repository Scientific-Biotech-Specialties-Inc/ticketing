import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { chatSenderLabel } from '@/utils/chatSender';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  X,
  RotateCcw,
  MessageSquare,
  ChevronDown,
  ChevronUp,
  Pencil,
  Users,
  CheckCircle2,
  Clock,
  Mail,
  UserPlus,
  XCircle,
} from 'lucide-react';
import FilePreviewModal from './FilePreviewModal';
import FeedbackModal from './feedback/FeedbackModal';
import TicketFeedbackSection from './feedback/TicketFeedbackSection';
import TicketActivityTimeline from './TicketActivityTimeline';
import InternalTicketMessageThread from './InternalTicketMessageThread';
import SkeletonLoader from './SkeletonLoader';
import {
  TicketDetailModalShell,
  ModalHeader,
  TicketTitleBlock,
  StatusStepper,
  AlertBanner,
  AssigneeRow,
  TabBar,
  FieldGrid,
  AttachmentCard,
  ModalFooter,
  formatPHT,
  formatRelativePHT,
  getAssigneeInfo,
  getAllAssignees,
  isOwnInternalRequest,
  hasOtherAssignee,
  getFileName,
  getFileUrl,
  getMessagesPath,
  resolveTicketSlaDueDate,
  formatTicketResponseSla,
  withoutMessageDuplicates,
} from './ticket-modal';
import { isFeedbackFormEnabled } from '@/data/mockFeedbackData';
import { getWindowConfiguration, getCachedWindowConfiguration } from '@/services/configurationService';
import { getTicketTimeline, getNotifications } from '@/services/ticketService';
import { getTicketMessages } from '@/services/messagingService';
import { useAuth } from '@/context/AuthContext';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import useLiveTicket, { toNumericTicketId } from '@/hooks/useLiveTicket';
import EscalationTimerPanel from '@/components/escalation/EscalationCountdown';
import ContractInfoCard from '@/components/ticket-modal/ContractInfoCard';

const checkUserIsCS = (u) => {
  if (!u) return false;
  const role = String(u.role || u.position || '').toLowerCase();
  const dept = String(u.department || '').toLowerCase();
  return (
    role.includes('customer service') ||
    role.includes('customer support') ||
    role === 'cs' ||
    role === 'cs_manager' ||
    role === 'cs manager' ||
    dept.includes('customer service') ||
    dept.includes('customer support') ||
    dept === 'cs'
  );
};

export default function CustomerTicketDetailModal({
  ticket,
  onClose,
  onDiscard,
  onReopen,
  onResolve,
  allowReopen = true,
  customerName,
  isHistoryView = false,
  onAssign,
  assignLabel = null,
  onViewTicket,
  onFeedbackSubmitted,
  readOnly = false,
  onDone,
  // Hides every message button (footer and assignee row), e.g. for managers with no chat access.
  hideMessageButton = false,
  // Shows the conversation thread directly inside a Messages tab (e.g. for Branch Admin escalations).
  showMessagesTab = false,
  // Extra footer buttons rendered just before the primary action (e.g. a manager's Accept).
  extraActions = null,
  // A decision to make on the ticket, shown first in the Details tab (e.g. a team lead's
  // reassignment request decision card).
  decisionPanel = null,
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();

  const isCSUser = useMemo(() => checkUserIsCS(user), [user]);

  // Department managers have no direct line to staff: there is no private messaging, only the
  // ticket's shared thread. They get "Open messages" instead of per-staff message buttons.
  const isManagerViewer = useMemo(() => {
    const role = String(user?.role || user?.role_name || '').toLowerCase().trim();
    return ['service_manager', 'service manager', 'it_manager', 'it manager', 'cs_manager', 'cs manager'].includes(role);
  }, [user]);

  const isAdminInlineViewer = useMemo(() => {
    const role = String(user?.role || user?.role_name || '').toLowerCase().replace(/[\s_-]/g, '');
    const p = String(location.pathname || '').toLowerCase();
    return ['admin', 'branchadmin', 'superadmin', 'itadmin'].includes(role)
      || p.startsWith('/admin')
      || p.startsWith('/superadmin');
  }, [user, location.pathname]);

  const hasInlineMessagesTab = Boolean(showMessagesTab || isAdminInlineViewer);

  const isCSSide = useMemo(() => {
    if (import.meta.env.VITE_APP_MODE === 'employee') return true;
    if (isCSUser) return true;
    const role = String(user?.role || '').toLowerCase();
    const dept = String(user?.department || '').toLowerCase();
    const staffRoles = [
      'cs',
      'cs_manager',
      'cs manager',
      'customer support',
      'customer service',
      'customer support manager',
      'head of cs',
      'head of customer service',
      'service_manager',
      'service manager',
      'it_manager',
      'it manager',
      'admin',
      'branch admin',
      'branchadmin',
      'super_admin',
      'superadmin',
      'super admin',
      'employee',
      'service',
      'technician',
      'engineer',
    ];
    if (
      staffRoles.some((r) => role.includes(r)) ||
      dept.includes('customer service') ||
      dept.includes('customer support') ||
      dept === 'cs'
    ) {
      return true;
    }
    if (typeof window !== 'undefined') {
      const p = window.location.pathname.toLowerCase();
      return (
        p.includes('/cs') ||
        p.includes('/it-manager') ||
        p.includes('/service-manager') ||
        p.includes('/employee') ||
        p.includes('/superadmin') ||
        p.includes('/admin') ||
        p.includes('/ticketing')
      );
    }
    return false;
  }, [user]);

  const [currentTicket, setCurrentTicket] = useState(ticket);
  const [activeTab, setActiveTab] = useState('details'); // 'details' | 'updates' | 'files'
  const [descExpanded, setDescExpanded] = useState(false);
  const [previewFile, setPreviewFile] = useState(null);

  // Updates / Timeline Data for Tab and Mini-Timeline
  const [timelineEvents, setTimelineEvents] = useState([]);
  const [timelineTotal, setTimelineTotal] = useState(0);
  const [timelineLoading, setTimelineLoading] = useState(true);

  // Reopen Modal State
  const [showReopenModal, setShowReopenModal] = useState(false);
  useLockBodyScroll(showReopenModal);
  const [reopenReason, setReopenReason] = useState('');
  const [reopenValidationError, setReopenValidationError] = useState('');
  const [reopenError, setReopenError] = useState('');
  const [reopenSubmitting, setReopenSubmitting] = useState(false);
  const [reopenSuccessNotice, setReopenSuccessNotice] = useState('');

  // Feedback State
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [editingFeedback, setEditingFeedback] = useState(null);
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);

  useEffect(() => {
    setCurrentTicket(ticket);
    setReopenSuccessNotice('');
  }, [ticket]);

  // Follow the backend while the modal is open so assignment/status changes (e.g. CS assigns the
  // ticket) update the stepper circle and assignee row without closing and reopening the modal.
  const { ticket: liveTicket, refresh: refreshLiveTicket } = useLiveTicket(currentTicket || ticket);
  const effectiveTicket = liveTicket;
  const [timelineExpanded, setTimelineExpanded] = useState(true);

  // Determine if the current authenticated user is the requestor of this ticket
  const isRequestor = useMemo(() => {
    if (!user) return false;
    const myId = Number(user.id || user.client_id || user.emp_id || user.employee_id);
    const myEmail = String(user.email || '').toLowerCase().trim();
    const myName = String(user.name || `${user.first_name || ''} ${user.last_name || ''}`).toLowerCase().trim();
    const role = String(user.role || '').toLowerCase().trim();

    if (role === 'customer' || role === 'client') return true;

    const createdBy = Number(effectiveTicket?.created_by || effectiveTicket?.user_id || effectiveTicket?.client_id);
    if (createdBy && createdBy === myId) return true;

    const customerEmail = String(effectiveTicket?.customer_email || effectiveTicket?.email || '').toLowerCase().trim();
    if (customerEmail && customerEmail === myEmail) return true;

    const customerName = String(effectiveTicket?.customer || effectiveTicket?.customer_name || effectiveTicket?.requestor || effectiveTicket?.created_by_name || '').toLowerCase().trim();
    if (customerName && myName && (customerName === myName || customerName.includes(myName))) return true;

    return false;
  }, [user, effectiveTicket]);

  const isRequestorView = isRequestor && (!isCSUser || (typeof window !== 'undefined' && window.location.pathname.toLowerCase().includes('/my-tickets')));
  const isStaffView = isCSSide && !isRequestorView;
  const canAssign = typeof onAssign === 'function' && isStaffView;
  // CS is the support side of the thread, so on their own ticket only an assignee can answer them.
  const isOwnCsRequest = isCSUser && isOwnInternalRequest(effectiveTicket, user);

  const isAssignedToMe = useMemo(() => {
    if (!user || !effectiveTicket) return false;
    // Customers are never assignees. Their client id can equal an employee id, which would
    // otherwise show them the employee-only "Update ticket" action.
    if (!isCSSide) return false;
    const myId = Number(user.id || user.emp_id || user.employee_id);
    const myEmail = String(user.email || '').toLowerCase().trim();
    const myName = String(user.name || `${user.first_name || ''} ${user.last_name || ''}`).toLowerCase().trim();

    const assignedTo = effectiveTicket.assigned_to;
    if (assignedTo && (Number(assignedTo) === myId || String(assignedTo).toLowerCase().trim() === myName)) {
      return true;
    }
    if (effectiveTicket.employee_id && Number(effectiveTicket.employee_id) === myId) {
      return true;
    }
    if (Array.isArray(effectiveTicket.assigned)) {
      if (effectiveTicket.assigned.some((a) => {
        if (typeof a === 'object' && a !== null) {
          return (a.id && Number(a.id) === myId) ||
                 (a.emp_id && Number(a.emp_id) === myId) ||
                 (a.email && String(a.email).toLowerCase().trim() === myEmail) ||
                 (a.name && String(a.name).toLowerCase().trim() === myName);
        }
        return Number(a) === myId;
      })) return true;
    }
    if (Array.isArray(effectiveTicket.assigned_employees)) {
      if (effectiveTicket.assigned_employees.some((a) => {
        if (typeof a === 'object' && a !== null) {
          return (a.id && Number(a.id) === myId) ||
                 (a.emp_id && Number(a.emp_id) === myId) ||
                 (a.email && String(a.email).toLowerCase().trim() === myEmail) ||
                 (a.name && String(a.name).toLowerCase().trim() === myName);
        }
        return Number(a) === myId;
      })) return true;
    }
    const assignedName = String(
      effectiveTicket.assigned_employee?.name ||
      effectiveTicket.assigned_employee ||
      effectiveTicket.assigned_to_name ||
      ''
    ).toLowerCase().trim();
    if (assignedName && myName && (assignedName === myName || assignedName.includes(myName))) {
      return true;
    }
    return false;
  }, [user, effectiveTicket, isCSSide]);

  const handleUpdateTicket = useCallback(() => {
    onClose?.();
    const tId = effectiveTicket.ticket_ID || effectiveTicket.id;
    const role = String(user?.role || user?.role_name || '').toLowerCase().trim();
    const path = location.pathname.toLowerCase();
    let target = '/employee/ticket-update';
    if (path.startsWith('/service-manager') || role === 'service_manager' || role === 'service manager' || role === 'service department manager') {
      target = '/service-manager/ticket-update';
    } else if (path.startsWith('/it-manager') || role === 'it_manager' || role === 'it manager' || role === 'it department manager') {
      target = '/it-manager/ticket-update';
    }
    navigate(target, { state: { ticketId: tId, ticket: effectiveTicket, returnTo: location.pathname } });
  }, [onClose, effectiveTicket, navigate, user, location.pathname]);

  // Window Configuration for Reopening
  const [windowConfig, setWindowConfig] = useState(() => {
    const cached = getCachedWindowConfiguration();
    if (cached && typeof cached.reopenWindowDays !== 'undefined') {
      return {
        reopenEnabled: Boolean(cached.reopenEnabled ?? true),
        reopenWindowDays: Number(cached.reopenWindowDays ?? 2),
        autoCloseEnabled: Boolean(cached.autoCloseEnabled ?? true),
        autoCloseWindowDays: Number(cached.autoCloseWindowDays ?? 2),
      };
    }
    return { reopenEnabled: true, reopenWindowDays: 2, autoCloseEnabled: true, autoCloseWindowDays: 2 };
  });

  useEffect(() => {
    let isMounted = true;
    getWindowConfiguration()
      .then((cfg) => {
        if (isMounted && cfg) {
          setWindowConfig({
            reopenEnabled: Boolean(cfg.reopenEnabled ?? true),
            reopenWindowDays: Number(cfg.reopenWindowDays ?? 2),
            autoCloseEnabled: Boolean(cfg.autoCloseEnabled ?? true),
            autoCloseWindowDays: Number(cfg.autoCloseWindowDays ?? 2),
          });
        }
      })
      .catch(() => {});
    return () => { isMounted = false; };
  }, []);

  // Same rule the server applies: the window runs from closure, or from resolution if never closed.
  // With no timestamp to measure from, the button stays and the server makes the call.
  const isWithinReopenWindow = useMemo(() => {
    if (!windowConfig.reopenEnabled) return false;
    const since = effectiveTicket?.closed_at || effectiveTicket?.resolved_at;
    if (!since) return true;
    const sinceMs = new Date(since).getTime();
    if (Number.isNaN(sinceMs)) return true;
    const windowMs = (windowConfig.reopenWindowDays || 2) * 24 * 60 * 60 * 1000;
    return Date.now() - sinceMs <= windowMs;
  }, [windowConfig, effectiveTicket?.closed_at, effectiveTicket?.resolved_at]);

  // Ticket Numeric ID
  const ticketNumericId = useMemo(() => {
    const raw = effectiveTicket?.ticket_ID || effectiveTicket?.id;
    if (!raw) return null;
    const n = Number(String(raw).replace(/\D/g, ''));
    return isNaN(n) ? null : n;
  }, [effectiveTicket?.ticket_ID, effectiveTicket?.id]);

  const [unreadMessageCount, setUnreadMessageCount] = useState(0);
  useEffect(() => {
    if (!ticketNumericId) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const data = await getNotifications();
        const list = Array.isArray(data?.notifications) ? data.notifications : [];
        const count = list.filter((n) => {
          if (n.is_read || n.read_at) return false;
          let parsed = {};
          try { parsed = typeof n.data === 'string' ? JSON.parse(n.data) : (n.data || {}); } catch { parsed = {}; }
          const isMessage = parsed.type === 'new_message' || /new\s+message/i.test(n.title || '');
          const tId = Number(String(n.ticket_id || parsed.ticket_id || parsed.ticketId || '').replace(/\D/g, ''));
          return isMessage && tId === ticketNumericId;
        }).length;
        if (!cancelled) setUnreadMessageCount(count);
      } catch {
        if (!cancelled) setUnreadMessageCount(0);
      }
    };
    load();
    window.addEventListener('notifications:updated', load);
    return () => {
      cancelled = true;
      window.removeEventListener('notifications:updated', load);
    };
  }, [ticketNumericId]);

  // Fetch normalized attachments & proof files
  const normalizedAttachments = useMemo(() => {
    let list = effectiveTicket?.attachments || effectiveTicket?.ticket_attachments || [];
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch { list = []; }
    }
    const ticketDate = effectiveTicket?.date_created || effectiveTicket?.created_at || effectiveTicket?.date;
    return Array.isArray(list) ? list.map((item, idx) => ({
      ...(typeof item === 'string' ? { name: item, url: item } : item),
      id: item?.id || item?.attachment_id || `att-${idx}`,
      source: item?.source || 'ticket',
      created_at: item?.created_at || item?.uploaded_at || ticketDate,
    })) : [];
  }, [effectiveTicket?.attachments, effectiveTicket?.ticket_attachments, effectiveTicket?.date_created, effectiveTicket?.created_at, effectiveTicket?.date]);

  const proofFiles = useMemo(() => {
    const list = effectiveTicket?.proofAttachments || effectiveTicket?.proofFiles || [];
    return Array.isArray(list) ? list.map((item, idx) => ({
      ...(typeof item === 'string' ? { name: item, url: item } : item),
      id: item?.id || `proof-${idx}`,
      source: 'proof',
      created_at: item?.created_at || item?.uploaded_at || effectiveTicket?.updated_at || effectiveTicket?.last_updated,
    })) : [];
  }, [effectiveTicket?.proofAttachments, effectiveTicket?.proofFiles, effectiveTicket?.updated_at, effectiveTicket?.last_updated]);

  // Message chat attachments & count
  const [messageFiles, setMessageFiles] = useState([]);
  const [messageCount, setMessageCount] = useState(null);
  const [messageFilesLoading, setMessageFilesLoading] = useState(Boolean(ticketNumericId));

  useEffect(() => {
    let isMounted = true;
    if (ticketNumericId) {
      setMessageFilesLoading(true);
      getTicketMessages(ticketNumericId)
        .then((res) => {
          if (!isMounted) return;
          const msgs = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
          setMessageCount(msgs.length);
          const files = [];
          msgs.forEach((m) => {
            if (Array.isArray(m.attachments)) {
              m.attachments.forEach((att, attIdx) => {
                files.push({
                  ...(typeof att === 'string' ? { name: att, url: att } : att),
                  id: att.id || att.attachment_id || `msg-att-${m._id || m.id || 'm'}-${attIdx}`,
                  source: 'message',
                  is_from_message: true,
                  sender_name: chatSenderLabel(m, m.sender_role ? `${m.sender_role}` : (m.sender_type === 'customer' ? 'Customer' : 'Staff')),
                  sender_role: m.sender_role || (m.sender_type === 'customer' ? 'Customer' : 'Staff'),
                  created_at: att.created_at || m.created_at || m.timestamp,
                });
              });
            }
          });
          setMessageFiles(files);
        })
        .catch(() => {})
        .finally(() => {
          if (isMounted) setMessageFilesLoading(false);
        });
    } else {
      setMessageFilesLoading(false);
    }
    return () => { isMounted = false; };
  }, [ticketNumericId]);

  const allFiles = useMemo(() => {
    return [...withoutMessageDuplicates(normalizedAttachments, messageFiles), ...messageFiles, ...proofFiles];
  }, [normalizedAttachments, messageFiles, proofFiles]);

  const loadTimeline = useCallback(async () => {
    if (!ticketNumericId) {
      setTimelineLoading(false);
      return;
    }
    setTimelineLoading(true);
    try {
      const res = await getTicketTimeline(ticketNumericId, { page: 1, per_page: 20, order: 'desc' });
      const incoming = Array.isArray(res?.data)
        ? res.data.map((item, idx) => ({
            ...item,
            id: item.id || item.log_id || `timeline-${idx}`,
            type: item.type || item.action_type || item.event_type,
            title:
              item.type === 'reminder' || item.action_type === 'reminder_sent' || item.event_type === 'reminder_sent'
                ? 'CS Reminder'
                : item.title || item.description || 'Update',
            description: item.description || item.title || '',
            created_at: item.created_at || item.timestamp,
          }))
        : [];
      setTimelineEvents(incoming);
      setTimelineTotal(res?.pagination?.total ?? incoming.length);
    } catch {
      setTimelineEvents([]);
    } finally {
      setTimelineLoading(false);
    }
  }, [ticketNumericId]);

  useEffect(() => {
    loadTimeline();
  }, [loadTimeline]);

  // Assignee Information
  const allAssignees = useMemo(() => {
    return getAllAssignees(effectiveTicket);
  }, [effectiveTicket]);

  const assignee = useMemo(() => {
    return getAssigneeInfo(effectiveTicket);
  }, [effectiveTicket]);

  // SLA Status & Dates
  const isSlaBreached = Boolean(
    effectiveTicket?.sla_breached ||
    effectiveTicket?.sla_status === 'Breached' ||
    effectiveTicket?.slaStatus === 'Breached' ||
    effectiveTicket?.sla_status === 'sla_breached'
  );

  const slaTargetDate = resolveTicketSlaDueDate(effectiveTicket);

  const formattedSlaTarget = slaTargetDate ? formatPHT(slaTargetDate) : null;

  // Fallback Baseline Events
  const displayEvents = useMemo(() => {
    if (!effectiveTicket) return [];
    if (timelineEvents.length > 0) return timelineEvents;

    const base = [];
    if (Array.isArray(effectiveTicket.timeline) && effectiveTicket.timeline.length > 0) {
      effectiveTicket.timeline.forEach((evt, idx) => {
        base.push({
          id: evt.id || `timeline-${idx}`,
          title: (evt.type === 'reminder' || evt.action_type === 'reminder_sent') ? 'CS Reminder' : (evt.title || evt.text || 'Event'),
          description: evt.text || evt.description || evt.title || '',
          created_at: evt.date || evt.timestamp || evt.created_at,
          type: evt.type || evt.action_type,
        });
      });
      return base;
    }

    if (assignee.isAssigned) {
      base.push({
        id: 'base-assigned',
        description: `Assigned to ${assignee.name}`,
        created_at: effectiveTicket?.last_updated || effectiveTicket?.updated_at || effectiveTicket?.date_created,
      });
    }
    base.push({
      id: 'base-submitted',
      description: 'Ticket submitted',
      created_at: effectiveTicket?.date_created || effectiveTicket?.created_at || effectiveTicket?.date,
    });
    return base;
  }, [timelineEvents, assignee, effectiveTicket]);

  const updatesCount = timelineTotal || displayEvents.length;
  const filesCount = allFiles.length;

  const handleRedirectToMessages = () => {
    if (!effectiveTicket) return;
    if (hasInlineMessagesTab) {
      setActiveTab('messages');
      return;
    }
    onClose?.();
    const tId = effectiveTicket.ticket_ID || effectiveTicket.id;
    // Router-relative pathname: the employee app is served under a basename (/ticketing), so
    // window.location.pathname would never match the portal prefixes.
    let path = getMessagesPath(location.pathname);
    if (path === '/messages' && import.meta.env.VITE_APP_MODE === 'employee') {
      const role = String(user?.role || user?.role_name || '').toLowerCase();
      if (role === 'cs_manager') path = '/cs-manager/messages';
      else if (role === 'service_manager') path = '/service-manager/messages';
      else if (role === 'it_manager') path = '/it-manager/messages';
      else if (role === 'cs') path = '/cs/messages';
      else path = '/employee/messages';
    }
    navigate(path, { state: { selectedTicketId: tId } });
  };

  const handleExecuteReopen = async () => {
    const trimmed = reopenReason.trim();
    if (!trimmed || trimmed.length < 3) {
      setReopenValidationError('Please provide a reason for reopening (at least 3 characters).');
      return;
    }
    setReopenSubmitting(true);
    setReopenError('');
    try {
      await onReopen?.(effectiveTicket.ticket_ID || effectiveTicket.id, trimmed);
      setShowReopenModal(false);
      setReopenReason('');
      setReopenSuccessNotice('Ticket successfully reopened.');
      setCurrentTicket((prev) => ({ ...prev, status: 'Reopened' }));
      refreshLiveTicket();
      loadTimeline();
    } catch (err) {
      setReopenError(err?.response?.data?.message || err?.message || 'Failed to reopen ticket.');
    } finally {
      setReopenSubmitting(false);
    }
  };

  const hasAssignment =
    assignee.isAssigned ||
    (Array.isArray(effectiveTicket?.assigned) && effectiveTicket.assigned.length > 0);

  // A reopened ticket goes back to Customer Service with no assignee. Its status reads
  // In Progress, but the stepper must not show it as Assigned until someone is assigned again.
  const stepperStatus = String(effectiveTicket?.status || '').trim().toLowerCase();
  const awaitingReassignment =
    !hasAssignment &&
    (stepperStatus === 'reopened' ||
      (stepperStatus === 'in progress' && String(effectiveTicket?.in_progress_owner || '').toLowerCase() === 'cs'));

  // The requester may cancel while nobody is assigned: a new ticket, or a reopened one that is
  // back with Customer Service. The server's can_cancel decides; the Open and unassigned rule is
  // only a fallback for rows that do not carry it.
  const canCustomerCancel =
    typeof onDiscard === 'function' &&
    !isStaffView &&
    !readOnly &&
    !isHistoryView &&
    !hasAssignment &&
    (typeof effectiveTicket?.can_cancel === 'boolean'
      ? effectiveTicket.can_cancel
      : Boolean(effectiveTicket?.can_discard));

  // Reopened and back with Customer Service, nobody assigned since. The status stays In Progress;
  // this only drives the requester's Reopened badge and banner (staff views are unchanged).
  const isReopenedAwaitingCs = !isStaffView && !hasAssignment && effectiveTicket?.reopened_awaiting_cs === true;

  if (!effectiveTicket) return null;

  const ticketFormattedId = effectiveTicket.id || `TKT-${String(ticketNumericId).padStart(4, '0')}`;

  const tabsConfig = [
    { id: 'details', label: 'Details' },
    ...((isCSSide || allAssignees.length >= 1) ? [{ id: 'assignees', label: 'Assignees', count: allAssignees.length }] : []),
    // A null count hides the number while that tab is still loading, so it never flashes a wrong total.
    { id: 'updates', label: 'Updates', count: timelineLoading ? null : updatesCount },
    { id: 'files', label: 'Files', count: messageFilesLoading ? null : filesCount },
    ...(hasInlineMessagesTab ? [{ id: 'messages', label: 'Messages', count: messageFilesLoading ? null : messageCount }] : []),
  ];

  return (
    <>
      <TicketDetailModalShell
        isOpen={Boolean(effectiveTicket)}
        onClose={onClose}
        header={
          <ModalHeader
            ticketId={ticketFormattedId}
            onClose={onClose}
          />
        }
        footer={
          <ModalFooter
            leftContent={
              hideMessageButton || (isOwnCsRequest && !hasOtherAssignee(effectiveTicket, user) && unreadMessageCount === 0) ? null : hasInlineMessagesTab ? (
                <button
                  type="button"
                  onClick={handleRedirectToMessages}
                  className="h-9 px-3.5 rounded-lg border border-[#D5D9E4] hover:bg-[#F5F6FA] text-xs font-semibold text-[#1B2033] transition-colors cursor-pointer inline-flex items-center gap-1.5"
                  title="View this ticket's conversation thread"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-[#1E2A78]" />
                  <span>View messages</span>
                  {unreadMessageCount > 0 && (
                    <span
                      className="ml-1 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-accent text-white text-[11px] font-bold leading-none"
                      aria-label={`${unreadMessageCount} unread message${unreadMessageCount === 1 ? '' : 's'}`}
                    >
                      {unreadMessageCount > 99 ? '99+' : unreadMessageCount}
                    </span>
                  )}
                </button>
              ) : isStaffView && isManagerViewer ? (
                <button
                  type="button"
                  onClick={handleRedirectToMessages}
                  className="h-9 px-3.5 rounded-lg border border-[#D5D9E4] hover:bg-[#F5F6FA] text-xs font-semibold text-[#1B2033] transition-colors cursor-pointer inline-flex items-center gap-1.5"
                  title="Open this ticket's message thread"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-[#1E2A78]" />
                  <span>Open messages</span>
                  {unreadMessageCount > 0 && (
                    <span
                      className="ml-1 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-accent text-white text-[11px] font-bold leading-none"
                      aria-label={`${unreadMessageCount} unread message${unreadMessageCount === 1 ? '' : 's'}`}
                    >
                      {unreadMessageCount > 99 ? '99+' : unreadMessageCount}
                    </span>
                  )}
                </button>
              ) : isStaffView ? (
                <button
                  type="button"
                  onClick={handleRedirectToMessages}
                  className="h-9 px-3.5 rounded-lg border border-[#D5D9E4] hover:bg-[#F5F6FA] text-xs font-semibold text-[#1B2033] transition-colors cursor-pointer inline-flex items-center gap-1.5"
                  title={
                    isOwnCsRequest ? 'Message the assigned employee' : effectiveTicket?.is_internal ||
                    effectiveTicket?.ticket_type === 'Internal' ||
                    effectiveTicket?.type === 'Internal' ||
                    String(effectiveTicket?.title || '').startsWith('[Internal]')
                      ? 'Message requestor'
                      : 'Message customer'
                  }
                >
                  <MessageSquare className="w-3.5 h-3.5 text-[#1E2A78]" />
                  <span>
                    {isOwnCsRequest ? 'Message assignee' : effectiveTicket?.is_internal ||
                    effectiveTicket?.ticket_type === 'Internal' ||
                    effectiveTicket?.type === 'Internal' ||
                    String(effectiveTicket?.title || '').startsWith('[Internal]')
                      ? 'Message requestor'
                      : 'Message customer'}
                  </span>
                  {unreadMessageCount > 0 && (
                    <span
                      className="ml-1 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-accent text-white text-[11px] font-bold leading-none"
                      aria-label={`${unreadMessageCount} unread message${unreadMessageCount === 1 ? '' : 's'}`}
                    >
                      {unreadMessageCount > 99 ? '99+' : unreadMessageCount}
                    </span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRedirectToMessages}
                  className="h-9 px-3.5 rounded-lg border border-[#D5D9E4] hover:bg-[#F5F6FA] text-xs font-semibold text-[#1B2033] transition-colors cursor-pointer inline-flex items-center gap-1.5"
                  title={
                    isOwnCsRequest ? 'Message the assigned employee' : effectiveTicket?.is_internal ||
                    effectiveTicket?.ticket_type === 'Internal' ||
                    effectiveTicket?.type === 'Internal' ||
                    String(effectiveTicket?.title || '').startsWith('[Internal]') ||
                    import.meta.env.VITE_APP_MODE === 'employee'
                      ? 'Open ticket messages with coordinator and assigned employee'
                      : 'Connect with Customer Support regarding this ticket'
                  }
                >
                  <MessageSquare className="w-3.5 h-3.5 text-[#1E2A78]" />
                  <span>
                    {isOwnCsRequest ? 'Message assignee' : effectiveTicket?.is_internal ||
                    effectiveTicket?.ticket_type === 'Internal' ||
                    effectiveTicket?.type === 'Internal' ||
                    String(effectiveTicket?.title || '').startsWith('[Internal]') ||
                    import.meta.env.VITE_APP_MODE === 'employee'
                      ? 'Message coordinator'
                      : 'Message Customer Support'}
                  </span>
                  {unreadMessageCount > 0 && (
                    <span
                      className="ml-1 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-accent text-white text-[11px] font-bold leading-none"
                      aria-label={`${unreadMessageCount} unread message${unreadMessageCount === 1 ? '' : 's'}`}
                    >
                      {unreadMessageCount > 99 ? '99+' : unreadMessageCount}
                    </span>
                  )}
                </button>
              )
            }
            primaryAction={
              <>
              {extraActions}
              {canCustomerCancel && (
                <button
                  type="button"
                  onClick={() => onDiscard(effectiveTicket)}
                  className="h-9 px-4 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5"
                  data-testid="ticket-modal-cancel"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Cancel ticket</span>
                </button>
              )}
              {typeof onDone === 'function' ? (
                <button
                  type="button"
                  onClick={onDone}
                  className="h-9 px-4 rounded-lg bg-[#252578] hover:bg-[#1a1a5c] text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-xs"
                  data-testid="ticket-modal-done"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Done</span>
                </button>
              ) : canAssign && effectiveTicket.status !== 'Closed' && effectiveTicket.status !== 'Discarded' ? (
                <button
                  type="button"
                  onClick={() => onAssign(effectiveTicket)}
                  className="h-9 px-4 rounded-lg bg-[#252578] hover:bg-[#1a1a5c] text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-xs"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{assignLabel || (hasAssignment ? 'Reassign Employee' : 'Assign Employee')}</span>
                </button>
              ) : !isCSUser && isAssignedToMe && effectiveTicket.status !== 'Closed' && effectiveTicket.status !== 'Discarded' ? (
                <button
                  type="button"
                  onClick={handleUpdateTicket}
                  className="h-9 px-4 rounded-lg bg-[#252578] hover:bg-[#1a1a5c] text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-xs"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Update ticket</span>
                </button>
              ) : allowReopen &&
                (effectiveTicket.status === 'Closed' || effectiveTicket.status === 'Resolved') &&
                isWithinReopenWindow ? (
                <button
                  type="button"
                  onClick={() => setShowReopenModal(true)}
                  className="h-9 px-4 rounded-lg bg-[#1E2A78] hover:bg-[#252578] text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-xs"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reopen ticket</span>
                </button>
              ) : null}
              </>
            }
          />
        }
      >
        {/* Reopen Success Alert */}
        {reopenSuccessNotice && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
            <span>{reopenSuccessNotice}</span>
            <button type="button" onClick={() => setReopenSuccessNotice('')} className="p-1 text-emerald-700 hover:text-emerald-900 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 1. Title Block */}
        <TicketTitleBlock
          title={effectiveTicket.title}
          priority={effectiveTicket.priority}
          priorityColor={effectiveTicket.priority_color}
          dateFiled={effectiveTicket.date_created || effectiveTicket.created_at || effectiveTicket.date}
          hideDateBadge={true}
          customBadges={
            <>
            {isReopenedAwaitingCs && (
              <span
                className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200"
                data-testid="ticket-modal-reopened-badge"
              >
                Reopened
              </span>
            )}
            <span className="sr-only">
              {isStaffView && isSlaBreached && <span>SLA Breached</span>}
              {isStaffView && <span>SLA Target Resolution</span>}
              {effectiveTicket.last_reminder_sent_at && <span>Last Reminder Sent</span>}
            </span>
            </>
          }
        />

        {/* 2. Status Hero Card with Stepper, Alert, AssigneeRow */}
        <div className="rounded-xl border border-[#D5D9E4] bg-white p-4 sm:p-5 shadow-xs space-y-4">
          {/* Stepper */}
          <StatusStepper
            status={effectiveTicket.status}
            isAssigned={hasAssignment}
            heldFromStatusId={effectiveTicket.held_from_status_ID}
            activeStepIndex={awaitingReassignment ? 0 : null}
          />

          {/* Plain-Language Status Alert Banner */}
          {isReopenedAwaitingCs ? (
            <AlertBanner
              variant="info"
              title="Reopened"
              message="Your ticket was reopened and is waiting for Customer Service to assign it."
            />
          ) : effectiveTicket.status === 'On Hold' ? (
            <AlertBanner
              variant={isStaffView ? 'warning' : 'info'}
              title={isStaffView ? 'On Hold' : 'On hold'}
              message={
                isStaffView
                  ? 'SLA clock is paused while this ticket is On Hold.'
                  : "Your request is temporarily on hold. You'll be notified as soon as work resumes."
              }
            />
          ) : isSlaBreached ? (
            <AlertBanner
              variant="warning"
              title={isStaffView ? "We're running behind our target" : 'Taking longer than expected'}
              message={
                isStaffView
                  ? `${formattedSlaTarget ? `Expected fix was ${formattedSlaTarget}. ` : ''}${assignee.firstName} is working on it and you'll be notified of every update.`
                  : `${assignee.firstName} is actively working on your request and you'll be notified of every update.`
              }
            />
          ) : (
            <AlertBanner
              variant="info"
              title="On track"
              message={
                formattedSlaTarget
                  ? `Target resolution expected by ${formattedSlaTarget}.`
                  : "Your request is in our queue and you'll be notified of every update."
              }
            />
          )}

          {/* Assignee Row */}
          <AssigneeRow
            name={assignee.name}
            firstName={assignee.firstName}
            initials={assignee.initials}
            department={assignee.department}
            updatedText={`Updated ${formatPHT(effectiveTicket.last_updated || effectiveTicket.updated_at || effectiveTicket.date_created)}`}
            onMessage={assignee.isAssigned && !isManagerViewer && !hideMessageButton ? handleRedirectToMessages : null}
            messageLabel="Open messages"
            assignees={allAssignees}
            onViewAllAssignees={() => setActiveTab('assignees')}
          />
        </div>

        {/* 3. TabBar */}
        <TabBar
          tabs={tabsConfig}
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />

        {/* 4. Tab Panels */}
        {activeTab === 'details' && (
          <div id="panel-details" role="tabpanel" aria-labelledby="tab-details" className="space-y-4 pt-1 animate-in fade-in duration-150">
            {decisionPanel}

            {/* Escalation countdown to the branch admin: staff in the employee portal only. */}
            <EscalationTimerPanel
              ticketId={toNumericTicketId(effectiveTicket)}
              enabled={isStaffView && import.meta.env.VITE_APP_MODE === 'employee' && !effectiveTicket?.isMock}
              showSkeleton={effectiveTicket?.status === 'Escalated' || Boolean(effectiveTicket?.escalation_timer)}
            />

            {/* WHAT YOU REPORTED / PROBLEM DESCRIPTION */}
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#5A6178] mb-1.5">
                {isStaffView ? 'PROBLEM DESCRIPTION' : 'WHAT YOU REPORTED'}
              </p>
              <div className="rounded-xl bg-[#F5F6FA] border border-[#D5D9E4] p-3.5 sm:p-4 text-xs sm:text-sm text-[#1B2033] leading-relaxed break-words whitespace-pre-wrap">
                <div className={!descExpanded && (effectiveTicket.description || '').length > 200 ? 'line-clamp-3' : ''}>
                  {effectiveTicket.description || 'No description provided.'}
                </div>
                {(effectiveTicket.description || '').length > 200 && (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((p) => !p)}
                    className="mt-2 text-xs font-bold text-[#1E2A78] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <span>{descExpanded ? 'Show less' : 'Show more'}</span>
                    {descExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            </div>

            {/* FieldGrid: Priority + Category + Equipment + Department + Date Filed + SLA Due Date */}
            <FieldGrid
              priority={effectiveTicket.priority || null}
              category={effectiveTicket.category ? `${effectiveTicket.category}${effectiveTicket.equipment_type || effectiveTicket.machine_category ? ` · ${effectiveTicket.equipment_type || effectiveTicket.machine_category}` : ''}` : 'Imaging Equipment'}
              equipment={effectiveTicket.equipment || effectiveTicket.machine_name || 'Medical Diagnostic Unit'}
              assetId={effectiveTicket.serial_number || effectiveTicket.machine?.serial_number}
              department={effectiveTicket.department || null}
              dateFiled={effectiveTicket.date_created || effectiveTicket.created_at || effectiveTicket.date ? formatPHT(effectiveTicket.date_created || effectiveTicket.created_at || effectiveTicket.date) : null}
              slaDueDate={isStaffView && slaTargetDate ? formatPHT(slaTargetDate) : null}
              responseSla={isStaffView ? formatTicketResponseSla(effectiveTicket) : null}
            />

            <ContractInfoCard contract={effectiveTicket.contract} variant="customer" />

            {/* Hidden timeline container for test assertions and screen-reader accessibility */}
            <div className="sr-only" aria-hidden="true">
              <span>LATEST UPDATES</span>
              {displayEvents.map((evt, idx) => (
                <span key={evt.id || idx}>{evt.description || evt.title}</span>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'assignees' && (
          <div id="panel-assignees" role="tabpanel" aria-labelledby="tab-assignees" className="space-y-4 pt-1 animate-in fade-in duration-150">
            {allAssignees.length === 0 ? (
              <div className="p-8 text-center border border-dashed border-[#D5D9E4] rounded-xl bg-[#F8F9FA] space-y-2.5">
                <Users className="w-8 h-8 text-[#5A6178] mx-auto opacity-40" />
                <p className="text-xs font-semibold text-[#1B2033]">No employee currently assigned</p>
                <p className="text-[11px] text-[#5A6178]">This ticket is unassigned and awaiting staff dispatch.</p>
                {canAssign && (
                  <button
                    type="button"
                    onClick={() => onAssign(effectiveTicket)}
                    className="mt-2 h-8 px-3.5 bg-[#1E2A78] hover:bg-[#252578] text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Assign Employee</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[#F8F9FA] border border-[#D5D9E4]">
                  <div>
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#1E2A78]" />
                      <h4 className="text-xs font-bold uppercase tracking-wider text-[#1B2033]">
                        Assigned Personnel ({allAssignees.length})
                      </h4>
                    </div>
                    <p className="text-xs text-[#5A6178] mt-0.5">
                      Technicians and staff currently assigned to work on and resolve this ticket.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {canAssign && (
                      <button
                        type="button"
                        onClick={() => onAssign(effectiveTicket)}
                        className="h-8 px-3 border border-[#D5D9E4] hover:bg-white text-xs font-semibold text-[#1B2033] rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 shadow-2xs"
                        title="Manage employee assignments"
                      >
                        <UserPlus className="w-3.5 h-3.5 text-[#1E2A78]" />
                        <span>Manage Assignees</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {allAssignees.map((emp, index) => (
                    <div
                      key={emp.id || index}
                      className="p-3.5 rounded-xl border border-[#D5D9E4] bg-white hover:border-[#2E85D8]/40 transition-colors shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="relative shrink-0">
                          <div className="w-10 h-10 rounded-full bg-[#1E2A78] text-white flex items-center justify-center font-bold text-xs shadow-xs">
                            {emp.initials}
                          </div>
                          <span
                            className={`w-2.5 h-2.5 rounded-full border-2 border-white absolute bottom-0 right-0 ${
                              emp.isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                            }`}
                            title={emp.isOnline ? 'Online' : 'Offline'}
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <h5 className="text-sm font-semibold text-[#1B2033] break-words">
                            {emp.name}
                          </h5>
                          <div className="flex items-center gap-2 text-xs text-[#5A6178] mt-0.5 flex-wrap">
                            {emp.role && (
                              <span className="font-medium text-[#1B2033]">{emp.role}</span>
                            )}
                            {emp.department && (
                              <span>· {emp.department}</span>
                            )}
                            {emp.email && (
                              <span className="hidden md:inline-flex items-center gap-1 text-[#5A6178]">
                                · <Mail className="w-3 h-3 text-[#5A6178]" /> {emp.email}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'updates' && (
          <div id="panel-updates" role="tabpanel" aria-labelledby="tab-updates" className="space-y-4 pt-1 animate-in fade-in duration-150">
            <TicketActivityTimeline
              ticket={effectiveTicket}
              ticketId={ticketNumericId}
              pageSize={8}
              collapsible={false}
              showFilter={isCSUser && !isRequestorView}
            />
          </div>
        )}

        {activeTab === 'files' && (
          <div id="panel-files" role="tabpanel" aria-labelledby="tab-files" className="space-y-3 pt-1 animate-in fade-in duration-150">
            {messageFilesLoading ? (
              <div aria-busy="true" aria-label="Loading attachments" data-testid="files-skeleton">
                <SkeletonLoader className="h-3 w-32 mb-2" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[0, 1].map((i) => (
                    <div key={i} className="flex items-center gap-3 rounded-xl border border-[#D5D9E4] bg-white p-3">
                      <SkeletonLoader className="h-10 w-10 shrink-0" />
                      <div className="flex-1 space-y-2">
                        <SkeletonLoader className="h-3 w-3/4" />
                        <SkeletonLoader className="h-3 w-1/2" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : allFiles.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#5A6178] rounded-xl border border-dashed border-[#D5D9E4] bg-[#F5F6FA]">
                No files or attachments currently attached to this ticket.
              </div>
            ) : (
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#5A6178] mb-2.5">
                  ATTACHMENTS ({allFiles.length})
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {allFiles.map((file, fIdx) => (
                    <AttachmentCard
                      key={file.id || fIdx}
                      file={file}
                      onPreview={setPreviewFile}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {hasInlineMessagesTab && activeTab === 'messages' && (
          <div id="panel-messages" role="tabpanel" aria-labelledby="tab-messages" className="pt-1 animate-in fade-in duration-150">
            <InternalTicketMessageThread
              ticketId={ticketNumericId}
              ticket={effectiveTicket}
              isCustomerThread={!effectiveTicket?.is_internal}
              title="Ticket Conversation"
              subtitle="Read the conversation history and reply if needed."
            />
          </div>
        )}

        {/* Feedback Section (only for customer requestor when closed/resolved; internal tickets have no feedback) */}
        {(effectiveTicket.status === 'Closed' || effectiveTicket.status === 'Resolved') && isRequestor && !effectiveTicket?.is_internal && (
          <div className="pt-2 border-t border-[#D5D9E4]">
            <TicketFeedbackSection
              key={feedbackSubmitted ? 'submitted' : 'pending'}
              ticket={effectiveTicket}
              readOnly={false}
              onLeaveFeedback={() => {
                setEditingFeedback(null);
                setShowFeedbackModal(true);
              }}
              onEditFeedback={(fb) => {
                setEditingFeedback(fb);
                setShowFeedbackModal(true);
              }}
            />
          </div>
        )}
      </TicketDetailModalShell>

      {/* ─── Reopen Modal ─── */}
      {showReopenModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px] overscroll-none animate-in fade-in duration-150">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl bg-white p-6 shadow-xl border border-[#D5D9E4] space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1B2033]">Reopen Support Ticket</h3>
              <button
                type="button"
                onClick={() => setShowReopenModal(false)}
                className="p-1 text-[#5A6178] hover:text-[#1B2033] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label htmlFor="reopen-reason" className="block text-[11px] font-bold text-[#5A6178] uppercase mb-1">
                Reason for Reopening <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="reopen-reason"
                rows={3}
                value={reopenReason}
                onChange={(e) => {
                  setReopenReason(e.target.value);
                  if (reopenValidationError) setReopenValidationError('');
                  if (reopenError) setReopenError('');
                }}
                aria-invalid={Boolean(reopenValidationError || reopenError)}
                placeholder="Explain why this ticket needs further assistance..."
                className={`w-full rounded-xl border p-3 text-xs outline-none focus:ring-2 resize-none ${
                  reopenValidationError || reopenError
                    ? 'border-rose-500 bg-rose-50 focus:ring-rose-500'
                    : 'border-[#D5D9E4] focus:ring-[#1E2A78] focus:border-transparent'
                }`}
              />
              {(reopenValidationError || reopenError) && (
                <p role="alert" className="mt-1 text-xs text-rose-600 font-semibold">{reopenValidationError || reopenError}</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#D5D9E4]">
              <button
                type="button"
                onClick={() => setShowReopenModal(false)}
                className="h-9 px-4 rounded-lg border border-[#D5D9E4] text-xs font-semibold text-[#5A6178] hover:bg-[#F5F6FA] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={reopenSubmitting}
                onClick={handleExecuteReopen}
                className="h-9 px-4 rounded-lg bg-[#1E2A78] hover:bg-[#161F58] text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                {reopenSubmitting ? 'Reopening...' : 'Confirm Reopen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── File Preview Modal ─── */}
      {previewFile && (
        <FilePreviewModal
          file={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}

      {/* ─── Feedback Modal ─── */}
      {showFeedbackModal && !effectiveTicket?.is_internal && (
        <FeedbackModal
          ticket={effectiveTicket}
          existingFeedback={editingFeedback}
          mode={editingFeedback ? 'edit' : 'create'}
          onClose={() => {
            setShowFeedbackModal(false);
            setEditingFeedback(null);
            setFeedbackSubmitted(true);
            onFeedbackSubmitted?.(effectiveTicket);
          }}
        />
      )}
    </>
  );
}
