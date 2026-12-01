import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as ticketService from '@/services/ticketService';
import CSIncoming from './CSIncoming';

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({ user: { id: 68, emp_id: 68, email: 'slosizante@gmail.com', role: 'cs' } })),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ search: '', state: {} }),
}));

vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));

const sampleRow = (extra = {}) => ({
  id: 'TCK-301',
  ticket_ID: 301,
  title: 'CT Scanner Calibration Error',
  customer: 'Makati Med',
  category: 'Service',
  status: 'Open',
  priority: 'High',
  department: 'Service',
  sla_status: 'On Track',
  assigned: [],
  accepted: false,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...extra,
});

vi.mock('@/services/ticketService', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getCSQueuePage: vi.fn(),
    getAssignableEmployees: vi.fn(() => Promise.resolve([])),
    getDepartments: vi.fn(() => Promise.resolve([])),
    acceptTicket: vi.fn(() => Promise.resolve({})),
    getTicketFormOptions: vi.fn(() => Promise.resolve({})),
    getCachedTicketFormOptions: vi.fn(() => null),
    prefetchTicketFormOptions: vi.fn(() => Promise.resolve({ ticket_priorities: [] })),
    respondReassignment: vi.fn(() => Promise.resolve({})),
    getTicketDetails: vi.fn(() => Promise.resolve(sampleRow())),
    updateTicket: vi.fn(() => Promise.resolve({})),
    addInternalNote: vi.fn(() => Promise.resolve({})),
    getInternalNotes: vi.fn(() => Promise.resolve([])),
    getEligibleEmployees: vi.fn(() => Promise.resolve({ eligible_employees: [], ineligible_employees: [], eligible_count: 0 })),
    getAssignableDepartments: vi.fn(() => Promise.resolve([])),
    getEscalationPreview: vi.fn(() => Promise.resolve({ first_level: 'team_lead', departments: [], branch_admins: [] })),
    getCSFilterOptions: vi.fn(() => Promise.resolve({ departments: [], statuses: [], machines: [], categories: ['Service'], customers: ['Makati Med'] })),
    closeTicket: vi.fn(() => Promise.resolve({})),
    cancelTicket: vi.fn(() => Promise.resolve({})),
    acquireTriageLock: vi.fn(() => Promise.resolve({ triage_lock: { ticket_ID: 301, emp_id: 68, name: 'Shelley Sesante' } })),
    releaseTriageLock: vi.fn(() => Promise.resolve({ released: true })),
    CS_TICKET_REFRESH_EVENT: 'cs:tickets:refresh',
  };
});

describe('CSIncoming triage lock collision guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ticketService.getTicketDetails.mockResolvedValue(sampleRow());
  });

  it('shows In review badge on rows locked by another CS agent', async () => {
    ticketService.getCSQueuePage.mockResolvedValue({
      tickets: [sampleRow({ triage_lock: { ticket_ID: 301, emp_id: 1, name: 'Ava Santos' } })],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 1, pending: 0, all: 1 },
    });

    render(<CSIncoming />);

    await waitFor(() => {
      expect(screen.getByTestId('triage-lock-badge')).toHaveTextContent('In review by Ava Santos');
    });
  });

  it('opens read-only summary with lock banner when acquireTriageLock returns 409', async () => {
    ticketService.getCSQueuePage.mockResolvedValue({
      tickets: [sampleRow()],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 1, pending: 0, all: 1 },
    });

    ticketService.acquireTriageLock.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          code: 'TICKET_TRIAGE_LOCKED',
          triage_lock: { ticket_ID: 301, emp_id: 1, name: 'Ava Santos' },
        },
      },
    });

    render(<CSIncoming />);

    const titleCell = await screen.findByText('CT Scanner Calibration Error');
    fireEvent.click(titleCell);

    await waitFor(() => {
      expect(ticketService.acquireTriageLock).toHaveBeenCalledWith(301);
      expect(screen.getByTestId('triage-lock-banner')).toHaveTextContent(
        'Ava Santos is currently reviewing this ticket. Opened in read-only mode to prevent conflicts.'
      );
    });
  });

  it('acquires triage lock when opening an open ticket and releases on close', async () => {
    ticketService.getCSQueuePage.mockResolvedValue({
      tickets: [sampleRow()],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 1, pending: 0, all: 1 },
    });

    render(<CSIncoming />);

    const titleCell = await screen.findByText('CT Scanner Calibration Error');
    fireEvent.click(titleCell);

    await waitFor(() => {
      expect(ticketService.acquireTriageLock).toHaveBeenCalledWith(301);
      expect(screen.getByRole('heading', { name: /Assign Ticket/i })).toBeInTheDocument();
    });

    const closeBtn = screen.getByRole('button', { name: /^Close$/i });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(ticketService.releaseTriageLock).toHaveBeenCalledWith(301);
    });
  });
});
