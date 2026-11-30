import React, { useEffect, useState } from 'react';
import { LayoutDashboard, BarChart3, UserCheck, ArrowUpCircle, CalendarOff } from 'lucide-react';
import SidebarBase from './SidebarBase';
import { getAdminEscalations, ADMIN_ESCALATIONS_CHANGED } from '@/services/ticketService';
import usePendingLeaveCount from '@/hooks/usePendingLeaveCount';

const REFRESH_MS = 60000;

/** Escalations the branch admin holds now, refreshed every minute and after the admin acts on one. */
function useOpenEscalationCount() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      getAdminEscalations('open')
        .then((data) => { if (!cancelled) setCount(Number(data?.open_count) || 0); })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener(ADMIN_ESCALATIONS_CHANGED, load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(ADMIN_ESCALATIONS_CHANGED, load);
    };
  }, []);

  return count;
}

export default function SidebarAdmin({ collapsed, onHoverChange }) {
  const openEscalations = useOpenEscalationCount();
  const pendingLeaves = usePendingLeaveCount();

  const navItems = [
    { name: 'Dashboard', path: '/admin/dashboard', icon: <LayoutDashboard size={20} /> },
    // The branch admin is the last escalation level.
    { name: 'Escalations', path: '/admin/escalations', icon: <ArrowUpCircle size={20} />, badge: openEscalations },
    // Spec 0045 (AC-10): designate ticketing employees in the admin's own branch.
    { name: 'Ticketing Employees', path: '/admin/ticketing-employees', icon: <UserCheck size={20} /> },
    { name: 'Leave Approvals', path: '/admin/leave-requests', icon: <CalendarOff size={20} />, badge: pendingLeaves },
    { name: 'Reports', path: '/admin/reports', icon: <BarChart3 size={20} /> },
  ];

  return <SidebarBase navItems={navItems} collapsed={collapsed} onHoverChange={onHoverChange} />;
}
