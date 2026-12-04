import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeMyTickets from './EmployeeMyTickets';
import * as ticketService from '@/services/ticketService';
import { useAuth } from '@/context/AuthContext';

vi.mock('@/context/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));
vi.mock('@/services/messagingService', () => ({
  getTicketMessages: vi.fn(() => Promise.resolve([])),
  sendTicketMessage: vi.fn(() => Promise.resolve({})),
}));
vi.mock('@/components/DepartmentQueueTab', () => ({
  DepartmentQueuePanel: () => null,
  useDepartmentQueue: () => ({ available: false, tickets: [] }),
}));
vi.mock('@/components/CSModals', () => ({
  AssignModal: ({ ticket }) => (
    <div data-testid="assign-modal">{`${ticket.ticket_ID}:${ticket.assigned.join(',')}:${ticket.priority}`}</div>
  ),
}));

const ticket = {
  id: 'TKT-0050',
  ticket_ID: 50,
  title: 'Office printer offline',
  status: 'Resolved',
  priority: 'High',
  is_internal: true,
  ticket_type: 'Internal',
  requested_by: 3,
  assigned: [7, 9],
  assigned_employees: [{ id: 7, name: 'Tech One' }, { id: 9, name: 'Tech Two' }],
  date: '2026-12-01T01:00:00Z',
};

async function openReopenDialog() {
  render(<MemoryRouter><EmployeeMyTickets roleContext="cs" /></MemoryRouter>);
  fireEvent.click(await screen.findByText('Office printer offline'));
  fireEvent.click(await screen.findByRole('button', { name: 'Reopen ticket' }));
  return screen.findByLabelText(/Reason for Reopening/);
}

describe('Reopening a ticket from My Tickets', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    useAuth.mockReturnValue({ user: { id: 3, emp_id: 3, email: 'cs@example.com', name: 'Carla Santos', role: 'cs' } });
    vi.spyOn(ticketService, 'getInternalTickets').mockResolvedValue([ticket]);
    vi.spyOn(ticketService, 'getTicketDetails').mockResolvedValue(ticket);
    vi.spyOn(ticketService, 'getTicketDrafts').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({});
    vi.spyOn(ticketService, 'getAssignableEmployees').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getDepartments').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketTimeline').mockResolvedValue({ data: [] });
  });

  it('marks an empty reason red and does not submit', async () => {
    const reopen = vi.spyOn(ticketService, 'reopenTicket').mockResolvedValue({});
    const field = await openReopenDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Reopen' }));

    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field.className).toContain('border-rose-500');
    expect(reopen).not.toHaveBeenCalled();
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('shows a server refusal on the field instead of a browser popup', async () => {
    vi.spyOn(ticketService, 'reopenTicket').mockRejectedValue({ response: { data: { message: 'Cannot reopen ticket.' } } });
    const field = await openReopenDialog();
    fireEvent.change(field, { target: { value: 'Still offline' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Reopen' }));

    expect(await screen.findByText('Cannot reopen ticket.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('opens reassignment for CS with the previous assignees and priority', async () => {
    const reopen = vi.spyOn(ticketService, 'reopenTicket').mockResolvedValue({ previous_assigned_to: 7 });
    const field = await openReopenDialog();
    // The viewer raised this ticket, but technicians are on it, so there is someone to message.
    expect(screen.getByText('Message assignee')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'Still offline' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Reopen' }));

    await waitFor(() => expect(screen.getByTestId('assign-modal')).toHaveTextContent('50:7,9:High'));
    expect(reopen).toHaveBeenCalledWith(50, 'Still offline');
    expect(window.alert).not.toHaveBeenCalled();
  });
});
