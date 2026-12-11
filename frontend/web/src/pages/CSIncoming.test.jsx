import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as ticketService from '@/services/ticketService';
import CSIncoming from './CSIncoming';
import { chooseMoreAction } from '@/components/assignModalTestUtils';

/**
 * Spec 0037 (AC-14 to AC-16): the Incoming queue asks the server for one filtered page,
 * shows the server's rows as they are, and takes its card and tab counts from the server.
 */

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({ user: { id: 1, email: 'cs@example.com', role: 'cs' } })),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ search: '', state: {} }),
}));

vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));

const row = (id, title, sla) => ({
  id: `TCK-${id}`,
  ticket_ID: id,
  title,
  customer: 'Acme Clinic',
  category: 'Service',
  status: 'Open',
  priority: 'High',
  department: 'Service',
  sla_status: sla,
  assigned: [],
  accepted: false,
  created_at: '2026-11-01T08:00:00Z',
});

const breachedRows = [row(201, 'Ventilator alarm fault', 'Breached'), row(202, 'Infusion pump error', 'Breached')];
const allRows = [...breachedRows, row(203, 'Monitor screen flicker', 'On Track')];

vi.mock('@/services/ticketService', () => ({
  getCSQueuePage: vi.fn((query = {}) => {
    const rows = query.sla === 'Breached' ? breachedRows : allRows;
    return Promise.resolve({
      tickets: rows,
      // The server total covers every page, not only the rows on screen.
      total: query.sla === 'Breached' ? 42 : 130,
      page: query.page ?? 1,
      perPage: 10,
      lastPage: query.sla === 'Breached' ? 5 : 13,
      slaSummary: { breached: 42, at_risk: 3, on_track: 80, paused: 5, compliant: 0, no_sla: 0 },
      tabCounts: { open: 70, pending: 60, all: 130 },
    });
  }),
  getAssignableEmployees: vi.fn(() => Promise.resolve([])),
  getDepartments: vi.fn(() => Promise.resolve([])),
  acceptTicket: vi.fn(() => Promise.resolve({})),
  getTicketFormOptions: vi.fn(() => Promise.resolve({})),
  getCachedTicketFormOptions: vi.fn(() => null),
  prefetchTicketFormOptions: vi.fn(() => Promise.resolve({ ticket_priorities: [] })),
  respondReassignment: vi.fn(() => Promise.resolve({})),
  getTicketDetails: vi.fn(() => Promise.resolve({})),
  getTicketTimeline: vi.fn(() => Promise.resolve({ data: [], pagination: { current_page: 1, last_page: 1, total: 0 } })),
  updateTicket: vi.fn(() => Promise.resolve({})),
  addInternalNote: vi.fn(() => Promise.resolve({})),
  getEligibleEmployees: vi.fn(() => Promise.resolve({ eligible_employees: [], ineligible_employees: [], eligible_count: 0 })),
  getAssignableDepartments: vi.fn(() => Promise.resolve([])),
  getEscalationPreview: vi.fn(() => Promise.resolve({
    first_level: 'team_lead',
    departments: [{ department: 'Service', team_leads: [{ id: 70, name: 'Reymie Gonzaga', email: 'reymie@example.com', department: 'Service' }] }],
    branch_admins: [],
  })),
  getCSFilterOptions: vi.fn(() => Promise.resolve({ departments: [], statuses: [], machines: [], categories: ['Service'], customers: ['Acme Clinic'] })),
  closeTicket: vi.fn(() => Promise.resolve({})),
  acquireTriageLock: vi.fn(() => Promise.resolve({ triage_lock: { ticket_ID: 201, emp_id: 1, name: 'CS User' } })),
  releaseTriageLock: vi.fn(() => Promise.resolve({ released: true })),
  CS_TICKET_REFRESH_EVENT: 'cs:tickets:refresh',
}));

