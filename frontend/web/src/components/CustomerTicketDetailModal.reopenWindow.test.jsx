import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CustomerTicketDetailModal from './CustomerTicketDetailModal';

const windowConfig = { reopenEnabled: true, reopenWindowDays: 2 };

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 9001, client_ID: 9001, name: 'Client User', role: 'customer' },
  }),
}));

vi.mock('@/services/messagingService', () => ({
  getTicketMessages: vi.fn(() => Promise.resolve([])),
  sendTicketMessage: vi.fn(),
}));

vi.mock('@/services/configurationService', () => ({
  getWindowConfiguration: vi.fn(() => Promise.resolve({ ...windowConfig })),
  getCachedWindowConfiguration: vi.fn(() => ({ ...windowConfig })),
  getMessagingConfiguration: vi.fn(() => Promise.resolve({})),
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

const hoursAgo = (h) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

function renderModal(ticketOverrides) {
  return render(
    <MemoryRouter initialEntries={['/my-tickets']}>
      <CustomerTicketDetailModal
        ticket={{
          ticket_ID: 950,
          id: 'TKT-0950',
          title: 'Infusion pump alarm',
          status: 'Closed',
          priority: 'Medium',
          is_internal: false,
          ...ticketOverrides,
        }}
        allowReopen={true}
        onClose={vi.fn()}
      />
    </MemoryRouter>
  );
}

describe('CustomerTicketDetailModal reopen window', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    windowConfig.reopenEnabled = true;
    windowConfig.reopenWindowDays = 2;
  });

  it('shows Reopen ticket while the ticket is inside the reopen window', async () => {
    renderModal({ closed_at: hoursAgo(10) });

    expect(await screen.findByRole('button', { name: /Reopen ticket/i })).toBeInTheDocument();
  });

  it('hides Reopen ticket once the reopen window has passed', async () => {
    renderModal({ closed_at: hoursAgo(72) });

    await waitFor(() => expect(screen.getByText('Infusion pump alarm')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Reopen ticket/i })).not.toBeInTheDocument();
  });

  it('measures from resolution when a resolved ticket was never closed', async () => {
    renderModal({ status: 'Resolved', resolved_at: hoursAgo(72) });

    await waitFor(() => expect(screen.getByText('Infusion pump alarm')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Reopen ticket/i })).not.toBeInTheDocument();
  });

  it('hides Reopen ticket when reopening is disabled', async () => {
    windowConfig.reopenEnabled = false;
    renderModal({ closed_at: hoursAgo(1) });

    await waitFor(() => expect(screen.getByText('Infusion pump alarm')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Reopen ticket/i })).not.toBeInTheDocument();
  });
});
