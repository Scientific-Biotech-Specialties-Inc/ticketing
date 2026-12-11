import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CustomerTicketDetailModal from './CustomerTicketDetailModal';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 12, name: 'Client User', role: 'customer' },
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

const reopenedTicket = {
  ticket_ID: 902,
  id: 'TKT-0902',
  title: 'Centrifuge still vibrating',
  status: 'In Progress',
  in_progress_owner: 'cs',
  priority: 'Medium',
  is_internal: false,
  created_by: 12,
  assigned: [],
  assigned_employees: [],
};

const renderModal = (ticket, onDiscard = vi.fn()) => {
  render(
    <MemoryRouter initialEntries={['/my-tickets']}>
      <CustomerTicketDetailModal ticket={ticket} onDiscard={onDiscard} onClose={vi.fn()} />
    </MemoryRouter>
  );
  return onDiscard;
};

describe('CustomerTicketDetailModal cancel button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lets the customer cancel a reopened ticket that is back with Customer Service and unassigned', () => {
    const onDiscard = renderModal({ ...reopenedTicket, can_cancel: true });

    fireEvent.click(screen.getByTestId('ticket-modal-cancel'));

    expect(onDiscard).toHaveBeenCalledWith(expect.objectContaining({ ticket_ID: 902 }));
  });

  it('hides the cancel button once someone is assigned again', () => {
    renderModal({
      ...reopenedTicket,
      can_cancel: false,
      assigned: [5],
      assigned_employees: [{ id: 5, name: 'Tech One' }],
      assigned_employee: 'Tech One',
    });

    expect(screen.queryByTestId('ticket-modal-cancel')).not.toBeInTheDocument();
  });

  it('hides the cancel button when the server says the ticket cannot be cancelled', () => {
    renderModal({ ...reopenedTicket, can_cancel: false });

    expect(screen.queryByTestId('ticket-modal-cancel')).not.toBeInTheDocument();
  });
});

describe('CustomerTicketDetailModal reopened label', () => {
  it('shows the Reopened badge and waiting banner while the reopened ticket is unassigned', () => {
    renderModal({ ...reopenedTicket, reopened_awaiting_cs: true, can_cancel: true });

    expect(screen.getByTestId('ticket-modal-reopened-badge')).toHaveTextContent('Reopened');
    expect(screen.getByText('Your ticket was reopened and is waiting for Customer Service to assign it.')).toBeInTheDocument();
  });

  it('drops the Reopened label once someone is assigned', () => {
    renderModal({
      ...reopenedTicket,
      reopened_awaiting_cs: true,
      assigned: [5],
      assigned_employees: [{ id: 5, name: 'Tech One' }],
      assigned_employee: 'Tech One',
    });

    expect(screen.queryByTestId('ticket-modal-reopened-badge')).not.toBeInTheDocument();
  });
});
