import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CustomerTicketDetailModal from './CustomerTicketDetailModal';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { emp_id: 77, name: 'Branch Admin', role: 'Branch Admin', branch: 'Main Branch' },
  }),
}));

vi.mock('@/services/messagingService', () => ({
  getTicketMessages: vi.fn(() =>
    Promise.resolve([
      {
        _id: 'msg-1',
        ticket_id: 901,
        sender_id: 12,
        sender_type: 'customer',
        sender_name: 'Client User',
        sender_role: 'Customer',
        message: 'Our MRI scanner still shows error E402.',
        created_at: '2026-11-30T10:00:00Z',
      },
    ])
  ),
  sendTicketMessage: vi.fn(),
}));

vi.mock('@/services/configurationService', () => ({
  getWindowConfiguration: vi.fn(() => Promise.resolve({ reopenEnabled: true, reopenWindowDays: 2 })),
  getCachedWindowConfiguration: vi.fn(() => ({ reopenEnabled: true, reopenWindowDays: 2 })),
  getMessagingConfiguration: vi.fn(() => Promise.resolve({})),
  getFileLimitsConfig: vi.fn(() => Promise.resolve({})),
}));

vi.mock('@/services/ticketService', () => ({
  getTicketTimeline: vi.fn(() => Promise.resolve({ data: [], pagination: { total: 0 } })),
  getNotifications: vi.fn(() => Promise.resolve({ notifications: [] })),
}));

vi.mock('@/services/messagingEcho', () => ({
  getMessagingEcho: vi.fn(() => null),
}));

vi.mock('@/hooks/useLiveTicket', () => ({
  default: (ticket) => ({ ticket, refresh: vi.fn() }),
  toNumericTicketId: (t) => Number(t?.ticket_ID || t?.id || 0),
}));

vi.mock('@/hooks/useLockBodyScroll', () => ({
  default: vi.fn(),
}));

describe('CustomerTicketDetailModal inline Messages tab for Branch Admin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows Messages tab inside the escalation detail modal and opens the thread inline without navigating away', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/escalations']}>
        <CustomerTicketDetailModal
          ticket={{
            ticket_ID: 901,
            id: 'TKT-0901',
            title: 'MRI Scanner Error E402',
            status: 'Escalated',
            priority: 'High',
            is_internal: false,
          }}
          showMessagesTab={true}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );

    const messagesTab = await screen.findByRole('tab', { name: /Messages/i });
    expect(messagesTab).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /View messages/i }));

    await waitFor(() => {
      expect(screen.getByText('Our MRI scanner still shows error E402.')).toBeInTheDocument();
    });
  });
});