describe('CSIncoming server driven queue (spec 0037)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('asks for the incoming scope and the open tab, and shows server counts', async () => {
    render(<CSIncoming />);

    await waitFor(() => {
      expect(screen.getByText('Monitor screen flicker')).toBeInTheDocument();
    });

    expect(ticketService.getCSQueuePage).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'incoming', tab: 'open', page: 1, limit: 10 })
    );

    // Tab badge counts and list total come from the server, not from the 3 rows on screen.
    expect(screen.getByText('70')).toBeInTheDocument();
    expect(screen.getByText('60')).toBeInTheDocument();
    expect(screen.getByText(/of 130 tickets/)).toBeInTheDocument();
  });

  it('filtering by Breached asks the server and shows every page of breached tickets', async () => {
    render(<CSIncoming />);

    await waitFor(() => {
      expect(screen.getByText('Monitor screen flicker')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTitle('Filter by SLA status'), { target: { value: 'Breached' } });

    await waitFor(() => {
      expect(ticketService.getCSQueuePage).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: 'incoming', sla: 'Breached', page: 1 })
      );
      expect(screen.queryByText('Monitor screen flicker')).not.toBeInTheDocument();
    });

    expect(screen.getByText('Ventilator alarm fault')).toBeInTheDocument();
    expect(screen.getByText(/of 42 tickets/)).toBeInTheDocument();
  });

  it('switching tabs asks the server for that tab', async () => {
    render(<CSIncoming />);

    await waitFor(() => {
      expect(screen.getByText('Monitor screen flicker')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByText('Pending Assignment').find((el) => el.tagName === 'SPAN').closest('button'));

    await waitFor(() => {
      expect(ticketService.getCSQueuePage).toHaveBeenLastCalledWith(
        expect.objectContaining({ tab: 'pending_assignment', page: 1 })
      );
    });
  });

  it('never displays In Progress tickets in the incoming ticket queue', async () => {
    ticketService.getCSQueuePage.mockResolvedValueOnce({
      tickets: [
        row(301, 'Open triage issue', 'On Track'),
        { ...row(302, 'Already working issue', 'On Track'), status: 'In Progress' },
      ],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 1, pending: 0, all: 1 },
    });

    render(<CSIncoming />);

    await waitFor(() => {
      expect(screen.getByText('Open triage issue')).toBeInTheDocument();
    });
    expect(screen.queryByText('Already working issue')).not.toBeInTheDocument();
  });

  it('shows a reopened ticket waiting on CS with a Reopened badge, even though it is In Progress', async () => {
    ticketService.getCSQueuePage.mockResolvedValueOnce({
      tickets: [
        {
          ...row(302, 'Monitor fault came back', 'On Track'),
          status: 'In Progress',
          in_progress_owner: 'cs',
          is_reopened: true,
          reopen_count: 1,
          reopened_at: '2026-12-10T08:00:00Z',
          reopen_reason: 'Error code 44 is back after reboot.',
          reopened_awaiting_cs: true,
        },
      ],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 1, pending: 0, all: 1 },
    });

    render(<CSIncoming />);

    await waitFor(() => {
      expect(screen.getByText('Monitor fault came back')).toBeInTheDocument();
    });
    expect(screen.getByTestId('reopened-badge')).toHaveTextContent('Reopened');
  });

  it('expands the full activity timeline and reopen reason from the row chevron without opening the ticket', async () => {
    ticketService.getCSQueuePage.mockResolvedValueOnce({
      tickets: [
        {
          ...row(303, 'Pump alarm reopened', 'On Track'),
          status: 'In Progress',
          in_progress_owner: 'cs',
          is_reopened: true,
          reopen_count: 2,
          reopen_reason: 'Alarm still sounds at night.',
          reopened_awaiting_cs: true,
        },
      ],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 0, on_track: 1, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 1, pending: 0, all: 1 },
    });

    render(<CSIncoming />);

    const toggle = await screen.findByRole('button', { name: /Show timeline for TCK-303/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);

    expect(screen.getByRole('button', { name: /Hide timeline for TCK-303/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Reason: Alarm still sounds at night.')).toBeInTheDocument();
    await waitFor(() => {
      expect(ticketService.getTicketTimeline).toHaveBeenCalledWith(303, expect.any(Object));
    });
    // The chevron must not open the triage modal (which loads full ticket details).
    expect(ticketService.getTicketDetails).not.toHaveBeenCalled();
  });

  it('allows escalating a Pending Assignment ticket directly from the incoming queue', async () => {
    const pendingRow = {
      ...row(401, 'Stalled MRI repair', 'At Risk'),
      status: 'Pending Assignment',
      assigned: [10],
    };
    ticketService.getCSQueuePage.mockResolvedValue({
      tickets: [pendingRow],
      total: 1,
      page: 1,
      perPage: 10,
      lastPage: 1,
      slaSummary: { breached: 0, at_risk: 1, on_track: 0, paused: 0, compliant: 0, no_sla: 0 },
      tabCounts: { open: 0, pending: 1, all: 1 },
    });
    ticketService.getTicketDetails.mockResolvedValueOnce(pendingRow);

    render(<CSIncoming />);

    fireEvent.click(await screen.findByText('Stalled MRI repair'));

    await screen.findByTestId('assign-more-actions');
    await chooseMoreAction('assign-escalate');

    expect(await screen.findByText('Reymie Gonzaga')).toBeInTheDocument();
    // Nobody is picked yet, so the escalation cannot be confirmed.
    expect(screen.getByRole('button', { name: 'Confirm Escalation' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Escalate to Reymie Gonzaga'));
    fireEvent.change(screen.getByLabelText(/Reason for Escalation/i), {
      target: { value: 'Technician has not accepted assignment.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Escalation' }));

    await waitFor(() => {
      expect(ticketService.updateTicket).toHaveBeenCalledWith(expect.objectContaining({
        ticketId: 401,
        statusId: 5,
        escalation_reason: 'Technician has not accepted assignment.',
        escalation_recipient_ids: [expect.any(Number)],
        assignedByEmail: 'cs@example.com',
      }));
    });

    expect(await screen.findByRole('status')).toHaveTextContent(/escalated to Reymie Gonzaga/i);
  });
});
