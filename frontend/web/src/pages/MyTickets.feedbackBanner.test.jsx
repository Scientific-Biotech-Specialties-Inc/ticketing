import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import * as ticketService from '@/services/ticketService';
import MyTickets from './MyTickets';

vi.mock('@/services/ticketService', () => ({
  createTicket: vi.fn(),
  discardCustomerTicket: vi.fn(),
  getCachedTicketFormOptions: vi.fn(() => null),
  getCustomerTickets: vi.fn(),
  getTicketFormOptions: vi.fn(async () => ({})),
  saveCustomerTicketDetail: vi.fn(),
  getTicketDetails: vi.fn(),
  updateTicket: vi.fn(),
  reopenTicket: vi.fn(),
  getTicketDrafts: vi.fn(async () => []),
  deleteTicketDraft: vi.fn(),
  getCustomerFilterOptions: vi.fn(async () => ({})),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'Customer One', role: 'customer' }, isAuthenticated: true }),
}));
vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: () => {} }));

// Ticket 9 already has feedback; ticket 8 does not.
const rated = new Set([9, 'TKT-0009']);
vi.mock('@/data/mockFeedbackData', () => ({
  feedbackTicketId: (t) => t?.ticket_ID ?? t?.ticket_id ?? t?.id,
  hasFeedbackBeenSubmitted: (id) => rated.has(id),
  fetchFeedbackForTicket: vi.fn(async () => null),
}));
vi.mock('@/components/CustomerTicketDetailModal', () => ({ default: () => null }));
vi.mock('@/components/TicketModal', () => ({ default: () => null }));

const base = { description: 'x', category: 'Software', assigned_to: null, date_created: '2026-11-30T10:00:00Z' };
const openTicket = { ...base, id: 'TKT-0007', ticket_ID: 7, title: 'Still open', status: 'Open' };
const closedPending = { ...base, id: 'TKT-0008', ticket_ID: 8, title: 'Closed waiting', status: 'Closed' };
const closedRated = { ...base, id: 'TKT-0009', ticket_ID: 9, title: 'Closed rated', status: 'Closed' };

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname + location.search}</div>;
}

function renderPage() {
  render(
    <MemoryRouter initialEntries={['/my-tickets']}>
      <Routes>
        <Route path="/my-tickets" element={<MyTickets />} />
        <Route path="/history/:ticketId" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('My Tickets feedback banner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('asks for feedback on a closed ticket and opens its feedback section', async () => {
    ticketService.getCustomerTickets.mockResolvedValue([openTicket, closedPending, closedRated]);
    renderPage();

    const banner = await screen.findByTestId('feedback-pending-banner');
    expect(banner.textContent).toContain('TKT-0008 is closed');
    expect(banner.textContent).not.toContain('TKT-0009');

    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/history/8?feedback=1');
  });

  it('shows no banner when every closed ticket has feedback', async () => {
    ticketService.getCustomerTickets.mockResolvedValue([openTicket, closedRated]);
    renderPage();

    await screen.findAllByText('Still open');
    expect(screen.queryByTestId('feedback-pending-banner')).toBeNull();
  });
  it('hides the Rated badge once a rated ticket is reopened', async () => {
    // Ticket 9 was rated, then the customer reopened it: it is In Progress again.
    const reopenedRated = { ...closedRated, title: 'Reopened after rating', status: 'In Progress' };
    ticketService.getCustomerTickets.mockResolvedValue([openTicket, reopenedRated]);
    renderPage();

    await screen.findAllByText('Reopened after rating');
    expect(screen.queryByText(/Rated/)).toBeNull();
  });
});
