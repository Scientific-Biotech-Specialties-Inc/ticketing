import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CSManagerTickets from './CSManagerTickets';
import * as ticketService from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { emp_id: 5, email: 'csmanager@example.com', role: 'cs_manager', department: 'Customer Service' } }),
}));

vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));
vi.mock('@/components/manager/EscalationRowActions', () => ({ default: () => null }));

vi.mock('@/components/CSModals', () => ({
  TicketSummary: ({ ticket, onCloseTicket, onCancelTicket }) => (
    <div data-testid="cs-summary-modal">
      <span>Summary: {ticket.id}</span>
      <span>CloseEnabled: {String(typeof onCloseTicket === 'function')}</span>
      <span>CancelEnabled: {String(typeof onCancelTicket === 'function')}</span>
    </div>
  ),
  AssignModal: ({ ticket, lockedDepartment }) => (
    <div data-testid="cs-assign-modal">
      <span>Assign: {ticket.id}</span>
      <span>Locked: {String(lockedDepartment || '')}</span>
    </div>
  ),
}));

vi.mock('@/services/ticketService', () => ({
  getManagerTickets: vi.fn(),
  getTicketDetails: vi.fn((id) => Promise.resolve({ ticket_ID: id, id: `TKT-00${id}`, status: 'Open', allowed_transitions: ['Closed', 'Cancelled'] })),
  getAssignableEmployees: vi.fn(() => Promise.resolve([])),
  getDepartments: vi.fn(() => Promise.resolve(['IT', 'Service', 'Customer Service'])),
  assignTicketToEmployees: vi.fn(() => Promise.resolve({})),
  updateTicket: vi.fn(() => Promise.resolve({})),
  closeTicket: vi.fn(() => Promise.resolve({})),
  cancelTicket: vi.fn(() => Promise.resolve({})),
  respondReassignment: vi.fn(() => Promise.resolve({})),
}));

describe('CSManagerTickets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ticketService.getManagerTickets.mockResolvedValue({
      tickets: [
        {
          ticket_ID: 77,
          id: 'TKT-0077',
          title: 'Customer portal access issue',
          description: 'Cannot log in',
          status: 'Open',
          priority: 'High',
          assignees: [],
          customer: 'St. Jude Hospital',
        },
      ],
    });
  });

  it('allows CS Manager to accept as CS-owned, open CS TicketSummary, and open unlocked AssignModal', async () => {
    render(
      <MemoryRouter>
        <CSManagerTickets />
      </MemoryRouter>
    );

    expect(await screen.findByText('TKT-0077')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Accept$/i }));
    await waitFor(() => {
      expect(ticketService.updateTicket).toHaveBeenCalledWith({
        ticketId: 77,
        statusId: 2,
        assignedByEmail: 'csmanager@example.com',
      });
    });

    fireEvent.click(screen.getByText('Customer portal access issue'));
    const summary = await screen.findByTestId('cs-summary-modal');
    expect(summary).toHaveTextContent('Summary: TKT-0077');
    expect(summary).toHaveTextContent('CloseEnabled: true');
    expect(summary).toHaveTextContent('CancelEnabled: true');

    fireEvent.click(screen.getByRole('button', { name: /^Assign$/i }));
    const assign = await screen.findByTestId('cs-assign-modal');
    expect(assign).toHaveTextContent('Assign: TKT-0077');
    expect(assign).toHaveTextContent('Locked:');
  });
});
