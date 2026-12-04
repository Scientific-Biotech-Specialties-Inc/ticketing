import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CSDashboard from './CSDashboard';
import * as ticketService from '@/services/ticketService';
import { useAuth } from '@/context/AuthContext';

vi.mock('@/services/ticketService', () => ({
  getCSDashboardSummary: vi.fn(),
  getTicketDetails: vi.fn(),
  getAssignableEmployees: vi.fn(),
  getDepartments: vi.fn(),
  acceptTicket: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));
vi.mock('@/components/CustomerTicketDetailModal', () => ({ default: () => null }));
vi.mock('@/components/CSModals', () => ({ AssignModal: () => null }));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useOutletContext: () => ({ refreshKey: 0 }),
  };
});

const queuedItem = (overrides = {}) => ({
  ref: 'TKT-301',
  ticket_ID: 301,
  title: 'Printer Offline',
  customer: 'St Jude Hospital',
  status: 'Open',
  priority: 'High',
  created_at: '2026-11-03T09:00:00Z',
  ...overrides,
});

function summaryWith({ queued = [], attention = [] }) {
  return {
    queued_tickets: { count: queued.length, items: queued },
    assigned_monitored: { count: 0, by_status: {} },
    workload_metrics: { active_tickets: 0, at_risk: 0, breached: 0, pending_reassignments: 0 },
    needs_attention: { count: attention.length, items: attention },
    partial_errors: [],
  };
}

function renderDashboard() {
  return render(
    <MemoryRouter>
      <CSDashboard />
    </MemoryRouter>
  );
}

describe('CSDashboard first-response SLA', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuth.mockReturnValue({ user: { id: 3, email: 'cs@example.com', first_name: 'Carla', last_name: 'Santos' } });
    ticketService.getAssignableEmployees.mockResolvedValue([]);
    ticketService.getDepartments.mockResolvedValue([]);
  });

  it('shows the response due time under Received for a queued ticket', async () => {
    ticketService.getCSDashboardSummary.mockResolvedValue(summaryWith({
      queued: [queuedItem({ response_due_at: '2026-11-03T10:00:00Z', response_sla_status: 'PENDING' })],
    }));

    renderDashboard();

    const line = await screen.findByTestId('dashboard-response-sla');
    expect(line).toHaveTextContent(/^Response: Due .+\(Pending\)$/);
  });

  it('shows the recorded response once CS has responded', async () => {
    ticketService.getCSDashboardSummary.mockResolvedValue(summaryWith({
      queued: [queuedItem({
        response_due_at: '2026-11-03T10:00:00Z',
        first_response_at: '2026-11-03T09:20:00Z',
        response_sla_status: 'MET',
      })],
    }));

    renderDashboard();

    expect(await screen.findByTestId('dashboard-response-sla')).toHaveTextContent(/^Response: Responded .+\(Met\)$/);
  });

  it('shows the response SLA under Current SLA for tickets needing attention', async () => {
    ticketService.getCSDashboardSummary.mockResolvedValue(summaryWith({
      attention: [queuedItem({
        reason: 'Breached',
        sla_status: 'Breached',
        response_due_at: '2026-11-03T10:00:00Z',
        response_sla_status: 'BREACHED',
      })],
    }));

    renderDashboard();

    expect(await screen.findByTestId('dashboard-response-sla')).toHaveTextContent(/\(Breached\)$/);
  });

  it('shows no response line for a ticket without an SLA', async () => {
    ticketService.getCSDashboardSummary.mockResolvedValue(summaryWith({ queued: [queuedItem()] }));

    renderDashboard();

    await waitFor(() => expect(screen.getByText('Printer Offline')).toBeInTheDocument());
    expect(screen.queryByTestId('dashboard-response-sla')).not.toBeInTheDocument();
  });
});
