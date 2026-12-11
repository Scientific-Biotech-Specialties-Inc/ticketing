import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { chatSenderLabel } from '@/utils/chatSender';
import { downloadAttachment } from '@/utils/attachmentFiles';
import { useLocation } from 'react-router-dom';
import { useAuth, checkIsServiceManager, checkIsItManager } from '@/context/AuthContext';
import { MessageCircle, Send, Users, User, AlertCircle, MoreVertical, Edit2, Trash2, Archive, RotateCcw, X, Info, History, Sparkles, Bot, Clock, Paperclip, FileText, Download, ShieldAlert, Loader2, Menu } from 'lucide-react';
import {
  getTicketMessages,
  sendTicketMessage,
  editTicketMessage,
  getMessageEditHistory,
  deleteTicketMessage,
  pingThreadPresence,
  clearThreadPresence,
  joinTicketConversation,
} from '@/services/messagingService';
import { getMessagingEcho } from '@/services/messagingEcho';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import useFileLimits, { validateFilesAgainstLimits } from '@/hooks/useFileLimits';
import {
  getCustomerTickets,
  getCSIncomingTickets,
  getEmployeeInternalTickets,
  getEmployeeAssignedTickets,
  getTicketDetails,
  updateTicket,
  getManagerTickets,
  getNotifications,
  markNotificationRead,
} from '@/services/ticketService';
import {
  groupUnreadMessageNotifications,
  computeCombinedUnreadCount,
  setEchoUnreadFloor,
  dispatchUnreadMessageCount,
  playMessageDing,
} from '@/utils/unreadMessages';
import { getMessagingConfiguration, getWindowConfiguration } from '@/services/configurationService';
import axiosInstance from '@/api/axiosInstance';
import { AI_API_URL } from '@/config/api.config';
import { formatDisplayDate } from '@/utils/dateUtils';
import { isMessageArchivalOnClosureEnabled } from '@/data/messageArchivalConfig';
import { PriorityBadge } from '@/components/ui/priority-badge';

// ─── Badge Styling Helpers ──────────────────────────────────────────────────
const statusBadges = {
  'Open': 'bg-blue-50 text-blue-700 border-blue-100',
  'In Progress': 'bg-amber-50 text-amber-700 border-amber-100',
  'Resolved': 'bg-green-50 text-green-700 border-green-100',
  'Closed': 'bg-gray-50 text-gray-700 border-gray-100',
  'Reopened': 'bg-purple-50 text-purple-700 border-purple-100',
  'Pending Assignment': 'bg-indigo-50 text-indigo-700 border-indigo-100',
  'Pending': 'bg-amber-50 text-amber-700 border-amber-100',
};

// ─── Helpers ──────────────────────────────────────────────────────────────

const formatTime = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();
  if (isToday) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (isYesterday) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const checkIsCS = (user) => {
  if (!user) return false;
  const dept = (user.department || user.profile?.department?.name || '').toLowerCase();
  const role = (user.role || user.profile?.role?.name || '').toLowerCase();
  if (dept.includes('customer service') || dept.includes('customer support') || dept === 'cs') return true;
  return (
    role.includes('customer service') ||
    role.includes('customer-service') ||
    role.includes('head of cs') ||
    role.includes('head of customer service') ||
    role === 'cs' ||
    role === 'head cs'
  );
};

const checkIsEmployee = (user) => {
  if (!user) return false;
  if (checkIsCS(user)) return false;
  const dept = (user.department || user.profile?.department?.name || '').toLowerCase();
  const role = (user.role || user.profile?.role?.name || '').toLowerCase();
  if (dept === 'service' || dept.includes('engineer')) return true;
  return role === 'employee' || role.includes('service') || role.includes('engineer');
};

const checkIsAdminRole = (user) => {
  if (!user) return false;
  const role = (user.role || user.profile?.role?.name || '').toLowerCase().replace(/[\s_-]/g, '');
  return ['superadmin', 'admin', 'itadmin'].includes(role);
};

// ─── Avatar Component ─────────────────────────────────────────────────────

function Avatar({ name, size = 'md' }) {
  const sizeClasses = size === 'sm' ? 'w-8 h-8 text-xs' : 'w-10 h-10 text-sm';
  const rawStr = typeof name === 'string' ? name : (name?.name || (name ? String(name) : 'User'));
  const initials = rawStr.split(' ').filter(Boolean).map(n => n[0]).join('').slice(0, 2).toUpperCase() || 'U';
  return (
    <div className={`${sizeClasses} rounded-full bg-primary text-primary-foreground flex items-center justify-center font-semibold shrink-0`}>
      {initials}
    </div>
  );
}

// ─── Main Messaging Page ──────────────────────────────────────────────────

/** True when a ticket is an internal (employee raised) ticket, whichever field the API filled. */
const isInternalTicket = (t) => Boolean(t?.is_internal || t?.ticket_type === 'Internal' || t?.type === 'Internal');

