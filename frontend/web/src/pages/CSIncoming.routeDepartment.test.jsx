import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as ticketService from '@/services/ticketService';
import CSIncoming from './CSIncoming';

/**
 * Routing a ticket to a department's team lead must move it to Pending Assignment on
 * screen right away and refetch the tab counts, exactly like assigning an employee.
 */

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({ user: { id: 1, email: 'cs@example.com', role: 'cs' } })),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ search: '', state: {} }),
}));

vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));

// The real modal's department mode needs eligibility and department data; a stub that
// reports a finished route is enough to exercise the page's onRouted handling.
vi.mock('@/components/CSModals', () => ({
  TicketSummary: () => null,
  AssignModal: ({ onRouted, onClose }) => (
    <button
      type="button"
      onClick={async () => {
        await onRouted?.({ ticket_ID: 501 });
        onClose?.();
      }}
    >
      Stub route to department
    </button>
  ),
}));

const openRow = {
  id: 'TCK-501',
  ticket_ID: 501,
  title: 'Centrifuge will not spin',
  customer: 'Acme Clinic',
  category: 'Service',
  status: 'Open',
  priority: 'High',
  department: 'Service',
  sla_status: 'On Track',
  assigned: [],
  accepted: false,
  created_at: '2026-12-11T08:00:00Z',
};

vi.mock('@/services/ticketService', () => ({
  getCSQueuePage: vi.fn(() => Promise.resolve({
    tickets: [openRow],
    total: 1,
    page: 1,
    perPage: 10,
    lastPage: 1,
    slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
    tabCounts: { open: 1, pending: 0, all: 1 },
  })),
  getAssignableEmployees: vi.fn(() => Promise.resolve([])),
  getDepartments: vi.fn(() => Promise.resolve([])),
  getTicketDetails: vi.fn(() => Promise.resolve({})),
  getTicketFormOptions: vi.fn(() => Promise.resolve({})),
  getCachedTicketFormOptions: vi.fn(() => null),
  prefetchTicketFormOptions: vi.fn(() => Promise.resolve({ ticket_priorities: [] })),
  getCSFilterOptions: vi.fn(() => Promise.resolve({ departments: [], statuses: [], machines: [], categories: [], customers: [] })),
  acquireTriageLock: vi.fn(() => Promise.resolve({ triage_lock: { ticket_ID: 501, emp_id: 1, name: 'CS User' } })),
  releaseTriageLock: vi.fn(() => Promise.resolve({ released: true })),
  CS_TICKET_REFRESH_EVENT: 'cs:tickets:refresh',
}));

describe('CSIncoming routing to a team lead', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('switches to Pending Assignment and refetches the counts as soon as the route succeeds', async () => {
    render(<CSIncoming />);

    fireEvent.click(await screen.findByText('Centrifuge will not spin'));
    const routeButton = await screen.findByRole('button', { name: 'Stub route to department' });

    ticketService.getCSQueuePage.mockResolvedValue({
      tickets: [{ ...openRow, status: 'Pending Assignment' }],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 0, pending: 1, all: 1 },
    });
    const callsBefore = ticketService.getCSQueuePage.mock.calls.length;
    fireEvent.click(routeButton);

    await waitFor(() => {
      expect(ticketService.getCSQueuePage.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    await waitFor(() => {
      expect(ticketService.getCSQueuePage).toHaveBeenLastCalledWith(
        expect.objectContaining({ tab: 'pending_assignment', page: 1 })
      );
    });
    const pendingTab = screen.getByRole('button', { name: /Pending Assignment/ });
    await waitFor(() => expect(pendingTab).toHaveTextContent('1'));
  });
});
