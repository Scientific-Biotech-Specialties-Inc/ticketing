import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Home, User, Bell, PanelLeft, ChevronDown } from 'lucide-react';
import { useAuth, checkIsServiceManager, checkIsItManager, checkIsCSManager, checkIsTeamLead } from '@/context/AuthContext';
import { getNotifications, markNotificationRead, markNotificationsRead, getTicketDetails, getAssignableEmployees, getDepartments, respondReassignment, acceptTicket } from '@/services/ticketService';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import NotificationDropdown from '@/components/notifications/NotificationDropdown';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import TicketDetailModal from '@/components/employee/TicketDetailModal';
import { isUserAssignedToTicket } from '@/components/ticket-modal/ticketModalUtils';
import { TicketSummary, AssignModal } from '@/components/CSModals';
import { getSystemStatus } from '@/services/configurationService';
import tokenStore from '@/auth/tokenStore';
import { isReassignmentDenied } from '@/utils/reassignmentUtils';
import { checkIsRequestor } from '@/utils/ticketingAccess';
import { setDocumentTitleBadge } from '@/components/PageTitleUpdater';

/**
 * Profile card role line. Department managers read as their manager title rather than
 * the raw account role ("employee"). Order matters: CS before Service (the Service check
 * matches "Customer Service"), and Service before IT (the IT check matches any department
 * name containing "it", e.g. Facilities).
 */
export const profileRoleLabel = (u) => {
  if (!u) return '';
  // CS first: the Service check also matches "Customer Service" departments.
  if (checkIsCSManager(u)) return 'CS Manager';
  if (checkIsServiceManager(u)) return 'Service Manager';
  if (checkIsItManager(u)) return 'IT Manager';
  return String(u.role || '');
};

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

/**
 * Display name in the top-right profile card. Customer /me and /login payloads carry `client_name`
 * without `name`, while staff payloads carry `name` or `first_name` / `last_name`.
 */