export default function MessagingPage() {
  const { user } = useAuth();

  const isCS = checkIsCS(user);
  const isEmployee = checkIsEmployee(user);
  const isAdmin = checkIsAdminRole(user);
  const isCustomer = !isCS && !isEmployee;
  // Service and IT managers also get the tickets escalated to them (they join to post).
  const isDeptManager = !isCS && (checkIsServiceManager(user) || checkIsItManager(user));
  const [isJoining, setIsJoining] = useState(false);
  const [joinError, setJoinError] = useState('');

  const userType = isCS ? 'cs' : (isEmployee ? 'employee' : 'customer');
  const userId = isCustomer ? (user?.id ?? user?.client_ID ?? user?.client_id) : (user?.emp_id ?? user?.id);
  const currentUserKey = `${userType}:${userId}`;

  const [editingMessageId, setEditingMessageId] = useState(null);
  const [editInputText, setEditInputText] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState(null);
  const [activeHistoryMsgId, setActiveHistoryMsgId] = useState(null);
  const [historyModalData, setHistoryModalData] = useState(null);
  useLockBodyScroll(Boolean(historyModalData));
  const [msgHistoryLoading, setMsgHistoryLoading] = useState(false);
  const [activeMenuMsgId, setActiveMenuMsgId] = useState(null);

  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const initialTicketId = location.state?.selectedTicketId || searchParams.get('selectedTicketId') || searchParams.get('ticketId');
  const [showDetailsSidebar, setShowDetailsSidebar] = useState(() => (
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false
  ));
  const [mobileListOpen, setMobileListOpen] = useState(false);

  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedContactId, setSelectedContactId] = useState(null);
  const [csFilter, setCsFilter] = useState('external');
  const [conversationTab, setConversationTab] = useState('active'); // 'active' | 'archived'
  const [reopening, setReopening] = useState(false);
  const [unreadByTicketId, setUnreadByTicketId] = useState(() => new Map());
  const [unreadEchoByTicketId, setUnreadEchoByTicketId] = useState(() => new Map());
  const unreadByTicketIdRef = useRef(unreadByTicketId);
  const unreadEchoRef = useRef(unreadEchoByTicketId);
  const unmatchedUnreadRef = useRef(0);
  const markingTicketIdsRef = useRef(new Set());

  useEffect(() => {
    unreadByTicketIdRef.current = unreadByTicketId;
  }, [unreadByTicketId]);

  useEffect(() => {
    unreadEchoRef.current = unreadEchoByTicketId;
  }, [unreadEchoByTicketId]);

  const loadUnreadMessageNotifications = useCallback(async () => {
    if (typeof getNotifications !== 'function') return;
    try {
      const data = await getNotifications();
      const list = data?.notifications || [];
      const { byTicketId, unmatchedCount } = groupUnreadMessageNotifications(list);
      unmatchedUnreadRef.current = unmatchedCount;
      setUnreadByTicketId(byTicketId);
      const combined = computeCombinedUnreadCount(byTicketId, unreadEchoRef.current, unmatchedCount);
      dispatchUnreadMessageCount(combined);
    } catch {
      // Non-critical: leave existing unread state intact on transient fetch errors.
    }
  }, []);

  useEffect(() => {
    loadUnreadMessageNotifications();
    const handleNotificationsUpdated = () => {
      loadUnreadMessageNotifications();
    };
    window.addEventListener('notifications:updated', handleNotificationsUpdated);
    return () => {
      window.removeEventListener('notifications:updated', handleNotificationsUpdated);
      setEchoUnreadFloor(0);
    };
  }, [loadUnreadMessageNotifications]);

  // Live presence heartbeat for currently active ticket thread (suppresses in-app notification alerts for viewer)
  useEffect(() => {
    if (!selectedContactId) return undefined;
    const numericTargetId = Number(String(selectedContactId).replace(/\D/g, ''));
    if (!numericTargetId) return undefined;

    pingThreadPresence(numericTargetId);

    const interval = setInterval(() => {
      pingThreadPresence(numericTargetId);
    }, 15000);

    return () => {
      clearInterval(interval);
      clearThreadPresence(numericTargetId);
    };
  }, [selectedContactId]);

  // Message archival gate from the Super Admin closure windows setting. Starts from the
  // cached value, then refreshes from configuration-service so every portal follows it.
  const [archiveOnClosureEnabled, setArchiveOnClosureEnabled] = useState(() => isMessageArchivalOnClosureEnabled());

  useEffect(() => {
    let active = true;
    getWindowConfiguration()
      .then((cfg) => {
        if (active && cfg && typeof cfg.archiveOnClosureEnabled !== 'undefined') {
          setArchiveOnClosureEnabled(Boolean(cfg.archiveOnClosureEnabled));
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const handleToggleChanged = (e) => {
      if (e?.detail?.enabled !== undefined) {
        setArchiveOnClosureEnabled(Boolean(e.detail.enabled));
      } else {
        setArchiveOnClosureEnabled(isMessageArchivalOnClosureEnabled());
      }
    };
    const handleWindowConfigUpdated = () => setArchiveOnClosureEnabled(isMessageArchivalOnClosureEnabled());
    window.addEventListener('message_archival_toggle_changed', handleToggleChanged);
    window.addEventListener('ticket_window_config_updated', handleWindowConfigUpdated);
    window.addEventListener('storage', handleToggleChanged);
    return () => {
      window.removeEventListener('message_archival_toggle_changed', handleToggleChanged);
      window.removeEventListener('ticket_window_config_updated', handleWindowConfigUpdated);
      window.removeEventListener('storage', handleToggleChanged);
    };
  }, []);

  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagingPolicy, setMessagingPolicy] = useState(null);
  const [threadAccess, setThreadAccess] = useState({ canReply: true, readOnlyReason: null });
  const [messageInput, setMessageInput] = useState('');
  const [selectedFiles, setSelectedFiles] = useState([]);
  const fileLimits = useFileLimits({
    defaultAllowedTypes: ['PDF', 'DOCX', 'DOC', 'JPG', 'JPEG', 'PNG', 'TXT', 'LOG', 'CSV', 'XLSX'],
  });
  const [uploadError, setUploadError] = useState(null);
  const [isSending, setIsSending] = useState(false);
  const fileInputRef = useRef(null);
  const [lastMessageIdOnLoad, setLastMessageIdOnLoad] = useState(null);
  const [sidebarTab, setSidebarTab] = useState('info'); // 'info' | 'history' | 'ai'
  const [ticketHistory, setTicketHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [aiConversations, setAiConversations] = useState([]);
  const [selectedAiConvId, setSelectedAiConvId] = useState(null);
  const [activeAiMessages, setActiveAiMessages] = useState([]);
  const [aiLoading, setAiLoading] = useState(false);

  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);

  const currentTicketMessages = useMemo(() => {
    if (!selectedContactId) return [];
    const numericTargetId = Number(String(selectedContactId).replace(/\D/g, ''));
    return messages.filter(m => !m.ticket_id || Number(m.ticket_id) === numericTargetId);
  }, [messages, selectedContactId]);

  const lastLoadIndex = useMemo(() => {
    if (!lastMessageIdOnLoad) return -1;
    return currentTicketMessages.findIndex(m => (m.id === lastMessageIdOnLoad || m._id === lastMessageIdOnLoad));
  }, [currentTicketMessages, lastMessageIdOnLoad]);

  const firstNewMessageIndex = useMemo(() => {
    if (lastLoadIndex === -1) return -1;
    for (let i = lastLoadIndex + 1; i < currentTicketMessages.length; i++) {
      const msg = currentTicketMessages[i];
      const isMine = (msg.sender_type === userType && Number(msg.sender_id) === Number(userId)) ||
                     (msg.sender_type === 'cs' && userType === 'cs');
      if (!isMine) {
        return i;
      }
    }
    return -1;
  }, [currentTicketMessages, lastLoadIndex, userType, userId]);

  // Bumped by the ticket Reverb server so newly created/assigned tickets appear without a manual refresh.
  const [ticketRefreshTick, setTicketRefreshTick] = useState(0);
  const hasLoadedTicketsRef = useRef(false);
  const handleTicketRealtime = useCallback(() => setTicketRefreshTick((n) => n + 1), []);
  const realtimeChannels = useMemo(() => [{ name: 'ticket-updates', event: 'ticket.changed' }], []);
  useRealtimeRefresh({ refresh: handleTicketRealtime, channels: realtimeChannels, intervalMs: 30000 });

  // 1. Fetch tickets for chat list
  useEffect(() => {
    let active = true;
    async function loadTickets() {
      const isBackgroundRefresh = hasLoadedTicketsRef.current;
      try {
        if (!isBackgroundRefresh) setLoading(true);
        let list = [];
        if (isCS) {
          const res = await getCSIncomingTickets({ limit: 100, forceRefresh: true });
          list = Array.isArray(res) ? res : (res?.tickets || res?.list || []);
        } else if (isEmployee) {
          let internalList = [];
          try {
            const res = await getEmployeeInternalTickets();
            internalList = res?.tickets || [];
          } catch (e) {
            console.warn('Failed loading employee internal tickets', e);
          }

          let assignedList = [];
          try {
            const msgConfig = await getMessagingConfiguration().catch(() => null);
            if (active && msgConfig) {
              setMessagingPolicy(msgConfig);
            }
            const assigned = await getEmployeeAssignedTickets({ employeeEmail: user?.email, forceRefresh: true }).catch(() => []);
            assignedList = Array.isArray(assigned) ? assigned : (assigned?.tickets || []);
          } catch (e) {
            console.warn('Failed loading assigned tickets for employee messaging', e);
          }

          let escalatedList = [];
          if (isDeptManager) {
            try {
              const mgr = await getManagerTickets();
              escalatedList = (mgr?.tickets || [])
                .filter((t) => t.can_join_conversation)
                .map((t) => ({ ...t, ticket_number: t.ticket_number || t.id, id: t.ticket_ID, escalated_to_me: true }));
            } catch (e) {
              console.warn('Failed loading escalated tickets for manager messaging', e);
            }
          }

          const seen = new Set();
          const merged = [];
          for (const item of [...assignedList, ...internalList, ...escalatedList]) {
            const tid = item.ticket_ID || item.id;
            if (tid && !seen.has(tid)) {
              seen.add(tid);
              merged.push(item);
            }
          }
          list = merged;
        } else {
          const res = await getCustomerTickets({ createdBy: user?.id, limit: 100, forceRefresh: true });
          list = Array.isArray(res) ? res : (res?.tickets || res?.list || []);
        }

        // Deduplicate tickets by unique ticket ID to prevent duplicate React keys
        const seen = new Set();
        const dedupedList = [];
        for (const item of list) {
          const tid = item.ticket_ID || item.id;
          if (tid && !seen.has(tid)) {
            seen.add(tid);
            dedupedList.push(item);
          }
        }
        list = dedupedList;

        if (active) {
          setTickets(list);

          // Auto-select if initialTicketId is in the list
          if (initialTicketId && !isBackgroundRefresh) {
            const numericId = Number(initialTicketId);
            const found = list.find(t => {
              const ticketId = t.ticket_ID || t.id;
              const numericTicketId = Number(String(ticketId).replace(/\D/g, ''));
              return numericTicketId === numericId || String(ticketId) === String(initialTicketId);
            });
            if (found) {
              const selectedId = found.ticket_ID || found.id;
              const statusNormalized = String(found.status || found.status_name || '').trim().toLowerCase();
              if (statusNormalized === 'closed' || Number(found.ticket_status_ID || found.status_id) === 4) {
                setConversationTab('archived');
              } else {
                setConversationTab('active');
              }
              // CS lists are split into External/Internal; show the side the ticket is on, or the
              // auto-select effect below replaces the deep linked chat with the first visible one.
              if (isCS) setCsFilter(isInternalTicket(found) ? 'internal' : 'external');
              setSelectedContactId(selectedId);
              // Clear location state so it doesn't keep resetting selection on refresh
              window.history.replaceState({}, document.title);
            } else if (numericId) {
              try {
                const singleTicket = await getTicketDetails(numericId).catch(() => null);
                if (singleTicket && active) {
                  const sId = singleTicket.ticket_ID || singleTicket.id;
                  const statusNormalized = String(singleTicket.status || singleTicket.status_name || '').trim().toLowerCase();
                  if (statusNormalized === 'closed' || Number(singleTicket.ticket_status_ID || singleTicket.status_id) === 4) {
                    setConversationTab('archived');
                  } else {
                    setConversationTab('active');
                  }
                  setTickets(prev => [singleTicket, ...prev.filter(t => (t.ticket_ID || t.id) !== sId)]);
                  if (isCS) setCsFilter(isInternalTicket(singleTicket) ? 'internal' : 'external');
                  setSelectedContactId(sId);
                  window.history.replaceState({}, document.title);
                }
              } catch (e) {
                console.warn('Could not load specific ticket for messaging deep link', e);
              }
            }
          }
        }
      } catch (err) {
        console.error("Failed to load tickets for messaging page", err);
      } finally {
        if (active) {
          hasLoadedTicketsRef.current = true;
          setLoading(false);
        }
      }
    }
    loadTickets();
    return () => { active = false; };
  }, [isCS, isEmployee, user, initialTicketId, ticketRefreshTick]);

  // 2. Map tickets to formatted contacts & calculate archive state
  const contacts = useMemo(() => {
    return tickets.map(t => {
      const ticketId = t.ticket_ID || t.id;
      let contactName = '';
      let contactRole = '';
      let type = 'external';

      const rawCustomer = typeof t.customer === 'string' ? t.customer : (t.customer?.name || t.client?.client_name || t.client_name || t.created_by_name || null);
      if (isCS) {
        contactName = rawCustomer || 'Client';
        contactRole = isInternalTicket(t) ? 'Employee' : 'Customer';
        // On a ticket this CS raised, the other person is the assignee, never themself.
        if (isInternalTicket(t) && t.requested_by != null && Number(t.requested_by) === Number(userId)) {
          const names = t.assigned_employee_name || t.assigned_employee;
          contactName = (Array.isArray(names) ? names.join(', ') : names) || 'No one assigned yet';
          contactRole = 'Assigned Employee';
        }
        type = isInternalTicket(t) ? 'internal' : 'external';
      } else if (isEmployee) {
        const isDelegatedToMe = !t.is_internal || (t.requested_by != user?.emp_id && t.requested_by != user?.id);
        if (isDelegatedToMe) {
          contactName = rawCustomer || 'Customer & Support';
          contactRole = t.is_internal ? 'Internal Ticket' : 'Customer & Support';
          type = t.is_internal ? 'internal' : 'external';
        } else {
          contactName = 'Customer Support';
          contactRole = 'Representative';
          type = 'internal';
        }
      } else {
        const rawAssigned =
          (typeof t.assigned_employee === 'string' && t.assigned_employee) ||
          (t.assigned_employee?.first_name ? `${t.assigned_employee.first_name} ${t.assigned_employee.last_name || ''}`.trim() : t.assigned_employee?.name) ||
          t.assigned_employee_name ||
          t.assigned_to_name ||
          (Array.isArray(t.assigned_employees) && t.assigned_employees[0]?.name ? t.assigned_employees[0].name : null) ||
          (typeof t.assigned_to === 'string' && t.assigned_to.trim().toLowerCase() !== 'unassigned' ? t.assigned_to.trim() : null);
        const assignedEmp = rawAssigned && String(rawAssigned).trim().toLowerCase() !== 'unassigned' ? String(rawAssigned).trim() : null;
        contactName = assignedEmp ? `${assignedEmp} • Customer Support` : 'Customer Support';
        contactRole = assignedEmp ? 'Assigned Specialist & CS' : 'Representative';
        type = 'external';
      }

      const statusName = t.status || t.status_name || 'Open';
      const statusNormalized = String(statusName).trim().toLowerCase();
      const isClosed = statusNormalized === 'closed' || Number(t.ticket_status_ID || t.status_id) === 4;

      // Closed tickets move to the Archive tab (read-only) only while archival on closure is on.
      const isArchived = isClosed && archiveOnClosureEnabled;
      const ticketTitle = t.title || t.subject || `Ticket #${ticketId}`;

      return {
        id: ticketId,
        ticket_ID: t.ticket_ID || Number(String(ticketId).replace(/\D/g, '')),
        // Same ticket number the rest of the app shows; fall back to the padded id only if the API omits it.
        ticketNumber: t.ticket_number || t.ticketNumber || (typeof ticketId === 'string' && !/^\d+$/.test(ticketId) ? ticketId : null),
        created_by: t.created_by || t.client_id || t.user_id || (isCS ? null : user?.id),
        name: `${contactName} (${ticketTitle})`,
        displayTitle: ticketTitle,
        subtitle: contactName,
        role: contactRole,
        type,
        status: statusName,
        isClosed,
        isArchived,
        is_internal: Boolean(t.is_internal || t.ticket_type === 'Internal' || type === 'internal'),
        requested_by: t.requested_by,
        description: t.description || 'No description provided.',
        category: t.category || t.category_name || 'General',
        equipment: t.equipment || (t.machine_name ? `${t.machine_name} - ${t.serial_number}` : 'Unspecified equipment'),
        date: t.date_created || t.created_at || t.date || '',
        priority: t.priority || t.priority_name || 'Low',
        priority_color: t.priority_color || null,
        // Escalated to this manager: they read the thread and join before posting.
        escalatedToMe: Boolean(t.escalated_to_me || t.can_join_conversation),
      };
    });
  }, [tickets, isCS, isEmployee, archiveOnClosureEnabled, user?.id, userId]);

  // 3. Separate Active and Archived contact lists
  const activeContacts = useMemo(() => {
    let list = contacts.filter(c => !c.isArchived);
    if (isCS) list = list.filter(c => c.type === csFilter);
    return list;
  }, [contacts, isCS, csFilter]);

  const archivedContacts = useMemo(() => {
    let list = contacts.filter(c => c.isArchived);
    if (isCS) list = list.filter(c => c.type === csFilter);
    return list;
  }, [contacts, isCS, csFilter]);

  const displayedContacts = useMemo(() => {
    return conversationTab === 'active' ? activeContacts : archivedContacts;
  }, [conversationTab, activeContacts, archivedContacts]);

  // Auto select contact if current selection is invalid for active tab
  useEffect(() => {
    if (displayedContacts.length > 0) {
      const numSelected = selectedContactId ? Number(String(selectedContactId).replace(/\D/g, '')) : null;
      const existsInCurrentTab = displayedContacts.some(
        c => c.id === selectedContactId || (numSelected && Number(c.ticket_ID) === numSelected)
      );
      if (!existsInCurrentTab) {
        setSelectedContactId(displayedContacts[0].id);
      }
    } else {
      setSelectedContactId(null);
    }
  }, [displayedContacts, selectedContactId]);

  const selectedContact = useMemo(() => {
    if (!selectedContactId) return null;
    const numId = Number(String(selectedContactId).replace(/\D/g, ''));
    return contacts.find(c => c.id === selectedContactId || (numId && Number(c.ticket_ID) === numId));
  }, [contacts, selectedContactId]);

  // Mark unread message notifications (and real-time Echo unread counts) for the active conversation as read once loaded.
  useEffect(() => {
    if (!selectedContact || messagesLoading) return;
    const numericTicketId = Number(
      selectedContact.ticket_ID || String(selectedContact.id || '').replace(/\D/g, '')
    );
    if (!numericTicketId) return;

    const unreadIds = unreadByTicketId.get(numericTicketId) || [];
    const echoUnread = unreadEchoByTicketId.get(numericTicketId) || 0;
    if (unreadIds.length === 0 && echoUnread === 0) return;
    if (markingTicketIdsRef.current.has(numericTicketId)) return;

    markingTicketIdsRef.current.add(numericTicketId);

    const nextNotifMap = new Map(unreadByTicketId);
    nextNotifMap.delete(numericTicketId);
    const nextEchoMap = new Map(unreadEchoByTicketId);
    nextEchoMap.delete(numericTicketId);

    let nextEchoFloor = 0;
    for (const c of nextEchoMap.values()) nextEchoFloor += c;
    setEchoUnreadFloor(nextEchoFloor);

    setUnreadByTicketId(nextNotifMap);
    setUnreadEchoByTicketId(nextEchoMap);
    dispatchUnreadMessageCount(
      computeCombinedUnreadCount(nextNotifMap, nextEchoMap, unmatchedUnreadRef.current)
    );

    if (unreadIds.length > 0 && typeof markNotificationRead === 'function') {
      Promise.allSettled(unreadIds.map((id) => markNotificationRead(id)))
        .then(() => {
          window.dispatchEvent(new Event('notifications:updated'));
        })
        .finally(() => {
          markingTicketIdsRef.current.delete(numericTicketId);
        });
    } else {
      markingTicketIdsRef.current.delete(numericTicketId);
    }
  }, [selectedContact, messagesLoading, unreadByTicketId, unreadEchoByTicketId]);

  // An escalation manager reads the thread but joins before posting; the join leaves a system message.
  const hasJoinedConversation = useMemo(
    () => messages.some((m) => m.event === 'manager_joined' && Number(m.joined_emp_id) === Number(userId)),
    [messages, userId]
  );
  const needsToJoin = Boolean(
    isDeptManager && selectedContact?.escalatedToMe && !messagesLoading && !hasJoinedConversation
  );

  const isPolicyReadOnly = useMemo(() => {
    if (!selectedContact) return false;
    if (threadAccess.canReply === false) return true;
    if (!isEmployee || isCS || isAdmin) return false;
    const isRequester = selectedContact.requested_by != null && Number(selectedContact.requested_by) === Number(userId);
    if (isRequester || selectedContact.escalatedToMe) return false;
    if (selectedContact.is_internal || selectedContact.type === 'internal') {
      return messagingPolicy?.internal?.mode === 'requestor_cs_only';
    }
    return messagingPolicy?.allow_delegated_employee === false;
  }, [selectedContact, threadAccess.canReply, isEmployee, isCS, isAdmin, userId, messagingPolicy]);

  const policyReadOnlyReason = useMemo(() => {
    if (threadAccess.readOnlyReason) return threadAccess.readOnlyReason;
    if (selectedContact?.is_internal || selectedContact?.type === 'internal') {
      return 'Read-only access: Only Customer Support and the requesting employee can reply in this thread. Use Internal Notes to communicate with CS.';
    }
    return 'Read-only access: Only Customer Support and the customer can reply in this thread. Use Internal Notes to communicate with CS.';
  }, [threadAccess.readOnlyReason, selectedContact]);

  useEffect(() => { setJoinError(''); }, [selectedContactId]);

  const handleJoinConversation = useCallback(async () => {
    if (!selectedContactId || isJoining) return;
    setIsJoining(true);
    setJoinError('');
    try {
      const res = await joinTicketConversation(selectedContactId);
      const joinedMsg = res?.message_obj;
      if (joinedMsg) {
        const id = joinedMsg.id || joinedMsg._id;
        setMessages((prev) => (prev.some((m) => (m.id || m._id) === id) ? prev : [...prev, { ...joinedMsg, id, _id: id }]));
      } else {
        // Already joined elsewhere: reload so the existing join message is present.
        const msgs = await getTicketMessages(selectedContactId);
        setMessages(msgs || []);
      }
    } catch (err) {
      setJoinError(err?.response?.data?.message || 'Could not join the conversation. Please try again.');
    } finally {
      setIsJoining(false);
    }
  }, [selectedContactId, isJoining]);

  // 4. Fetch messages and bind WebSockets on selection
  useEffect(() => {
    if (!selectedContactId) return;

    let active = true;
    setMessagesLoading(true);
    setMessages([]);
    setLastMessageIdOnLoad(null);
    setThreadAccess({ canReply: true, readOnlyReason: null });

    const numericTargetId = Number(String(selectedContactId).replace(/\D/g, ''));

    const mergeServerMessages = (msgs, { notifyOnNew = false } = {}) => {
      const filtered = (msgs || []).filter((m) => !m.ticket_id || Number(m.ticket_id) === numericTargetId);
      setThreadAccess({
        canReply: msgs?.canReply !== false,
        readOnlyReason: msgs?.readOnlyReason || null,
      });
      setMessages((prev) => {
        const pending = prev.filter((m) => m.isPending);
        if (
          pending.length === 0 &&
          prev.length === filtered.length &&
          prev.every(
            (m, idx) =>
              (m.id || m._id) === (filtered[idx]?.id || filtered[idx]?._id) &&
              m.message === filtered[idx]?.message &&
              m.updated_at === filtered[idx]?.updated_at
          )
        ) {
          return prev;
        }
        if (notifyOnNew) {
          const prevIds = new Set(prev.map((m) => m.id || m._id).filter(Boolean));
          const hasNewFromOther = filtered.some((m) => {
            const id = m.id || m._id;
            if (!id || prevIds.has(id)) return false;
            const isFromMe =
              (m.sender_type === userType && Number(m.sender_id) === Number(userId)) ||
              (m.sender_type === 'cs' && userType === 'cs');
            return !isFromMe;
          });
          if (hasNewFromOther) {
            playMessageDing();
          }
        }
        if (pending.length === 0) return filtered;
        const unmatchedPending = pending.filter(
          (p) =>
            !filtered.some(
              (m) =>
                String(m.sender_type) === String(p.sender_type) &&
                Number(m.sender_id) === Number(p.sender_id) &&
                (m.message || '') === (p.message || '')
            )
        );
        return [...filtered, ...unmatchedPending];
      });
      return filtered;
    };

    getTicketMessages(selectedContactId)
      .then(msgs => {
        if (active) {
          const filtered = mergeServerMessages(msgs);
          setMessagesLoading(false);
          if (filtered.length > 0) {
            const lastMsg = filtered[filtered.length - 1];
            setLastMessageIdOnLoad(lastMsg.id || lastMsg._id);
          } else {
            setLastMessageIdOnLoad(null);
          }
        }
      })
      .catch(err => {
        console.error("Failed to load messages", err);
        if (active) setMessagesLoading(false);
      });

    // Silent polling fallback so customers and staff receive new messages without reloading even if WebSockets fail auth.
    const refreshActiveMessages = () => {
      if (!active || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        return;
      }
      getTicketMessages(selectedContactId)
        .then((msgs) => {
          if (active) {
            mergeServerMessages(msgs, { notifyOnNew: true });
          }
        })
        .catch(() => {});
    };
    const pollInterval = setInterval(refreshActiveMessages, 4000);
    window.addEventListener('notifications:updated', refreshActiveMessages);

    // Use the singleton Echo instance
    const echo = getMessagingEcho();
    const channelName = `ticket.${selectedContactId}`;
    const channel = echo.private(channelName);

    channel.listen('.App\\Events\\MessageSent', (e) => {
      if (active) {
        if (e.ticket_id && Number(e.ticket_id) !== numericTargetId) {
          return;
        }
        setMessages(prev => {
          const msgId = e.id || e._id;
          if (prev.some(m => (m.id && (m.id === msgId || m.id === e.id || m.id === e._id)) || (m._id && (m._id === msgId || m._id === e.id || m._id === e._id)))) {
            return prev;
          }
          const incoming = {
            id: msgId,
            _id: msgId,
            ticket_id: e.ticket_id,
            sender_id: e.sender_id,
            sender_name: e.sender_name,
            sender_email: e.sender_email,
            sender_type: e.sender_type,
            event: e.event,
            joined_emp_id: e.joined_emp_id,
            sender_role: e.sender_role,
            message: e.message || '',
            attachments: e.attachments || [],
            created_at: e.created_at,
          };
          // The broadcast of my own message can arrive before the send request returns: swap it
          // into my pending bubble (same spot, same React key) instead of showing it twice.
          const pendingIdx = prev.findIndex(m => m.isPending
            && String(m.sender_type) === String(e.sender_type)
            && Number(m.sender_id) === Number(e.sender_id)
            && (m.message || '') === (e.message || ''));
          if (pendingIdx !== -1) {
            const next = [...prev];
            next[pendingIdx] = { ...incoming, clientKey: prev[pendingIdx].clientKey };
            return next;
          }
          const isFromMe =
            (e.sender_type === userType && Number(e.sender_id) === Number(userId)) ||
            (e.sender_type === 'cs' && userType === 'cs');
          if (!isFromMe) {
            playMessageDing();
          }
          return [...prev, incoming];
        });
      }
    });

    channel.listen('.App\\Events\\MessageUpdated', (e) => {
      if (active) {
        setMessages(prev => {
          return prev.map(m => {
            if (m.id === e.id || m._id === e.id) {
              return {
                ...m,
                message: e.message,
                edit_history: e.edit_history,
                is_edited: e.is_edited ?? true,
                edited: e.edited ?? true,
                edited_at: e.edited_at,
                updated_at: e.updated_at,
              };
            }
            return m;
          });
        });
      }
    });

    channel.listen('.App\\Events\\MessageDeleted', (e) => {
      if (active) {
        if (e.user_key === currentUserKey) {
          setMessages(prev => prev.filter(m => m.id !== e.id && m._id !== e.id));
        }
      }
    });

    return () => {
      active = false;
      clearInterval(pollInterval);
      window.removeEventListener('notifications:updated', refreshActiveMessages);
      echo.leave(channelName);
    };
  }, [selectedContactId, currentUserKey]);

  // Listen for new messages on non-selected conversations so unread highlights & the sidebar dot update in real time.
  const backgroundContactIdsKey = useMemo(() => {
    const selectedNum = selectedContactId ? Number(String(selectedContactId).replace(/\D/g, '')) : null;
    return contacts
      .map((c) => Number(c.ticket_ID || String(c.id || '').replace(/\D/g, '')))
      .filter((id) => id > 0 && id !== selectedNum)
      .join(',');
  }, [contacts, selectedContactId]);

  useEffect(() => {
    if (!backgroundContactIdsKey) return undefined;
    const echo = getMessagingEcho();
    const ids = backgroundContactIdsKey.split(',').map(Number).filter(Boolean);
    const subscriptions = [];

    for (const ticketId of ids) {
      const channelName = `ticket.${ticketId}`;
      const channel = echo.private(channelName);
      if (!channel?.listen) continue;
      const handler = (e) => {
        if (e?.ticket_id && Number(e.ticket_id) !== ticketId) return;
        const isFromMe =
          (e?.sender_type === userType && Number(e?.sender_id) === Number(userId)) ||
          (e?.sender_type === 'cs' && userType === 'cs');
        if (isFromMe) return;
        playMessageDing();

        setUnreadEchoByTicketId((prev) => {
          const next = new Map(prev);
          next.set(ticketId, (next.get(ticketId) || 0) + 1);
          let echoFloor = 0;
          for (const c of next.values()) echoFloor += c;
          setEchoUnreadFloor(echoFloor);
          dispatchUnreadMessageCount(
            computeCombinedUnreadCount(unreadByTicketIdRef.current, next, unmatchedUnreadRef.current)
          );
          return next;
        });
      };
      channel.listen('.App\\Events\\MessageSent', handler);
      subscriptions.push({ channel, handler });
    }

    return () => {
      for (const { channel, handler } of subscriptions) {
        if (channel?.stopListening) {
          channel.stopListening('.App\\Events\\MessageSent', handler);
        }
      }
    };
  }, [backgroundContactIdsKey, userId, userType]);

  // Load ticket history for details sidebar
  useEffect(() => {
    if (!selectedContactId || !showDetailsSidebar) return;
    if (sidebarTab !== 'history') return;

    let active = true;
    setHistoryLoading(true);
    const numericId = Number(String(selectedContactId).replace(/\D/g, ''));

    getTicketDetails(numericId)
      .then((data) => {
        if (active) {
          setTicketHistory(data?.timeline || []);
          setHistoryLoading(false);
        }
      })
      .catch((err) => {
        console.warn('Failed to load ticket history in messaging page:', err);
        if (active) {
          setTicketHistory([]);
          setHistoryLoading(false);
        }
      });

    return () => { active = false; };
  }, [selectedContactId, showDetailsSidebar, sidebarTab]);

  // Load AI conversations list
  useEffect(() => {
    if (!selectedContactId || !showDetailsSidebar) return;
    if (sidebarTab !== 'ai') return;

    let active = true;
    setAiLoading(true);

    const targetUserId = selectedContact?.created_by || (isCS ? null : user?.id);

    axiosInstance
      .get(`${AI_API_URL}/conversations`, {
        baseURL: '',
        params: targetUserId ? { user_id: targetUserId } : {},
      })
      .then((res) => {
        if (active && res.data?.success && Array.isArray(res.data.conversations)) {
          const convList = res.data.conversations;
          setAiConversations(convList);
          if (convList.length > 0) {
            const numericTicketId = Number(String(selectedContactId).replace(/\D/g, ''));
            // Prefer the exact conversation linked to this ticket; fall back to a title match only.
            const matched = convList.find(c => Number(c.escalation_data?.ticket_id) === numericTicketId)
              || convList.find(c =>
                c.title && selectedContact?.displayTitle &&
                (c.title.toLowerCase().includes(selectedContact.displayTitle.toLowerCase()) ||
                 selectedContact.displayTitle.toLowerCase().includes(c.title.toLowerCase()))
              )
              // The list is already scoped to this ticket's customer, so their latest chat is the best remaining guess
              // (tickets created before the ticket link existed have no stored id and an unrelated title).
              || convList[0];
            setSelectedAiConvId(matched.id);
          } else {
            setSelectedAiConvId(null);
            setActiveAiMessages([]);
            setAiLoading(false);
          }
        } else if (active) {
          setAiConversations([]);
          setSelectedAiConvId(null);
          setActiveAiMessages([]);
          setAiLoading(false);
        }
      })
      .catch((err) => {
        console.warn('Failed to load AI conversations:', err);
        if (active) {
          setAiConversations([]);
          setSelectedAiConvId(null);
          setActiveAiMessages([]);
          setAiLoading(false);
        }
      });

    return () => { active = false; };
  }, [selectedContactId, showDetailsSidebar, sidebarTab, selectedContact?.created_by, selectedContact?.displayTitle, isCS, user?.id]);

  // Load selected AI conversation messages
  useEffect(() => {
    if (!selectedAiConvId || sidebarTab !== 'ai') return;

    let active = true;
    setAiLoading(true);

    axiosInstance
      .get(`${AI_API_URL}/conversations/${selectedAiConvId}`, { baseURL: '' })
      .then((res) => {
        if (active && res.data?.success && res.data.conversation) {
          const msgs = res.data.conversation.messages || [];
          setActiveAiMessages(msgs);
        } else if (active) {
          setActiveAiMessages([]);
        }
      })
      .catch((err) => {
        console.warn('Failed to load AI conversation details:', err);
        if (active) setActiveAiMessages([]);
      })
      .finally(() => {
        if (active) setAiLoading(false);
      });

    return () => { active = false; };
  }, [selectedAiConvId, sidebarTab]);

  // 5. Listen to ticket status/updates channel globally for real-time archive/restore shifts
  useEffect(() => {
    let active = true;
    const echo = getMessagingEcho();
    const updatesChannel = echo.channel('ticket-updates');

    const handleTicketChanged = (e) => {
      if (!active) return;
      const changedTicketId = e.ticket_ID || e.ticketId || e.id;
      if (!changedTicketId) return;

      setTickets(prev => {
        return prev.map(t => {
          const tId = t.ticket_ID || t.id;
          const match = Number(String(tId).replace(/\D/g, '')) === Number(changedTicketId) ||
                        String(tId) === String(changedTicketId);
          if (match) {
            const rawTicket = e.ticket || {};
            const updatedStatus = rawTicket.status_name || rawTicket.status || t.status || t.status_name;
            const updatedPriority = rawTicket.priority_name || rawTicket.priority || t.priority || t.priority_name;
            const updatedDescription = rawTicket.description || t.description;
            const updatedCategory = rawTicket.category_name || rawTicket.category || t.category;
            const updatedEquipment = rawTicket.machine_name 
              ? `${rawTicket.machine_name} - ${rawTicket.serial_number}`
              : (rawTicket.equipment || t.equipment);

            return {
              ...t,
              status: updatedStatus,
              status_name: updatedStatus,
              priority: updatedPriority,
              priority_name: updatedPriority,
              priority_color: rawTicket.priority_color !== undefined ? rawTicket.priority_color : t.priority_color,
              description: updatedDescription,
              category: updatedCategory,
              equipment: updatedEquipment,
              assigned_to: rawTicket.assigned_to !== undefined ? rawTicket.assigned_to : t.assigned_to,
            };
          }
          return t;
        });
      });
    };

    updatesChannel.listen('.ticket.changed', handleTicketChanged);

    return () => {
      active = false;
      updatesChannel.stopListening('.ticket.changed', handleTicketChanged);
    };
  }, []);

  // 6. Scroll to bottom of message logs.
  // Scroll only the message pane: scrollIntoView also scrolls every ancestor (the page
  // itself), which made the whole layout jump each time a message was sent.
  const lastScrolledContactRef = useRef(null);
  useEffect(() => {
    const pane = messagesContainerRef.current;
    if (!pane) return;
    const contactChanged = lastScrolledContactRef.current !== selectedContactId;
    lastScrolledContactRef.current = selectedContactId;
    const top = pane.scrollHeight;
    if (typeof pane.scrollTo === 'function') {
      pane.scrollTo({ top, behavior: contactChanged ? 'auto' : 'smooth' });
    } else {
      pane.scrollTop = top;
    }
  }, [messages.length, selectedContactId]);

  const handleSelectContact = useCallback((contactId) => {
    setSelectedContactId(contactId);
    setMobileListOpen(false);
  }, []);

  const handleFileSelect = useCallback((e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setUploadError(null);

    const validationError = validateFilesAgainstLimits(files, selectedFiles, fileLimits);
    if (validationError) {
      setUploadError(validationError);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setSelectedFiles(prev => [...prev, ...files]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [selectedFiles, fileLimits]);

  const handleRemoveFile = useCallback((indexToRemove) => {
    setSelectedFiles(prev => prev.filter((_, idx) => idx !== indexToRemove));
    setUploadError(null);
  }, []);

  const handleSend = useCallback(async () => {
    const text = messageInput.trim();
    if (!text && selectedFiles.length === 0) return;
    if (!selectedContactId) return;
    if (selectedContact?.isArchived) return;

    setIsSending(true);
    setUploadError(null);

    const numericTargetId = Number(String(selectedContactId).replace(/\D/g, ''));
    const filesToUpload = [...selectedFiles];
    const textToSend = text;

    // TS084: Add optimistic pending message so the user immediately sees the sending / malware scan state
    const tempOptimisticId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticMessage = {
      id: tempOptimisticId,
      _id: tempOptimisticId,
      ticket_id: numericTargetId,
      sender_id: userId,
      sender_name: user?.name || (user?.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : (isCustomer ? 'Customer' : 'You')),
      sender_type: userType,
      sender_role: isCustomer ? 'Customer' : (isCS ? 'Customer Support' : 'Staff / Engineer'),
      message: textToSend,
      attachments: filesToUpload.map((f, idx) => ({
        id: `opt-att-${idx}`,
        name: f.name,
        file_size: f.size,
        file_type: f.type,
        scan_status: 'pending', // Currently scanning for malware
        isScanning: true,
      })),
      created_at: new Date().toISOString(),
      isPending: true,
      // Stable React key kept when the server copy replaces this bubble, so it never remounts.
      clientKey: tempOptimisticId,
    };

    setMessages(prev => [...prev, optimisticMessage]);
    setMessageInput('');
    setSelectedFiles([]);
    if (fileInputRef.current) fileInputRef.current.value = '';

    try {
      const newMsg = await sendTicketMessage(selectedContactId, textToSend, filesToUpload);
      setMessages(prev => {
        const filtered = prev.filter(m => m.id !== tempOptimisticId && m._id !== tempOptimisticId);
        if (newMsg.ticket_id && Number(newMsg.ticket_id) !== numericTargetId) {
          return filtered;
        }
        // Already added by the realtime broadcast (which took over the pending bubble).
        if (filtered.some(m => (m.id && (m.id === newMsg.id || m.id === newMsg._id)) || (m._id && (m._id === newMsg.id || m._id === newMsg._id)))) {
          return filtered;
        }
        // Swap the server copy into the pending bubble's spot, keeping its key: no jump or flicker.
        const pendingIdx = prev.findIndex(m => m.id === tempOptimisticId || m._id === tempOptimisticId);
        if (pendingIdx === -1) return [...filtered, newMsg];
        const next = [...prev];
        next[pendingIdx] = { ...newMsg, clientKey: tempOptimisticId };
        return next;
      });
    } catch (err) {
      console.error("Failed to send message", err);
      // Remove optimistic message on failure and restore user input/files
      setMessages(prev => prev.filter(m => m.id !== tempOptimisticId && m._id !== tempOptimisticId));
      setMessageInput(textToSend);
      setSelectedFiles(filesToUpload);
      const serverMsg = err?.response?.data?.message || err?.response?.data?.errors?.attachments?.[0] || err?.response?.data?.errors?.message?.[0] || "Failed to send message. Please try again.";
      setUploadError(serverMsg);
    } finally {
      setIsSending(false);
    }
  }, [messageInput, selectedFiles, selectedContactId, selectedContact?.isArchived, userId, userType, user, isCustomer, isCS]);

  const isWithinEditWindow = useCallback((msg) => {
    if (!msg?.created_at) return true;
    const sentTime = new Date(msg.created_at).getTime();
    const diffMinutes = (Date.now() - sentTime) / (1000 * 60);
    return diffMinutes <= 15;
  }, []);

  const renderRoleBadge = useCallback((msg) => {
    const roleText = msg.sender_role || (msg.sender_type === 'cs' ? 'Customer Support' : (msg.sender_type === 'employee' ? 'Staff / Engineer' : 'Customer'));
    const lower = roleText.toLowerCase().trim();
    const lowerSender = String(msg.sender_name || '').toLowerCase().trim();

    // Prevent redundant duplicate badges (e.g. "Customer Support [Customer Support]" or "SBSI Demo Customer [Customer]")
    if (
      lowerSender === lower ||
      lowerSender.includes(lower) ||
      (lower === 'customer' && lowerSender.includes('customer')) ||
      (lower.includes('customer support') && lowerSender.includes('customer support'))
    ) {
      return null;
    }

    let badgeClass = 'bg-slate-100 text-slate-700 border-slate-200';
    if (lower.includes('customer support') || lower.includes('cs') || msg.sender_type === 'cs') {
      badgeClass = 'bg-blue-100 text-blue-700 border-blue-200';
    } else if (lower.includes('super admin') || lower.includes('superadmin')) {
      badgeClass = 'bg-amber-100 text-amber-800 border-amber-200';
    } else if (lower.includes('it admin') || lower.includes('admin')) {
      badgeClass = 'bg-indigo-100 text-indigo-800 border-indigo-200';
    } else if (lower.includes('engineer') || lower.includes('technician') || lower.includes('service') || msg.sender_type === 'employee') {
      badgeClass = 'bg-purple-100 text-purple-700 border-purple-200';
    } else if (lower.includes('customer') || msg.sender_type === 'customer') {
      badgeClass = 'bg-emerald-100 text-emerald-700 border-emerald-200';
    }

    return (
      <span className={`px-1.5 py-0.5 rounded-full font-semibold text-[9px] border ${badgeClass}`}>
        {roleText}
      </span>
    );
  }, []);

  const handleKeyDown = useCallback((e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);

  const handleInputFocus = useCallback(() => {
    if (messages.length > 0) {
      const lastMsg = messages[messages.length - 1];
      setLastMessageIdOnLoad(lastMsg.id || lastMsg._id);
    }
  }, [messages]);

  const handleStartEdit = useCallback((msg) => {
    setEditingMessageId(msg.id || msg._id);
    setEditInputText(msg.message || '');
    setEditError(null);
    setActiveMenuMsgId(null);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingMessageId(null);
    setEditInputText('');
    setEditError(null);
  }, []);

  const handleUpdateMessage = useCallback(async (messageId) => {
    const trimmed = editInputText.trim();
    if (!selectedContactId) return;

    if (!trimmed) {
      setEditError("Message content cannot be empty.");
      return;
    }

    setEditSaving(true);
    setEditError(null);

    try {
      const updated = await editTicketMessage(selectedContactId, messageId, trimmed);
      setMessages(prev => prev.map(m => (m.id === messageId || m._id === messageId) ? {
        ...m,
        ...updated,
        message: updated?.message ?? trimmed,
        is_edited: true,
        edited: true,
        edited_at: updated?.edited_at ?? new Date().toISOString(),
        edit_history: updated?.edit_history ?? m.edit_history,
      } : m));
      setEditingMessageId(null);
      setEditInputText('');
      setEditError(null);
    } catch (err) {
      console.error("Failed to update message", err);
      const serverMsg = err?.response?.data?.message || err?.response?.data?.errors?.message?.[0] || "Failed to update message. Please try again.";
      setEditError(serverMsg);
    } finally {
      setEditSaving(false);
    }
  }, [editInputText, selectedContactId]);

  const handleOpenHistory = useCallback(async (msg) => {
    const msgId = msg.id || msg._id;
    setActiveHistoryMsgId(msgId);
    setMsgHistoryLoading(true);
    setHistoryModalData({
      message: msg,
      history: msg.edit_history || [],
      original_sent_at: msg.created_at,
      current_content: msg.message,
      edited_at: msg.edited_at,
    });

    try {
      const remoteHistory = await getMessageEditHistory(selectedContactId, msgId);
      if (remoteHistory) {
        setHistoryModalData({
          message: msg,
          history: remoteHistory.edit_history || msg.edit_history || [],
          original_sent_at: remoteHistory.original_sent_at || msg.created_at,
          current_content: remoteHistory.current_content || msg.message,
          edited_at: remoteHistory.edited_at || msg.edited_at,
        });
      }
    } catch (err) {
      console.warn("Could not fetch remote edit history, using local history payload", err);
    } finally {
      setMsgHistoryLoading(false);
    }
  }, [selectedContactId]);

  const handleCloseHistory = useCallback(() => {
    setActiveHistoryMsgId(null);
    setHistoryModalData(null);
    setMsgHistoryLoading(false);
  }, []);

  const handleDeleteMessage = useCallback(async (messageId) => {
    if (!selectedContactId) return;
    if (!window.confirm("Are you sure you want to delete this message for you? It will still be visible to other participants.")) {
      return;
    }

    try {
      await deleteTicketMessage(selectedContactId, messageId);
      setMessages(prev => prev.filter(m => m.id !== messageId && m._id !== messageId));
    } catch (err) {
      console.error("Failed to delete message", err);
      window.alert("Failed to delete message. Please try again.");
    }
  }, [selectedContactId]);

  // Restore conversation by reopening ticket
  const handleReopenTicket = useCallback(async (ticketId) => {
    if (!ticketId || reopening) return;
    const numericId = Number(String(ticketId).replace(/\D/g, ''));
    if (!numericId) return;

    setReopening(true);
    try {
      await updateTicket({
        ticketId: numericId,
        statusId: 8, // Reopened
      });

      // Optimistically update local tickets state
      setTickets(prev => prev.map(t => {
        const tId = t.ticket_ID || t.id;
        const match = Number(String(tId).replace(/\D/g, '')) === numericId || String(tId) === String(ticketId);
        if (match) {
          return {
            ...t,
            status: 'Reopened',
            status_name: 'Reopened',
            assigned_to: null,
            assigned: [],
          };
        }
        return t;
      }));

      setConversationTab('active');
      setSelectedContactId(ticketId);
    } catch (err) {
      console.error("Failed to reopen ticket", err);
      window.alert(err?.response?.data?.message || "Failed to reopen ticket. Please try again.");
    } finally {
      setReopening(false);
    }
  }, [reopening]);

  return (
    <div className="flex flex-col h-[calc(100vh-8rem)] w-full min-h-[500px]">
      <div className="relative flex flex-1 bg-card rounded-xl shadow-xs border border-border overflow-hidden min-h-0">
        {/* Mobile backdrop for conversation list drawer */}
        {mobileListOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs md:hidden"
            onClick={() => setMobileListOpen(false)}
            aria-hidden="true"
            data-testid="mobile-contacts-backdrop"
          />
        )}

        {/* ── Left Panel ── */}
        <div
          className={`
            ${selectedContact
              ? 'fixed inset-y-0 left-0 z-50 w-[300px] sm:w-[360px] bg-card shadow-2xl transition-transform duration-200 ease-in-out ' + (mobileListOpen ? 'translate-x-0' : '-translate-x-full')
              : 'w-full'
            }
            md:static md:z-auto md:w-[360px] lg:w-[380px] md:shadow-none md:translate-x-0 border-r border-border flex flex-col shrink-0
          `}
        >
          {/* Active / Archive Conversation Tabs */}
          <div className="flex items-center gap-1 p-2 bg-slate-50 border-b border-border shrink-0">
            <button
              onClick={() => setConversationTab('active')}
              className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                conversationTab === 'active'
                  ? 'bg-card text-primary shadow-xs border border-border'
                  : 'text-slate-muted hover:text-slate-dark hover:bg-slate-100'
              }`}
            >
              <MessageCircle size={14} />
              <span>Active</span>
              {activeContacts.length > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-primary/10 text-primary font-semibold">
                  {activeContacts.length}
                </span>
              )}
            </button>
            <button
              onClick={() => setConversationTab('archived')}
              className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                conversationTab === 'archived'
                  ? 'bg-card text-primary shadow-xs border border-border'
                  : 'text-slate-muted hover:text-slate-dark hover:bg-slate-100'
              }`}
            >
              <Archive size={14} />
              <span>Archive</span>
              {archivedContacts.length > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-amber-500/10 text-amber-700 font-semibold">
                  {archivedContacts.length}
                </span>
              )}
            </button>
            {selectedContact && (
              <button
                type="button"
                onClick={() => setMobileListOpen(false)}
                className="p-1.5 text-slate-muted hover:text-slate-dark hover:bg-slate-200 rounded-lg transition-colors cursor-pointer md:hidden shrink-0"
                title="Close"
                aria-label="Close"
                data-testid="close-contacts-drawer"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {/* Filter bar — CS: External / Internal */}
          {isCS && (
            <div className="flex items-center gap-2 p-3 pb-2 border-b border-border shrink-0 flex-wrap">
              <button
                onClick={() => setCsFilter('external')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  csFilter === 'external'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'bg-slate-100 text-slate-muted hover:bg-slate-200'
                }`}
              >
                <Users size={13} />
                External
              </button>
              <button
                onClick={() => setCsFilter('internal')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  csFilter === 'internal'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'bg-slate-100 text-slate-muted hover:bg-slate-200'
                }`}
              >
                <User size={13} />
                Internal
              </button>
            </div>
          )}

          {/* Contact list */}
          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="p-8 text-center text-gray-400">Loading tickets...</div>
            ) : displayedContacts.length === 0 ? (
              <div className="p-8 text-center">
                {conversationTab === 'active' ? (
                  <>
                    <MessageCircle size={32} className="mx-auto text-gray-300 mb-2" />
                    <p className="text-sm text-gray-400">No active ticket conversations</p>
                  </>
                ) : (
                  <>
                    <Archive size={32} className="mx-auto text-gray-300 mb-2" />
                    <p className="text-sm text-gray-400">No archived ticket conversations</p>
                  </>
                )}
              </div>
            ) : (
              displayedContacts.map((contact, cIdx) => {
                const numericContactTicketId = Number(
                  contact.ticket_ID || String(contact.id || '').replace(/\D/g, '')
                );
                const notifUnreadCount = numericContactTicketId
                  ? (unreadByTicketId.get(numericContactTicketId)?.length || 0)
                  : 0;
                const echoUnreadCount = numericContactTicketId
                  ? (unreadEchoByTicketId.get(numericContactTicketId) || 0)
                  : 0;
                const unreadCountForContact = Math.max(notifUnreadCount, echoUnreadCount);
                const isUnread = unreadCountForContact > 0;
                const isSelected = selectedContactId === contact.id;

                return (
                  <button
                    key={contact.id ? `contact-${contact.id}` : `contact-idx-${cIdx}`}
                    onClick={() => handleSelectContact(contact.id)}
                    className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-all border-b border-gray-50 cursor-pointer ${
                      isUnread && isSelected
                        ? 'bg-[#252578]/10 border-l-4 border-l-[#2E85D8]'
                        : isUnread
                          ? 'bg-[#2E85D8]/10 hover:bg-[#2E85D8]/15 border-l-4 border-l-[#2E85D8]'
                          : isSelected
                            ? 'bg-[#252578]/5 hover:bg-gray-50'
                            : 'hover:bg-gray-50'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <Avatar name={contact.subtitle} />
                      {!contact.isArchived && (
                        <span
                          className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-green-500 ring-2 ring-white"
                          title="Active CS"
                          aria-label="Active CS"
                        />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-sm truncate ${
                            isUnread ? 'font-bold text-[#252578]' : 'font-semibold text-gray-800'
                          }`}
                        >
                          {contact.displayTitle}
                        </span>
                        {isUnread && (
                          <span
                            className="shrink-0 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-[#2E85D8] text-white text-[10px] font-bold"
                            aria-label={`${unreadCountForContact} unread`}
                          >
                            {unreadCountForContact}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between mt-0.5">
                        <span
                          className={`text-xs truncate ${
                            isUnread ? 'font-medium text-slate-700' : 'text-gray-500'
                          }`}
                        >
                          {contact.subtitle}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* ── Right Panel ── */}
        {selectedContact ? (
          <div className="flex-1 flex flex-row min-w-0">
            {/* Chat Area */}
            <div className="flex-1 flex flex-col min-w-0 border-r border-gray-100">
              {/* Conversation header */}
              <div className="flex items-center justify-between px-3 sm:px-6 py-3 sm:py-4 border-b border-border bg-card shrink-0 gap-2">
                <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setMobileListOpen(true)}
                    className="p-1.5 -ml-1 text-slate-muted hover:text-slate-dark hover:bg-slate-100 rounded-lg transition-colors cursor-pointer md:hidden shrink-0"
                    title="Open conversations"
                    aria-label="Open conversations"
                    data-testid="mobile-messages-toggle"
                  >
                    <Menu size={20} />
                  </button>
                  <Avatar name={selectedContact.subtitle} />
                  <div className="min-w-0">
                    <p className="font-semibold text-sm text-slate-dark truncate">{selectedContact.displayTitle}</p>
                    <p className="text-xs text-slate-muted truncate">
                      {isCustomer ? `Ticket ${selectedContact.ticketNumber || `TKT-${String(selectedContact.ticket_ID || selectedContact.id).padStart(4, '0')}`}` : `Client: ${selectedContact.subtitle}`} • Status: {selectedContact.status}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowDetailsSidebar(!showDetailsSidebar)}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0 ${
                    showDetailsSidebar
                      ? 'bg-primary text-primary-foreground border-primary shadow-xs'
                      : 'bg-card text-slate-dark border-border hover:bg-slate-50'
                  }`}
                  title="Toggle Ticket Details"
                >
                  <AlertCircle size={14} />
                  <span className="hidden sm:inline">Ticket Details</span>
                </button>
              </div>

              {/* Archive Banner Notice */}
              {selectedContact.isArchived && (
                <div className="bg-amber-50 border-b border-amber-300 px-3 sm:px-6 py-3 flex items-center justify-between gap-4 select-none animate-in fade-in duration-200">
                  <div className="flex items-center gap-2 text-xs text-amber-950 font-semibold">
                    <Archive size={16} className="text-amber-800 shrink-0" />
                    <span>
                      <strong className="text-amber-950 font-bold">Archived Conversation:</strong> This ticket is Closed. The message thread is locked and read-only.
                    </span>
                  </div>
                </div>
              )}

              {/* Messages */}
              <div ref={messagesContainerRef} className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 space-y-3 bg-page">
                {messagesLoading ? (
                  <div className="text-center py-8 text-slate-muted">Loading chat history...</div>
                ) : currentTicketMessages.length === 0 ? (
                  <div className="text-center py-8 text-slate-muted">
                    <MessageCircle size={28} className="mx-auto text-slate-300 mb-1" />
                    <p className="text-xs">No messages yet. Send a message to start the conversation.</p>
                  </div>
                ) : (
                  currentTicketMessages.map((msg, idx) => {
                    const msgId = msg.id || msg._id || `msg-${idx}`;
                    const isMine = (msg.sender_type === userType && Number(msg.sender_id) === Number(userId)) ||
                                   (msg.sender_type === 'cs' && userType === 'cs');
                    const isAuthor = msg.sender_type === userType && Number(msg.sender_id) === Number(userId);
                    const showNewMessagesBanner = idx === firstNewMessageIndex;

                    if (msg.sender_type === 'system' || msg.sender_name === 'System') {
                      return (
                        <React.Fragment key={msg.id ? `sys-${msg.id}` : (msg._id ? `sys-${msg._id}` : `sys-idx-${idx}`)}>
                          {showNewMessagesBanner && (
                            <div className="flex items-center my-4 select-none">
                              <div className="flex-1 border-t border-gray-200"></div>
                              <span className="mx-4 text-[10px] font-bold text-gray-600 bg-gray-50 px-2.5 py-1 rounded-full uppercase tracking-wider shadow-sm border border-gray-200 flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-gray-400 animate-pulse shrink-0"></span>
                                New Messages
                              </span>
                              <div className="flex-1 border-t border-gray-200"></div>
                            </div>
                          )}
                          <div className="flex justify-center my-3 select-none">
                            <span className="text-[11px] text-gray-500 bg-gray-100 border border-gray-200/50 px-3.5 py-1.5 rounded-full shadow-xs flex items-center gap-1.5 font-medium max-w-[90%] text-center">
                              <AlertCircle size={12} className="text-gray-400 shrink-0" />
                              {msg.message}
                            </span>
                          </div>
                        </React.Fragment>
                      );
                    }

                    return (
                      <React.Fragment key={msg.clientKey ? `msg-${msg.clientKey}` : (msg.id ? `msg-${msg.id}` : (msg._id ? `msg-${msg._id}` : `msg-idx-${idx}`))}>
                        {showNewMessagesBanner && (
                          <div className="flex items-center my-4 select-none">
                            <div className="flex-1 border-t border-gray-200"></div>
                            <span className="mx-4 text-[10px] font-bold text-gray-600 bg-gray-50 px-2.5 py-1 rounded-full uppercase tracking-wider shadow-sm border border-gray-200 flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-gray-400 animate-pulse shrink-0"></span>
                              New Messages
                            </span>
                            <div className="flex-1 border-t border-gray-200"></div>
                          </div>
                        )}
                        <div className={`flex ${isMine ? 'justify-end' : 'justify-start'} group/msg`}>
                          <div className="max-w-[75%] flex flex-col">
                          <div className={`text-[10px] text-slate-muted mb-0.5 px-1 flex items-center gap-1.5 flex-wrap ${isMine ? 'justify-end' : 'justify-start'}`}>
                            <span className="font-semibold text-slate-700">{chatSenderLabel(msg)}</span>
                            {renderRoleBadge(msg)}
                          </div>
                          
                          <div className={`flex items-center gap-2 ${isMine ? 'flex-row-reverse' : 'flex-row'}`}>
                            {/* Message Bubble */}
                            <div className={`px-4 py-2.5 transition-opacity ${msg.isPending ? 'opacity-70' : ''} ${
                              isMine
                                ? 'bg-primary text-primary-foreground rounded-2xl rounded-br-md'
                                : 'bg-card text-slate-dark border border-border rounded-2xl rounded-bl-md shadow-xs'
                            }`}>
                              {editingMessageId === msgId ? (
                                <div className="flex flex-col gap-2 min-w-[240px] sm:min-w-[320px]">
                                  <textarea
                                    value={editInputText}
                                    onChange={e => {
                                      setEditInputText(e.target.value);
                                      if (editError) setEditError(null);
                                    }}
                                    rows={3}
                                    className="w-full text-sm text-gray-800 bg-white border border-gray-300 rounded-lg p-2.5 focus:outline-none focus:ring-2 focus:ring-[#252578] resize-none"
                                    autoFocus
                                    placeholder="Edit your message..."
                                    onKeyDown={e => {
                                      if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        handleUpdateMessage(msgId);
                                      }
                                      if (e.key === 'Escape') handleCancelEdit();
                                    }}
                                  />
                                  {editError && (
                                    <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded p-2 flex items-start gap-1.5 animate-in fade-in duration-150">
                                      <AlertCircle size={14} className="shrink-0 mt-0.5" />
                                      <span>{editError}</span>
                                    </div>
                                  )}
                                  <div className="flex items-center justify-between text-xs pt-1">
                                    <span className="text-[10px] text-gray-400">Esc to cancel • Enter to save</span>
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={handleCancelEdit}
                                        disabled={editSaving}
                                        className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 font-medium cursor-pointer transition-colors"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleUpdateMessage(msgId)}
                                        disabled={!editInputText.trim() || editSaving}
                                        className="px-3 py-1 bg-primary text-primary-foreground hover:opacity-90 rounded font-semibold cursor-pointer disabled:opacity-50 transition-opacity flex items-center gap-1.5"
                                      >
                                        {editSaving && <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></span>}
                                        <span>Save</span>
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  {msg.message && (
                                    <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">{msg.message}</p>
                                  )}
                                  {/* Fallback if message has no text and no attachments so it never renders a blank blue rectangle */}
                                  {!msg.message && (!msg.attachments || msg.attachments.length === 0) && (
                                    <p className="text-xs italic opacity-75">Message has no content</p>
                                  )}
                                  {/* Inline Attachments */}
                                  {Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                                    <div className={`flex flex-col gap-1.5 ${msg.message ? 'mt-2 pt-2 border-t' : ''} ${isMine ? 'border-primary-foreground/20' : 'border-border'}`}>
                                      {msg.attachments.map((att, attIdx) => {
                                        const isQuarantined = att.scan_status === 'quarantined' || Boolean(att.threat_alert);
                                        const isScanning = att.scan_status === 'pending' || Boolean(att.isScanning);
                                        const formattedSize = att.file_size ? `${(att.file_size / 1024).toFixed(0)} KB` : '';
                                        const fileUrl = att.url || att.file_path || null;

                                        if (isQuarantined) {
                                          return (
                                            <div
                                              key={attIdx}
                                              className="flex items-start gap-2 p-2 rounded-lg bg-red-50 text-red-900 border border-red-200 text-xs text-left"
                                            >
                                              <ShieldAlert size={16} className="text-red-600 shrink-0 mt-0.5" />
                                              <div className="flex-1 min-w-0">
                                                <p className="font-semibold truncate">{att.name || 'Quarantined File'}</p>
                                                <p className="text-[10px] text-red-600 leading-tight">
                                                  {att.threat_alert || 'File was flagged as a security threat and blocked.'}
                                                </p>
                                              </div>
                                            </div>
                                          );
                                        }

                                        if (isScanning) {
                                          return (
                                            <div
                                              key={attIdx}
                                              className={`flex items-center gap-2.5 p-2.5 rounded-xl text-xs text-left transition-all ${
                                                isMine
                                                  ? 'bg-white/15 text-white border border-white/25 shadow-xs'
                                                  : 'bg-amber-50 text-amber-950 border border-amber-200 shadow-xs'
                                              }`}
                                            >
                                              <Loader2 size={16} className={`animate-spin shrink-0 ${isMine ? 'text-amber-300' : 'text-amber-600'}`} />
                                              <div className="flex-1 min-w-0">
                                                <p className="font-semibold truncate">{att.name || 'Attachment'}</p>
                                                <p className={`text-[10px] font-medium flex items-center gap-1 ${isMine ? 'text-amber-200' : 'text-amber-700'}`}>
                                                  <span>{fileLimits.malwareScanningEnabled ? 'Scanning for threats... (Checking file for malware)' : 'Uploading file...'}</span>
                                                </p>
                                              </div>
                                              <span className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full shrink-0 ${
                                                isMine ? 'bg-amber-400/25 text-amber-200 border border-amber-300/30' : 'bg-amber-100 text-amber-800 border border-amber-300'
                                              }`}>
                                                {fileLimits.malwareScanningEnabled ? 'Scanning' : 'Uploading'}
                                              </span>
                                            </div>
                                          );
                                        }

                                        const attName = att.name || att.file_name || 'attachment';
                                        const isImageAtt =
                                          /\.(png|jpe?g|gif|webp|bmp|svg)(\?.*)?$/i.test(attName || '') ||
                                          /\.(png|jpe?g|gif|webp|bmp|svg)(\?.*)?$/i.test(fileUrl || '') ||
                                          String(att.mime_type || att.file_type || '').toLowerCase().startsWith('image/');

                                        if (isImageAtt && fileUrl) {
                                          return (
                                            <div key={attIdx} className="space-y-1.5 text-left">
                                              <div className={`overflow-hidden rounded-xl border max-w-[280px] sm:max-w-[340px] ${
                                                isMine ? 'border-white/20 bg-black/10' : 'border-gray-200 bg-gray-50'
                                              }`}>
                                                <img
                                                  src={fileUrl}
                                                  alt={attName}
                                                  loading="lazy"
                                                  className="w-full max-h-[260px] object-contain bg-white block"
                                                />
                                                <div className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] ${
                                                  isMine ? 'bg-white/10 text-white' : 'bg-gray-50 text-slate-800 border-t border-gray-200'
                                                }`}>
                                                  <div className="min-w-0 flex-1">
                                                    <p className="truncate font-semibold leading-tight">{attName}</p>
                                                    {formattedSize && (
                                                      <p className={`text-[10px] ${isMine ? 'text-white/70' : 'text-slate-400'}`}>
                                                        {formattedSize}
                                                      </p>
                                                    )}
                                                  </div>
                                                  <a
                                                    href={fileUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="shrink-0 opacity-80 hover:opacity-100 p-1 rounded"
                                                    title={`Download ${attName}`}
                                                  >
                                                    <Download size={14} />
                                                  </a>
                                                </div>
                                              </div>
                                            </div>
                                          );
                                        }

                                        return (
                                          <a
                                            key={attIdx}
                                            href="#"
                                            role="button"
                                            onClick={(e) => {
                                              e.preventDefault();
                                              if (fileUrl) downloadAttachment(fileUrl, att.name).catch(() => window.alert('This file could not be downloaded. You may not have access to it.'));
                                            }}
                                            className={`flex items-center gap-2 p-2 rounded-lg transition-colors group/att ${
                                              isMine
                                                ? 'bg-white/10 hover:bg-white/20 text-white'
                                                : 'bg-gray-50 hover:bg-gray-100 text-slate-800 border border-gray-200'
                                            }`}
                                            title={`Download ${att.name || 'file'}`}
                                          >
                                            <FileText size={16} className="shrink-0 opacity-80 group-hover/att:opacity-100" />
                                            <div className="flex-1 min-w-0 text-left">
                                              <p className="text-xs font-semibold truncate leading-tight">{att.name || 'attachment'}</p>
                                              {formattedSize && (
                                                <p className={`text-[10px] ${isMine ? 'text-white/70' : 'text-slate-400'}`}>
                                                  {formattedSize}
                                                </p>
                                              )}
                                            </div>
                                            <Download size={14} className="shrink-0 opacity-70 group-hover/att:opacity-100" />
                                          </a>
                                        );
                                      })}
                                    </div>
                                  )}
                                  {/* Optimistic sending / scanning indicator */}
                                  {msg.isPending && Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                                    <div className={`mt-2 pt-1.5 border-t flex items-center justify-between text-[10px] ${
                                      isMine ? 'border-white/15 text-white/70' : 'border-gray-200 text-slate-400'
                                    }`}>
                                      <span className="flex items-center gap-1 font-medium">
                                        <Loader2 size={11} className="animate-spin" />
                                        {fileLimits.malwareScanningEnabled ? 'Scanning file for malware...' : 'Uploading attachment...'}
                                      </span>
                                      <span className="italic opacity-80">Sending</span>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>

                            {/* Options Menu Trigger & Dropdown */}
                            {editingMessageId !== msgId && !selectedContact.isArchived && (
                              <div className="relative flex items-center">
                                <button
                                  onClick={() => setActiveMenuMsgId(activeMenuMsgId === msgId ? null : msgId)}
                                  className="opacity-0 group-hover/msg:opacity-100 text-gray-400 hover:text-gray-600 transition-opacity p-1 rounded-full hover:bg-gray-100 cursor-pointer flex items-center justify-center"
                                  title="Options"
                                >
                                  <MoreVertical size={14} />
                                </button>
                                {activeMenuMsgId === msgId && (
                                  <div className={`absolute bottom-6 bg-white border border-gray-200 rounded-lg shadow-lg py-1 z-10 w-32 text-left text-xs ${isMine ? 'right-0' : 'left-0'}`}>
                                    {/* Spec 0037 (AC-17): a message that carries files stays exactly as sent. */}
                                    {!isPolicyReadOnly && isAuthor && isWithinEditWindow(msg) && !(msg.attachments?.length > 0) && (
                                      <button
                                        onClick={() => handleStartEdit(msg)}
                                        className="w-full px-3 py-1.5 hover:bg-gray-50 flex items-center gap-1.5 text-gray-700 cursor-pointer font-medium whitespace-nowrap"
                                      >
                                        <Edit2 size={12} />
                                        Edit
                                      </button>
                                    )}
                                    <button
                                      onClick={() => {
                                        handleDeleteMessage(msgId);
                                        setActiveMenuMsgId(null);
                                      }}
                                      className="w-full px-3 py-1.5 hover:bg-gray-50 flex items-center gap-1.5 text-red-600 hover:text-red-700 cursor-pointer font-medium whitespace-nowrap"
                                    >
                                      <Trash2 size={12} />
                                      Delete for you
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Footer / Edit Indicator & History Trigger */}
                          <div className={`flex items-center gap-1.5 mt-1 text-[10px] text-gray-400 ${isMine ? 'justify-end' : 'justify-start'}`}>
                            <span title={formatDisplayDate(msg.created_at)}>{formatTime(msg.created_at)}</span>
                            {(msg.is_edited || msg.edited || (msg.edit_history && msg.edit_history.length > 0)) && (
                              <button
                                type="button"
                                onClick={() => handleOpenHistory(msg)}
                                className="text-slate-400 hover:text-primary transition-colors underline cursor-pointer font-medium text-[9px] flex items-center gap-0.5"
                                title="Click to view edit history"
                              >
                                <span>(edited{msg.edited_at ? ` • ${formatTime(msg.edited_at)}` : ''})</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                      </React.Fragment>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Input / Closed & Archived Banner */}
              {selectedContact.isArchived ? (
                <div className="flex items-center justify-center gap-2 px-6 py-4 border-t border-amber-300 bg-amber-50 flex-shrink-0">
                  <AlertCircle className="text-amber-800 shrink-0" size={18} />
                  <p className="text-xs text-amber-950 font-semibold">
                    This conversation is archived because the ticket is Closed. The message thread is locked and read-only.
                  </p>
                </div>
              ) : needsToJoin ? (
                <div
                  data-testid="join-conversation-bar"
                  className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-border bg-page flex-shrink-0"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground">This ticket was escalated to you.</p>
                    <p className="text-xs text-muted-foreground">
                      Join the conversation to send messages. Everyone in the thread sees that you joined.
                    </p>
                    {joinError && <p role="alert" className="text-xs text-destructive mt-1">{joinError}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={handleJoinConversation}
                    disabled={isJoining}
                    className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary/90 disabled:opacity-60 cursor-pointer"
                  >
                    {isJoining ? <Loader2 size={14} className="animate-spin" /> : <Users size={14} />}
                    Join conversation
                  </button>
                </div>
              ) : isCS && !selectedContact.is_internal && selectedContact.type !== 'internal' && Number(selectedContact.requested_by) === Number(user?.emp_id ?? user?.id) ? (
                <div className="flex items-center justify-center gap-2 px-6 py-4 border-t border-amber-300 bg-amber-50 flex-shrink-0">
                  <AlertCircle className="text-amber-800 shrink-0" size={18} />
                  <p className="text-xs text-amber-950 font-semibold">
                    You cannot send messages on an external ticket you created.
                  </p>
                </div>
              ) : isPolicyReadOnly ? (
                <div
                  data-testid="messaging-readonly-banner"
                  className="flex items-center justify-center gap-2 px-6 py-4 border-t border-amber-300 bg-amber-50 flex-shrink-0"
                >
                  <AlertCircle className="text-amber-800 shrink-0" size={18} />
                  <p className="text-xs text-amber-950 font-semibold">
                    {policyReadOnlyReason}
                  </p>
                </div>
              ) : (
                <div className="px-3 sm:px-6 py-3 sm:py-4 border-t border-border bg-card shrink-0">
                  {/* Inline upload error banner with retry guidance */}
                  {uploadError && (
                    <div className="flex items-start gap-2 mb-3 p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl animate-in fade-in">
                      <AlertCircle size={14} className="shrink-0 mt-0.5 text-red-600" />
                      <div className="flex-1">
                        <p className="font-semibold">{uploadError}</p>
                        <p className="text-[11px] text-red-600/80">Your message text and attachments were preserved. You can edit them and retry sending.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setUploadError(null)}
                        className="text-red-400 hover:text-red-600 p-0.5 cursor-pointer"
                        title="Dismiss"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}

                  {/* Attached files preview chips */}
                  {selectedFiles.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 mb-3 p-2 bg-gray-50 border border-gray-200 rounded-xl">
                      {selectedFiles.map((file, fIdx) => (
                        <div
                          key={fIdx}
                          className="flex items-center gap-1.5 px-2.5 py-1 bg-white border border-gray-200 rounded-lg text-xs shadow-xs"
                        >
                          <FileText size={14} className="text-primary shrink-0" />
                          <span className="font-medium text-slate-700 max-w-[140px] truncate">{file.name}</span>
                          <span className="text-[10px] text-slate-400">({(file.size / 1024).toFixed(0)} KB)</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveFile(fIdx)}
                            disabled={isSending}
                            className="text-slate-400 hover:text-red-500 transition-colors ml-1 p-0.5 rounded cursor-pointer disabled:opacity-50"
                            title="Remove file"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Composer Input controls */}
                  <div className="flex items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      onChange={handleFileSelect}
                      className="hidden"
                      accept={fileLimits.accept}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isSending || selectedFiles.length >= fileLimits.maxFileCount}
                      className="p-2.5 text-slate-500 hover:text-primary hover:bg-slate-100 rounded-xl transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                      title={`Attach files (max ${fileLimits.maxFileCount}, up to ${fileLimits.maxFileSizeMB}MB each)`}
                      aria-label="Attach files"
                    >
                      <Paperclip size={18} />
                    </button>
                    <input
                      type="text"
                      value={messageInput}
                      onChange={e => setMessageInput(e.target.value)}
                      onKeyDown={handleKeyDown}
                      onFocus={handleInputFocus}
                      placeholder={selectedFiles.length > 0 ? "Add an optional caption..." : "Type a message..."}
                      className="flex-1 rounded-xl border border-border px-4 py-2.5 text-sm outline-none transition-all focus:border-accent focus:ring-2 focus:ring-accent/20"
                    />
                    <button
                      onClick={handleSend}
                      disabled={(!messageInput.trim() && selectedFiles.length === 0) || isSending}
                      className="bg-primary text-primary-foreground rounded-xl px-4 py-2.5 transition-all hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center shrink-0"
                      title="Send message"
                      aria-label="Send message"
                    >
                      {isSending ? (
                        <Loader2 size={18} className="animate-spin" />
                      ) : (
                        <Send size={18} />
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Collapsible details sidebar */}
            {showDetailsSidebar && (
              <>
                <div
                  className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs lg:hidden"
                  onClick={() => setShowDetailsSidebar(false)}
                  aria-hidden="true"
                  data-testid="mobile-details-backdrop"
                />
                <div className="fixed inset-y-0 right-0 z-50 w-[300px] sm:w-[360px] lg:static lg:z-auto lg:w-[320px] xl:w-[360px] bg-card flex flex-col shrink-0 overflow-hidden border-l border-border select-none shadow-2xl lg:shadow-none">
                  <div className="p-3 border-b border-border flex items-center justify-between">
                    <h3 className="font-bold text-slate-dark text-sm">Ticket Details</h3>
                    <button
                      onClick={() => setShowDetailsSidebar(false)}
                      className="text-slate-muted hover:text-slate-dark p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
                      title="Close Ticket Details"
                      aria-label="Close Ticket Details"
                    >
                      <X size={16} />
                    </button>
                  </div>

                {/* Tab Navigation */}
                <div className="flex border-b border-border bg-gray-50/70 p-1 gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSidebarTab('info')}
                    className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      sidebarTab === 'info'
                        ? 'bg-white text-[#252578] shadow-xs border border-gray-200'
                        : 'text-slate-muted hover:text-slate-dark hover:bg-white/50'
                    }`}
                  >
                    <Info size={13} />
                    <span>Info</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSidebarTab('history')}
                    className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      sidebarTab === 'history'
                        ? 'bg-white text-[#252578] shadow-xs border border-gray-200'
                        : 'text-slate-muted hover:text-slate-dark hover:bg-white/50'
                    }`}
                  >
                    <History size={13} />
                    <span>History</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSidebarTab('ai')}
                    className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      sidebarTab === 'ai'
                        ? 'bg-white text-[#252578] shadow-xs border border-gray-200'
                        : 'text-slate-muted hover:text-slate-dark hover:bg-white/50'
                    }`}
                  >
                    <Sparkles size={13} className="text-[#2E85D8]" />
                    <span>AI Chat</span>
                  </button>
                </div>

                {/* Tab Content */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  {sidebarTab === 'info' && (
                    <>
                      <div>
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Ticket ID</p>
                        <p className="text-sm font-bold text-gray-800 mt-0.5">
                          {selectedContact.ticketNumber
                            || (typeof selectedContact.id === 'number'
                              ? `TKT-${String(selectedContact.id).padStart(4, '0')}`
                              : selectedContact.id)}
                        </p>
                      </div>

                      <div>
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Title</p>
                        <p className="text-xs font-semibold text-gray-700 mt-0.5 whitespace-normal break-words leading-relaxed">
                          {selectedContact.displayTitle}
                        </p>
                      </div>

                      <div className="flex gap-4">
                        <div className="flex-1">
                          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Status</p>
                          <div className="mt-1">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              statusBadges[selectedContact.status] || 'bg-gray-50 text-gray-700 border-gray-100'
                            }`}>
                              {selectedContact.status}
                            </span>
                          </div>
                        </div>
                        <div className="flex-1">
                          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Priority</p>
                          <div className="mt-1">
                            <PriorityBadge
                              priority={selectedContact.priority}
                              color={selectedContact.priority_color}
                              size="sm"
                            />
                          </div>
                        </div>
                      </div>

                      {selectedContact.isArchived && (
                        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs text-amber-950 font-bold">
                            <Archive size={14} className="text-amber-800" />
                            <span>Archived Conversation</span>
                          </div>
                          <p className="text-[11px] text-amber-900 font-semibold leading-normal">
                            This conversation is stored in Archive because the ticket is Closed. The message thread is locked and read-only.
                          </p>
                        </div>
                      )}

                      <div>
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Category</p>
                        <p className="text-xs font-medium text-gray-700 mt-0.5">{selectedContact.category}</p>
                      </div>

                      <div>
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Equipment</p>
                        <p className="text-xs font-medium text-gray-700 mt-0.5">{selectedContact.equipment}</p>
                      </div>

                      <div>
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Date Created</p>
                        <p className="text-xs font-medium text-gray-700 mt-0.5">
                          {selectedContact.date ? formatDisplayDate(selectedContact.date) : 'N/A'}
                        </p>
                      </div>

                      <div className="border-t border-gray-100 pt-3">
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Description</p>
                        <p className="text-xs text-gray-600 mt-1 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                          {selectedContact.description}
                        </p>
                      </div>
                    </>
                  )}

                  {sidebarTab === 'history' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between pb-1">
                        <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Ticket Timeline</span>
                        <span className="text-[10px] text-gray-400 font-mono">
                          {ticketHistory ? `${ticketHistory.length} events` : ''}
                        </span>
                      </div>

                      {historyLoading ? (
                        <div className="text-center py-8 text-xs text-slate-muted animate-pulse">
                          Loading ticket history...
                        </div>
                      ) : !ticketHistory || ticketHistory.length === 0 ? (
                        <div className="text-center py-8 text-xs text-slate-muted bg-gray-50 rounded-xl p-4 border border-dashed border-gray-200">
                          No history events recorded for this ticket.
                        </div>
                      ) : (
                        <div className="space-y-0 ml-1">
                          {ticketHistory.map((evt, idx) => {
                            const isLast = idx === ticketHistory.length - 1;
                            return (
                              <div key={evt.id || idx} className="flex items-start gap-3 text-left text-xs">
                                <div className="flex flex-col items-center self-stretch shrink-0 w-3">
                                  <span className="w-2.5 h-2.5 rounded-full shrink-0 mt-1 bg-[#252578] ring-4 ring-white" />
                                  {!isLast && <div className="w-[2px] bg-gray-200 flex-1 my-0.5" />}
                                </div>
                                <div className={`flex-1 min-w-0 ${!isLast ? 'pb-4' : 'pb-1'}`}>
                                  <p className="text-xs font-semibold text-gray-800 leading-snug">
                                    {evt.text || evt.details || evt.action || 'Ticket updated'}
                                  </p>
                                  {evt.author && (
                                    <p className="text-[11px] text-gray-500 mt-0.5 font-medium">
                                      By: {evt.author}
                                    </p>
                                  )}
                                  <p className="text-[10px] text-gray-400 mt-0.5">
                                    {formatDisplayDate(evt.timestamp || evt.created_at)}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {sidebarTab === 'ai' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between pb-1">
                        <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">AI Conversation History</span>
                      </div>

                      {aiLoading ? (
                        <div className="text-center py-8 text-xs text-slate-muted animate-pulse">
                          Loading AI conversation...
                        </div>
                      ) : activeAiMessages.length === 0 ? (
                        <div className="text-center py-8 text-xs text-slate-muted bg-gray-50 rounded-xl p-4 border border-dashed border-gray-200">
                          <Bot size={24} className="mx-auto text-gray-300 mb-2" />
                          <p className="font-semibold text-gray-600">No AI Conversations Found</p>
                          <p className="text-[11px] text-gray-400 mt-1">This ticket did not originate from an AI triage conversation or no sessions were logged.</p>
                        </div>
                      ) : (
                        <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                          {activeAiMessages.map((msg, idx) => {
                            const isUser = msg.role === 'user';
                            return (
                              <div
                                key={msg.id || idx}
                                className={`p-3 rounded-xl text-xs leading-relaxed ${
                                  isUser
                                    ? 'bg-blue-50 text-blue-950 border border-blue-100 ml-3'
                                    : 'bg-white text-gray-800 border border-gray-200 mr-3 shadow-xs'
                                }`}
                              >
                                <div className="flex items-center justify-between mb-1">
                                  <span className={`text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                                    isUser ? 'text-[#252578]' : 'text-emerald-700'
                                  }`}>
                                    {isUser ? <User size={11} /> : <Bot size={11} />}
                                    {isUser ? 'Customer' : 'Gemini AI Assistant'}
                                  </span>
                                  {msg.timestamp && (
                                    <span className="text-[9px] text-gray-400 font-mono">
                                      {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                  )}
                                </div>
                                <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              </>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center bg-[#f4f7fb]/50">
            <div className="text-center">
              <MessageCircle size={48} className="mx-auto text-gray-300 mb-3" />
              <p className="text-gray-400 font-medium">Select a conversation</p>
              <p className="text-xs text-gray-300 mt-1">Choose a ticket from the left panel</p>
            </div>
          </div>
        )}

      {/* Edit History Modal */}
      {historyModalData && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs overscroll-none animate-in fade-in duration-150"
          onClick={handleCloseHistory}
        >
          <div
            className="bg-card text-card-foreground border border-border rounded-2xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={e => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-history-title"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-muted/30">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                  <History size={16} />
                </div>
                <div>
                  <h3 id="edit-history-title" className="text-sm font-semibold text-foreground">
                    Message Edit History
                  </h3>
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 mt-0.5">
                    <Clock size={11} />
                    <span>Originally sent {formatDisplayDate(historyModalData.original_sent_at)}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseHistory}
                className="text-muted-foreground hover:text-foreground p-1.5 rounded-lg hover:bg-muted transition-colors cursor-pointer"
                title="Close"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4">
              {msgHistoryLoading ? (
                <div className="flex flex-col items-center justify-center py-12 text-slate-muted gap-2">
                  <span className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin"></span>
                  <p className="text-xs">Fetching version history...</p>
                </div>
              ) : (
                <>
                  {/* Current Active Version */}
                  <div className="border border-primary/30 bg-primary/5 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-primary flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-primary animate-pulse"></span>
                        Current Version (Active)
                      </span>
                      {historyModalData.edited_at && (
                        <span className="text-[11px] text-muted-foreground font-mono">
                          {formatDisplayDate(historyModalData.edited_at)}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-foreground whitespace-pre-wrap break-words leading-relaxed bg-card/60 p-2.5 rounded-lg border border-border">
                      {historyModalData.current_content}
                    </p>
                  </div>

                  {/* Prior Versions */}
                  <div>
                    <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Prior Versions ({historyModalData.history?.length || 0})
                    </h4>

                    {(!historyModalData.history || historyModalData.history.length === 0) ? (
                      <p className="text-xs text-muted-foreground italic py-3 text-center bg-muted/20 rounded-lg">
                        No previous edits recorded for this message.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {historyModalData.history.map((hist, idx) => (
                          <div
                            key={idx}
                            className="border border-border rounded-xl p-3 bg-card space-y-1.5 shadow-xs"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-slate-dark text-[11px] flex items-center gap-1">
                                <span className="font-semibold">Version {hist.version || idx + 1}</span>
                                {hist.editor_name && (
                                  <span className="text-slate-muted font-normal">• by {hist.editor_name}</span>
                                )}
                              </span>
                              <span className="text-[10px] text-slate-muted font-mono">
                                {formatDisplayDate(hist.edited_at)}
                              </span>
                            </div>
                            <p className="text-xs text-slate-dark whitespace-pre-wrap break-words leading-relaxed bg-muted/30 p-2.5 rounded-lg border border-border">
                              {hist.message}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-border bg-muted/30 flex justify-end">
              <button
                type="button"
                onClick={handleCloseHistory}
                className="px-4 py-1.5 rounded-lg bg-card text-foreground border border-border hover:bg-muted font-medium text-xs cursor-pointer transition-colors shadow-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
