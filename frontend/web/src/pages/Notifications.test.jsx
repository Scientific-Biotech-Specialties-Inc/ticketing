import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Notifications from './Notifications';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/notifications', search: '', state: null }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 1, role: 'customer' },
  })),
}));

vi.mock('@/hooks/useRealtimeRefresh', () => ({
  default: vi.fn(),
}));

vi.mock('@/services/ticketService', () => ({
  getNotifications: vi.fn(),
  markNotificationsRead: vi.fn(() => Promise.resolve()),
  markNotificationRead: vi.fn(() => Promise.resolve()),
  getTicketDetails: vi.fn(() => Promise.resolve({})),
  getAssignableEmployees: vi.fn(() => Promise.resolve([])),
  respondReassignment: vi.fn(() => Promise.resolve()),
}));

import * as ticketService from '@/services/ticketService';

describe('Notifications Page Component Tests (Message Notifications)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('covers AC-5 & AC-7: renders list of notifications including new message notifications', async () => {
    ticketService.getNotifications.mockResolvedValue({
      notifications: [
        {
          id: 601,
          ticket_id: 101,
          title: 'New message on Ticket #101: Network issue',
          message: 'Maria Santos: We are reviewing the logs.',
          is_read: false,
          created_at: '2026-10-22T08:00:00Z',
          data: JSON.stringify({
            type: 'new_message',
            ticket_id: 101,
            sender_name: 'Maria Santos',
            link: '/messages?selectedTicketId=101',
          }),
        },
      ],
    });

    render(<Notifications />);

    await waitFor(() => {
      expect(screen.getByText(/New message on Ticket #101/i)).toBeInTheDocument();
      expect(screen.getByText(/Maria Santos: We are reviewing the logs/i)).toBeInTheDocument();
      expect(screen.getByText('New Message')).toBeInTheDocument();
    });
  });

  it('covers AC-7: clicking new message notification navigates to ticket conversation with state', async () => {
    ticketService.getNotifications.mockResolvedValue({
      notifications: [
        {
          id: 602,
          ticket_id: 102,
          title: 'New message on Ticket #102: VPN Access',
          message: 'Tech support replied to your request',
          is_read: false,
          created_at: '2026-10-22T08:15:00Z',
          data: JSON.stringify({
            type: 'new_message',
            ticket_id: 102,
            link: '/messages?selectedTicketId=102',
          }),
        },
      ],
    });

    render(<Notifications />);

    await waitFor(() => {
      expect(screen.getByText(/New message on Ticket #102/i)).toBeInTheDocument();
    });

    const card = screen.getByText(/New message on Ticket #102/i).closest('.cursor-pointer');
    expect(card).toBeInTheDocument();
    fireEvent.click(card);

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/messages', {
        state: { selectedTicketId: 102 },
      });
    });
  });

  it('covers SLA Breach: renders SLA Breach notification with Breached badge and link to ticket', async () => {
    ticketService.getNotifications.mockResolvedValue({
      notifications: [
        {
          id: 603,
          ticket_id: 103,
          title: 'SLA Breached: Ticket #103 Overdue',
          message: 'Ticket #103 has breached resolution target by 2 hours.',
          is_read: false,
          created_at: '2026-10-22T09:30:00Z',
          data: JSON.stringify({
            type: 'sla_breach',
            ticket_id: 103,
            sla_status: 'Breached',
          }),
        },
      ],
    });

    render(<Notifications />);

    await waitFor(() => {
      expect(screen.getByText(/SLA Breached: Ticket #103 Overdue/i)).toBeInTheDocument();
      expect(screen.getByText('SLA Breached')).toBeInTheDocument();
      expect(screen.getByText(/View Breached Ticket/i)).toBeInTheDocument();
    });
  });

  it('groups and filters notifications by Today, Yesterday, Last 7 Days, and Older', async () => {
    const now = new Date();
    const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0).toISOString();
    const yesterdayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9, 0, 0).toISOString();
    const last7Iso = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 4, 9, 0, 0).toISOString();
    const olderIso = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 15, 9, 0, 0).toISOString();

    ticketService.getNotifications.mockResolvedValue({
      notifications: [
        { id: 701, ticket_id: 201, title: 'Today Update', message: 'Today msg', is_read: false, created_at: todayIso, data: '{}' },
        { id: 702, ticket_id: 202, title: 'Yesterday Update', message: 'Yesterday msg', is_read: false, created_at: yesterdayIso, data: '{}' },
        { id: 703, ticket_id: 203, title: 'Last Week Update', message: 'Last 7 msg', is_read: false, created_at: last7Iso, data: '{}' },
        { id: 704, ticket_id: 204, title: 'Older Update', message: 'Older msg', is_read: true, created_at: olderIso, data: '{}' },
      ],
    });

    render(<Notifications />);

    expect(await screen.findByText('Today Update')).toBeInTheDocument();
    expect(screen.getByText('Yesterday Update')).toBeInTheDocument();
    expect(screen.getByText('Last Week Update')).toBeInTheDocument();
    expect(screen.getByText('Older Update')).toBeInTheDocument();

    // Filter to Yesterday
    fireEvent.change(screen.getByLabelText('Filter by timeframe'), { target: { value: 'yesterday' } });
    expect(screen.queryByText('Today Update')).toBeNull();
    expect(screen.getByText('Yesterday Update')).toBeInTheDocument();
    expect(screen.queryByText('Last Week Update')).toBeNull();
    expect(screen.queryByText('Older Update')).toBeNull();

    // Filter to Last 7 Days (includes Today, Yesterday, and Last 7 Days; excludes Older)
    fireEvent.change(screen.getByLabelText('Filter by timeframe'), { target: { value: 'last7' } });
    expect(screen.getByText('Today Update')).toBeInTheDocument();
    expect(screen.getByText('Yesterday Update')).toBeInTheDocument();
    expect(screen.getByText('Last Week Update')).toBeInTheDocument();
    expect(screen.queryByText('Older Update')).toBeNull();

    // Filter to Older
    fireEvent.change(screen.getByLabelText('Filter by timeframe'), { target: { value: 'older' } });
    expect(screen.queryByText('Today Update')).toBeNull();
    expect(screen.getByText('Older Update')).toBeInTheDocument();
  });
});
