import React from 'react';
import { LayoutDashboard, BarChart3, Settings, History, ClipboardList, Book, FileCheck, CalendarOff } from 'lucide-react';
import SidebarBase from './SidebarBase';
import usePendingLeaveCount from '@/hooks/usePendingLeaveCount';

export default function SidebarSuperAdmin({ collapsed, onHoverChange }) {
  const pendingLeaves = usePendingLeaveCount();

  const navItems = [
    { name: 'Dashboard', path: '/superadmin/dashboard', icon: <LayoutDashboard size={20} /> },
    { name: 'Customer Contracts', path: '/superadmin/customers', icon: <FileCheck size={20} /> },
    { name: 'Reports', path: '/superadmin/reports', icon: <BarChart3 size={20} /> },
    { name: 'Ticket Configuration', path: '/superadmin/config', icon: <Settings size={20} /> },
    { name: 'Leave Approvals', path: '/superadmin/leave-requests', icon: <CalendarOff size={20} />, badge: pendingLeaves },
    { name: 'AI Knowledge Base', path: '/superadmin/knowledge-base', icon: <Book size={20} /> },
    { name: 'Audit Logs', path: '/superadmin/audit-logs', icon: <ClipboardList size={20} /> },
    { name: 'History', path: '/superadmin/history', icon: <History size={20} /> },
  ];

  const bottomItems = [
    { name: 'System Settings', path: '/superadmin/settings', icon: <Settings size={20} /> },
  ];

  return <SidebarBase navItems={navItems} bottomItems={bottomItems} collapsed={collapsed} onHoverChange={onHoverChange} />;
}