export const headerDisplayName = (u) => {
  if (!u) return 'User';
  const full =
    u.client_name ||
    u.name ||
    [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  return String(full || '').trim() || 'User';
};

/**
 * Label under the name in the top right. A team lead reads as their department's lead
 * ("Service Lead"). Requestors and staff with the generic auth role "service" see their
 * department (Finance, IT, Service...). Other roles keep their role.
 */
export const headerRoleLabel = (u) => {
  if (!u) return '';
  const role = String(u.role || '').trim();
  const department = String(u.department || '').trim();
  if (department && checkIsTeamLead(u)) return `${department} Lead`;
  const generic = role.toLowerCase() === 'service' || checkIsRequestor(u);
  return (generic && department) ? department : role;
};

const checkUserIsEmployee = (u) => {
  if (!u) return false;
  const role = String(u.role || u.position || '').toLowerCase();
  const dept = String(u.department || '').toLowerCase();
  const employeeRoles = ['employee', 'technician', 'engineer', 'specialist', 'service', 'lead specialist', 'staff'];
  return (
    employeeRoles.some((r) => role.includes(r)) ||
    dept.includes('service') ||
    dept.includes('engineering')
  );
};

/** A CS reminder sent to an employee about one of their assigned tickets. */
const isEmployeeReminder = (n, parsed) => {
  let role = '';
  try { role = String(JSON.parse(localStorage.getItem('user') || 'null')?.role || '').toLowerCase(); } catch { role = ''; }
  if (role !== 'employee') return false;
  return parsed?.type === 'ticket_reminder' || /reminder/i.test(n?.title || '');
};

export default function Header({ sidebarHovered }) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [notificationDropdownOpen, setNotificationDropdownOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const isCS = checkUserIsCS(user);
  const [notificationCount, setNotificationCount] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [activeTicket, setActiveTicket] = useState(null);
  const [assignModalTicket, setAssignModalTicket] = useState(null);
  const [activeNotificationId, setActiveNotificationId] = useState(null);
  const [activeEmployees, setActiveEmployees] = useState([]);
  const [activeDepartments, setActiveDepartments] = useState([]);
  const [activeTicketLoading, setActiveTicketLoading] = useState(false);
  useLockBodyScroll(activeTicketLoading);
  const [systemStatus, setSystemStatus] = useState('Operational');

  useEffect(() => {
    let isMounted = true;
    getSystemStatus().then((st) => {
      if (isMounted && st) setSystemStatus(st);
    }).catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  const basePath = location.pathname.startsWith('/cs-manager')
    ? '/cs-manager'
    : location.pathname.startsWith('/service-manager')
      ? '/service-manager'
      : location.pathname.startsWith('/it-manager')
        ? '/it-manager'
        : location.pathname.startsWith('/cs')
          ? '/cs'
          : location.pathname.startsWith('/employee')
            ? '/employee'
            : location.pathname.startsWith('/superadmin')
              ? '/superadmin'
              : location.pathname.startsWith('/admin')
                ? '/admin'
                : '';

  const fetchNotifications = useCallback(async () => {
    if (!user || !tokenStore.getToken()) return;
    setNotificationLoading(true);
    try {
      const data = await getNotifications();
      const list = data.notifications || [];
      setNotifications(list);
      setNotificationCount(data.unread_count || 0);
      const unreadMsgCount = list.filter((n) => {
        if (n.is_read || n.unread === false) return false;
        let parsed = {};
        try {
          parsed = typeof n.data === 'string' ? JSON.parse(n.data) : (n.data || {});
        } catch {
          parsed = {};
        }
        return (
          parsed.type === 'new_message' ||
          /new\s+message/i.test(n.title || '') ||
          /sent\s+a\s+(new\s+)?message/i.test(n.message || '')
        );
      }).length;
      window.dispatchEvent(new CustomEvent('messages:unread', { detail: { count: unreadMsgCount } }));
    } catch (err) {
      if (err?.response?.status !== 401) {
        console.warn('Failed to fetch notifications:', err);
      }
    } finally {
      setNotificationLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  // Mirror the bell's unread count in the browser tab; clear it when the header unmounts (logout).
  useEffect(() => {
    setDocumentTitleBadge(notificationCount);
  }, [notificationCount]);

  useEffect(() => () => setDocumentTitleBadge(0), []);

  useEffect(() => {
    const handleNotificationsUpdated = () => {
      fetchNotifications();
    };
    window.addEventListener('notifications:updated', handleNotificationsUpdated);
    return () => {
      window.removeEventListener('notifications:updated', handleNotificationsUpdated);
    };
  }, [fetchNotifications]);

  useRealtimeRefresh({
    refresh: fetchNotifications,
    channels: [{ name: 'ticket-updates', event: 'ticket.changed' }],
    intervalMs: 30000,
    deferRefresh: false,
  });

  const handleBellClick = () => {
    setNotificationDropdownOpen((prev) => {
      if (!prev) {
        fetchNotifications();
      }
      return !prev;
    });
  };

  const getNotificationPath = (n) => {
    if (n.data) {
      try {
        const parsed = typeof n.data === 'string' ? JSON.parse(n.data) : n.data;
        if (parsed.link) {
          return parsed.link.startsWith('http') ? new URL(parsed.link).pathname : parsed.link;
        }
        const userStr = localStorage.getItem('user');
        let role = '';
        try { role = JSON.parse(userStr)?.role || ''; } catch {}
        if (role === 'employee' && parsed.type) {
          if (parsed.type === 'proof_uploaded' || parsed.type === 'proof_rejected') {
            return '/employee/machine';
          }
          if (parsed.type === 'ticket_assigned' || parsed.type === 'ticket_reassigned') {
            return '/employee/assigned';
          }
          if (parsed.type === 'reassignment_approved') {
            return '/employee/assigned?tab=incoming';
          }
          if (parsed.type === 'reassignment_denied' || parsed.type === 'reassignment_rejected') {
            return '/employee/machine';
          }
          if (parsed.type === 'reassignment_request') {
            return '/cs/incoming';
          }
        }
      } catch {}
    }
    if (n.ticket_id) {
      const userStr = localStorage.getItem('user');
      let role = '';
      try { role = JSON.parse(userStr)?.role || ''; } catch {}
      if (role === 'customer') return '/my-tickets';
      if (role === 'employee') return '/employee/machine';
      if (role === 'cs') return '/cs/incoming';
      return `${basePath}/notifications`;
    }
    return `${basePath}/notifications`;
  };

  const handleCloseActiveTicket = useCallback(async () => {
    const closedTicket = activeTicket;
    if (activeNotificationId) {
      const nid = activeNotificationId;
      setActiveNotificationId(null);
      setActiveTicket(null);
      try {
        await markNotificationRead(nid);
        setNotificationCount((prev) => Math.max(0, prev - 1));
        setNotifications((prev) => prev.map((item) => (item.id === nid ? { ...item, is_read: true, unread: false } : item)));
        window.dispatchEvent(new Event('notifications:updated'));
      } catch (err) {
        console.warn('Failed to mark notification as read on close:', err);
      }
    } else {
      setActiveTicket(null);
    }

    if (checkUserIsEmployee(user) && closedTicket && isUserAssignedToTicket(closedTicket, user)) {
      const isApproved = closedTicket.reassignmentStatus === 'Approved' ||
        closedTicket.notificationData?.type === 'reassignment_approved';
      const isRejected = isReassignmentDenied(closedTicket) ||
        closedTicket.notificationData?.type === 'reassignment_denied' ||
        closedTicket.notificationData?.type === 'reassignment_rejected';
      if (isApproved) {
        navigate('/employee/assigned?tab=incoming', { state: { tab: 'incoming' } });
      } else if (isRejected) {
        navigate('/employee/machine');
      }
    }
  }, [activeNotificationId, activeTicket, user, navigate]);

  const handleNotificationClick = async (n) => {
    setNotificationDropdownOpen(false);
    const parsed = (() => { try { return typeof n.data === 'string' ? JSON.parse(n.data) : n.data || {}; } catch { return {}; } })();
    const ticketId = n.ticket_id || parsed?.ticket_id || parsed?.ticketId;

    // CS reminders take the employee straight to the ticket update page for that ticket.
    if (ticketId && isEmployeeReminder(n, parsed)) {
      try {
        if (!n.is_read) {
          await markNotificationRead(n.id);
          setNotificationCount((prev) => Math.max(0, prev - 1));
          setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, is_read: true, unread: false } : item)));
          window.dispatchEvent(new Event('notifications:updated'));
        }
      } catch (err) {
        console.warn('Failed to mark reminder notification as read:', err);
      }
      const numericId = Number(String(ticketId).replace(/\D/g, ''));
      navigate(`/employee/ticket-update?ticketId=${numericId}`, { state: { ticketId: numericId } });
      return;
    }

    // A closed ticket asks the customer for feedback: open its page with the feedback section.
    if (parsed.type === 'feedback_request' && ticketId) {
      try {
        if (!n.is_read) {
          await markNotificationRead(n.id);
          setNotificationCount((prev) => Math.max(0, prev - 1));
          setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, is_read: true, unread: false } : item)));
          window.dispatchEvent(new Event('notifications:updated'));
        }
      } catch (err) {
        console.warn('Failed to mark feedback notification as read:', err);
      }
      const numericId = Number(String(ticketId).replace(/\D/g, ''));
      const link = typeof parsed.link === 'string' && parsed.link.startsWith('/history/')
        ? parsed.link
        : `/history/${numericId}?feedback=1`;
      navigate(link, { state: { backPath: '/my-tickets' } });
      return;
    }

    // Staff told about a customer's feedback open the ticket's history page, which shows it read only.
    if (parsed.type === 'feedback_received' && ticketId && basePath) {
      try {
        if (!n.is_read) {
          await markNotificationRead(n.id);
          setNotificationCount((prev) => Math.max(0, prev - 1));
          setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, is_read: true, unread: false } : item)));
          window.dispatchEvent(new Event('notifications:updated'));
        }
      } catch (err) {
        console.warn('Failed to mark feedback notification as read:', err);
      }
      const numericId = Number(String(ticketId).replace(/\D/g, ''));
      navigate(`${basePath}/history/${numericId}`, { state: { backPath: location.pathname } });
      return;
    }

    // Branch admin escalations open on the admin's Escalations page.
    if (typeof parsed.link === 'string' && parsed.link.startsWith('/admin/escalations')) {
      try {
        await markNotificationRead(n.id);
        setNotificationCount((prev) => Math.max(0, prev - 1));
        setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, is_read: true, unread: false } : item)));
        window.dispatchEvent(new Event('notifications:updated'));
      } catch (err) {
        console.warn('Failed to mark escalation notification as read:', err);
      }
      navigate(parsed.link);
      return;
    }

    // Handle new message notification: navigate directly to messaging thread
    const isNewMessage = parsed.type === 'new_message' ||
      /new\s+message/i.test(n.title || '') ||
      (parsed.link && parsed.link.includes('messages'));

    if (isNewMessage) {
      try {
        await markNotificationRead(n.id);
        setNotificationCount((prev) => Math.max(0, prev - 1));
        setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, is_read: true, unread: false } : item)));
        window.dispatchEvent(new Event('notifications:updated'));
      } catch (err) {
        console.warn('Failed to mark message notification as read:', err);
      }

      const userStr = localStorage.getItem('user');
      let role = '';
      try { role = JSON.parse(userStr)?.role || ''; } catch {}
      let targetPath = parsed.link;
      if (!targetPath) {
        if (role === 'employee') targetPath = '/employee/messages';
        else if (role === 'cs') targetPath = '/cs/messages';
        else targetPath = '/messages';
      }
      const cleanPath = targetPath.startsWith('http') ? new URL(targetPath).pathname : targetPath;
      navigate(cleanPath, { state: { selectedTicketId: ticketId } });
      return;
    }

    if (!ticketId) {
      const path = getNotificationPath(n);
      if (path) navigate(path);
      return;
    }
    setActiveTicketLoading(true);
    setActiveNotificationId(n.id);
    try {
      const ticketNum = Number(String(ticketId).replace(/\D/g, ''));
      const full = await getTicketDetails(ticketNum).catch(() => null);
      // Fall back to the notification itself when the ticket can't be fetched, so the modal still opens.
      const base = full || { id: `TKT-${String(ticketId).padStart(4, '0')}`, ticket_ID: ticketId, title: n.title, description: n.message, status: 'Open', priority: 'Medium', customer: '—', timeline: [{ id: 'creation', type: 'system', text: n.message, timestamp: n.created_at }] };
      const isReassignDenied = parsed.type === 'reassignment_denied' ||
        parsed.type === 'reassignment_rejected' ||
        /reassign.*(reject|deni|disapprov)/i.test(n.title || '') ||
        /reassign.*(reject|deni|disapprov)/i.test(n.message || '');

      const csrDenyReason = (isReassignDenied ? (parsed.reason || parsed.reassignmentDenyReason || parsed.denialReason) : '') ||
        (() => {
          if (!isReassignDenied) return '';
          const match = (n.message || '').match(/Reason:\s*"([^"]+)"/i) || (n.message || '').match(/Reason:\s*([^.]+)/i);
          return match && match[1] ? match[1].trim() : '';
        })();

      const merged = {
        ...base,
        id: base.id || `TKT-${String(ticketId).padStart(4, '0')}`,
        ticket_ID: base.ticket_ID || ticketId,
        reassignmentReason: isReassignDenied
          ? (base.reassignmentReason || '')
          : (base.reassignmentReason || parsed.reason || parsed.reassignmentReason || ''),
        reassignmentRequested: isReassignDenied
          ? false
          : (base.reassignmentRequested ?? (parsed.type === 'reassignment_request')),
        reassignmentRequestedBy: base.reassignmentRequestedBy ?? parsed.requested_by,
        reassignmentStatus: isReassignDenied ? 'Denied' : base.reassignmentStatus,
        reassignmentDenied: isReassignDenied || base.reassignmentDenied,
        reassignmentDisapproved: isReassignDenied || base.reassignmentDisapproved,
        deniedReassignment: isReassignDenied || base.deniedReassignment,
        reassignmentDenyReason: csrDenyReason || base.reassignmentDenyReason || base.disapprovalReason || '',
        disapprovalReason: csrDenyReason || base.disapprovalReason || base.reassignmentDenyReason || '',
        notificationMessage: n.message,
        notificationTitle: n.title,
        notificationData: parsed,
      };
      if (merged.reassignmentRequested || isCS) {
        try {
          const [emps, depts] = await Promise.all([
            getAssignableEmployees({ forceRefresh: false }).catch(() => []),
            getDepartments().catch(() => []),
          ]);
          if (emps?.length) {
            setActiveEmployees(
              emps.map((row) => ({
                id: Number(row.id ?? row.emp_id),
                name: row.name || `${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email,
                status: row.is_active ? 'active' : 'inactive',
                department: row.department?.trim() || 'Unassigned',
                role: row.role || row.position || 'Technician',
              }))
            );
          }
          if (depts?.length) {
            setActiveDepartments(depts);
          }
        } catch {}
      }
      setActiveTicket(merged);
    } catch (err) {
      console.warn('Failed to load ticket for notification:', err);
      const path = getNotificationPath(n);
      if (path) navigate(path, { state: { focusTicketId: ticketId } });
      setActiveNotificationId(null);
    } finally {
      setActiveTicketLoading(false);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await markNotificationsRead();
      setNotificationCount(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true, unread: false })));
      window.dispatchEvent(new Event('notifications:updated'));
    } catch (err) {
      console.warn('Failed to mark all as read:', err);
    }
  };

  const getHeaderBreadcrumbs = () => {
    const p = location.pathname.toLowerCase();
    const rules = [
      ['/create-ticket', 'Tickets', 'Create Ticket'],
      ['/my-tickets', 'Tickets', 'My Tickets'],
      ['/incoming', 'Tickets', 'Incoming Queue'],
      ['/assigned', 'Tickets', 'Assigned Tickets'],
      ['/ticket-update', 'Tickets', 'Ticket Update'],
      ['/ticket-config', 'Configuration', 'Ticket Configuration'],
      ['/tickets', 'Tickets', 'Ticket Queue'],
      ['/history', 'Tickets', 'History'],
      ['dashboard', null, 'Dashboard'],
      ['/messages', 'General', 'Messages'],
      ['/notifications', 'General', 'Notifications'],
      ['/profile', 'Account', 'My Profile'],
      ['/machine', 'Operations', 'Equipment & Machines'],
      ['/progress', 'Operations', 'Progress Tracking'],
      ['/ai-support', 'Support', 'AI Support Assistant'],
      ['/cms-integration', 'Integrations', 'CMS Integration'],
      ['/audit-logs', 'System', 'Audit Logs'],
      ['/knowledge-base', 'AI & Automation', 'AI Knowledge Base'],
      ['/settings', 'System', 'Settings'],
      ['/ticketing-employees', 'Directory', 'Employee Directory'],
      ['/employees', 'Directory', 'Employee Directory'],
      ['/reports', 'Analytics', 'Reports & Analytics'],
      ['/escalations', 'Management', 'Escalations'],
      ['/leave-approvals', 'Management', 'Leave Approvals'],
    ];
    for (const [pattern, section, title] of rules) {
      if (p.includes(pattern)) return { section, title };
    }
    return { section: null, title: 'Ticketing System' };
  };

  const { section: headerSection, title: headerTitle } = getHeaderBreadcrumbs();

  const displayName = headerDisplayName(user);
  const userInitial = displayName.charAt(0).toUpperCase() || 'U';

  return (
    <>
      {systemStatus === 'Under Maintenance' && (
        <div className="fixed top-0 left-0 right-0 z-[60] bg-amber-500 text-white text-[11px] font-semibold px-4 py-1 flex items-center justify-center gap-2 shadow-sm text-center">
          <span>⚠ System Notice: Platform is currently in Maintenance Mode. Non-admin operations may be restricted.</span>
        </div>
      )}
      <header className={`fixed ${systemStatus === 'Under Maintenance' ? 'top-6' : 'top-0'} left-0 w-full bg-white/90 backdrop-blur-md border-b border-slate-200 z-30 px-6 py-3.5 flex items-center justify-between shadow-sm transition-all font-sans`}>
        {/* Left Section */}
        <div className={`flex items-center gap-3 min-w-0 transition-all duration-200 ${sidebarHovered ? 'sm:ml-64 ml-12' : 'sm:ml-20 ml-12'}`}>
          <button
            type="button"
            className="p-1.5 rounded-lg text-dark-slate hover:bg-slate-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent shrink-0"
            aria-label="Toggle navigation"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('toggle-sidebar'));
            }}
          >
            <PanelLeft size={20} className="text-dark-slate" />
          </button>
          <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-2 text-sm min-w-0 truncate">
            {headerSection && (
              <>
                <span className="text-muted-slate font-medium truncate">{headerSection}</span>
                <span className="text-slate-300 select-none" aria-hidden="true">/</span>
              </>
            )}
            <span className="text-dark-slate font-semibold truncate">{headerTitle}</span>
          </nav>
        </div>

        {/* Right Section (DESIGN.md Section VI.2) */}
        <div className="flex items-center gap-4">
          <div className="relative flex items-center gap-3">
            <button
              data-notification-trigger="true"
              onClick={handleBellClick}
              className="relative p-2 text-dark-slate hover:bg-slate-100 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={`Notifications${notificationCount > 0 ? ` (${notificationCount} unread)` : ''}`}
              aria-expanded={notificationDropdownOpen}
            >
              <Bell size={20} />
              {notificationCount > 0 && (
                <span className="absolute top-0 right-0 min-w-[1.25rem] h-5 px-1 bg-accent text-white rounded-full border-2 border-white flex items-center justify-center text-[10px] font-bold shadow-sm">
                  {notificationCount}
                </span>
              )}
            </button>

            {notificationDropdownOpen && (
              <NotificationDropdown
                notifications={notifications}
                loading={notificationLoading}
                unreadCount={notificationCount}
                basePath={basePath}
                onNotificationClick={handleNotificationClick}
                onMarkAllRead={notificationCount > 0 ? handleMarkAllRead : null}
                onClose={() => setNotificationDropdownOpen(false)}
              />
            )}

            <div className="h-6 w-px bg-slate-200" aria-hidden="true" />

            {/* User Profile Card (Dropdown Trigger) */}
            <button
              onClick={() => setDropdownOpen(!dropdownOpen)}
              className="flex items-center gap-3 p-1.5 rounded-xl hover:bg-slate-100/80 transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <div className="w-8 h-8 rounded-full bg-[#A7A7C8] text-white flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-sm">
                {userInitial}
              </div>
              <div className="hidden sm:flex flex-col items-start leading-tight text-left">
                <span className="text-sm font-semibold text-dark-slate">{displayName}</span>
                {/* Spec 0045: the auth module gives most staff the generic role "service", so show their real department instead. */}
                <span className="text-xs text-muted-slate capitalize">{headerRoleLabel(user)}</span>
              </div>
              <ChevronDown className="w-4 h-4 text-muted-slate ml-1" />
            </button>

            {dropdownOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setDropdownOpen(false)} />
                <div className="absolute right-0 top-full mt-2 w-48 max-w-[calc(100vw-2rem)] bg-surface border border-slate-100 rounded-xl shadow-md py-1.5 z-50 animate-fade-slide-in">
                  <button
                    onClick={() => { setDropdownOpen(false); navigate(`${basePath}/profile`); }}
                    className="flex items-center w-full px-4 py-2.5 hover:bg-slate-50 text-dark-slate text-sm font-medium transition-colors cursor-pointer"
                  >
                    <User size={16} className="mr-2.5 text-muted-slate" /> My Profile
                  </button>
                  {import.meta.env.VITE_APP_MODE !== 'customer' && (
                    <button
                      onClick={() => window.location.href = '/'}
                      className="flex items-center w-full px-4 py-2.5 hover:bg-slate-50 text-dark-slate text-sm font-medium transition-colors cursor-pointer"
                    >
                      <Home size={16} className="mr-2.5 text-muted-slate" /> Back to Home
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {activeTicket && isCS ? (
        <TicketSummary
          ticket={activeTicket}
          employees={activeEmployees}
          onClose={handleCloseActiveTicket}
          onEdit={(t) => {
            setAssignModalTicket(t || activeTicket);
          }}
          onStatusUpdate={async (updatedFields) => {
            try {
              if (updatedFields.reassignmentStatus) {
                const numericId = Number(String(activeTicket.ticket_ID || activeTicket.id).replace(/\D/g, ''));
                const action = updatedFields.reassignmentStatus === 'Approved' ? 'approve' : 'deny';
                await respondReassignment({
                  ticketId: numericId,
                  action,
                  reason: updatedFields.reassignmentDenyReason || updatedFields.disapprovalReason || '',
                });
              }
            } catch (e) { console.warn(e); }
          }}
        />
      ) : activeTicket && checkUserIsEmployee(user) && isUserAssignedToTicket(activeTicket, user) ? (
        <TicketDetailModal
          ticket={activeTicket}
          onClose={handleCloseActiveTicket}
          onStatusChange={(newStatus) => {
            setActiveTicket((prev) => (prev ? { ...prev, status: newStatus } : null));
          }}
          onAccept={async (id) => {
            const numericId = activeTicket.ticket_ID || Number(String(id).replace(/\D/g, ''));
            await acceptTicket({ ticketId: numericId });
            setActiveTicket((prev) => (prev ? { ...prev, accepted: true, status: 'In Progress' } : null));
            window.dispatchEvent(new Event('notifications:updated'));
          }}
          onRequestReassign={(t, reason) => {
            setActiveTicket((prev) =>
              prev
                ? {
                    ...prev,
                    reassignmentRequested: true,
                    reassignmentStatus: 'Pending',
                    reassignmentReason: reason,
                    status: 'Pending Reassignment',
                  }
                : null
            );
            window.dispatchEvent(new Event('notifications:updated'));
          }}
        />
      ) : activeTicket ? (
        <CustomerTicketDetailModal
          ticket={activeTicket}
          onClose={handleCloseActiveTicket}
          onDiscard={null}
          onReopen={null}
          onResolve={null}
          allowReopen={false}
          customerName={activeTicket.customer}
          onAssign={isCS ? (t) => setAssignModalTicket(t || activeTicket) : undefined}
        />
      ) : null}

      {assignModalTicket && (
        <AssignModal
          ticket={assignModalTicket}
          employees={activeEmployees}
          departments={activeDepartments}
          priorityOptions={['Low', 'Medium', 'High', 'Critical']}
          onClose={() => setAssignModalTicket(null)}
          onSave={async (updated) => {
            const priorityMap = { Low: 1, Medium: 2, High: 3, Critical: 4 };
            try {
              const targetTicketId = updated.ticket_ID || Number(String(updated.id || '').replace(/\D/g, ''));
              await acceptTicket({
                ticketId: targetTicketId,
                employeeIds: updated.assigned,
                assignedByEmail: user?.email,
                priorityId: priorityMap[updated.priority] ?? 1,
              });
              setAssignModalTicket(null);
              handleCloseActiveTicket();
            } catch (err) {
              console.error('Failed to assign ticket from header notification:', err);
              window.alert(err?.response?.data?.message || 'Failed to assign ticket.');
            }
          }}
        />
      )}

      {activeTicketLoading && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-[1.5px]">
          <div className="bg-white rounded-xl p-6 shadow-2xl flex flex-col items-center gap-4 max-w-xs w-full mx-4 border border-gray-100">
            <div className="w-10 h-10 border-4 border-[#252578]/10 border-t-[#252578] rounded-full animate-spin" />
            <p className="text-sm font-semibold text-[#252578]">Loading ticket...</p>
          </div>
        </div>
      )}
    </>
  );
}

