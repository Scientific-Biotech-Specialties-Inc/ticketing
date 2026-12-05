import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  AssignModal: ({ ticket, onClose, onSave }) => (
    <div data-testid="assign-modal">
      <span>{`assign:${ticket.ticket_ID}`}</span>
      <button type="button" onClick={onClose}>close-assign</button>
      <button
        type="button"
        onClick={async () => {
          // Like the real window: save the ticket with the picked employee, then close.
          const ok = await onSave({ ...ticket, assigned: [7], priority: 'High' });
          if (ok) onClose();
        }}
      >
        save-assign
      </button>
    </div>
  ),
}));

// A ticket the CS lead raised and never assigned (the assign window was closed by mistake).
const ownUnassigned = {
  id: 'TKT-0060',
  ticket_ID: 60,
  title: 'Branch router keeps rebooting',
  status: 'Open',
  priority: 'High',
  is_internal: true,
  ticket_type: 'Internal',
  requested_by: 3,
  assigned: [],
  assigned_to: null,
  date: '2026-12-01T01:00:00Z',
};

function renderAs(role, ticket = ownUnassigned) {
  useAuth.mockReturnValue({ user: { id: 3, emp_id: 3, email: 'lead@example.com', name: 'Lia Lead', role } });
  vi.spyOn(ticketService, 'getInternalTickets').mockResolvedValue([ticket]);
  vi.spyOn(ticketService, 'getTicketDetails').mockResolvedValue(ticket);
  render(<MemoryRouter><EmployeeMyTickets roleContext={role} /></MemoryRouter>);
}

describe('CS lead assigning their own ticket from My Tickets', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(ticketService, 'getTicketDrafts').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({});
    vi.spyOn(ticketService, 'getAssignableEmployees').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getDepartments').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketTimeline').mockResolvedValue({ data: [] });
  });

  it('offers Assign Employee on an unassigned own ticket and reopens the assign window', async () => {
    renderAs('cs_manager');
    fireEvent.click(await screen.findByText('Branch router keeps rebooting'));

    fireEvent.click(await screen.findByTestId('my-ticket-assign'));
    expect(await screen.findByTestId('assign-modal')).toHaveTextContent('assign:60');

    // Closing it again just closes it: no "Ticket Submitted" confirmation pops up.
    fireEvent.click(screen.getByText('close-assign'));
    expect(screen.queryByTestId('assign-modal')).not.toBeInTheDocument();
    expect(screen.queryByText('Ticket Submitted')).not.toBeInTheDocument();
  });

  it('confirms with "Ticket Assigned", not "Ticket Created & Assigned", after assigning from My Tickets', async () => {
    const assign = vi.spyOn(ticketService, 'assignTicketToEmployees').mockResolvedValue({});
    renderAs('cs_manager');
    fireEvent.click(await screen.findByText('Branch router keeps rebooting'));
    fireEvent.click(await screen.findByTestId('my-ticket-assign'));

    fireEvent.click(await screen.findByText('save-assign'));

    expect(await screen.findByText('Ticket Assigned')).toBeInTheDocument();
    expect(screen.getByText(/TKT-0060 has been assigned to the technician\./)).toBeInTheDocument();
    expect(screen.queryByText('Ticket Created & Assigned')).not.toBeInTheDocument();
    expect(assign).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 60, employeeIds: [7] }));
  });

  it('does not offer it once someone is assigned', async () => {
    renderAs('cs_manager', { ...ownUnassigned, status: 'In Progress', assigned: [7], assigned_to: 7 });
    fireEvent.click(await screen.findByText('Branch router keeps rebooting'));

    await waitFor(() => expect(ticketService.getTicketDetails).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText('Branch router keeps rebooting').length).toBeGreaterThan(1));
    expect(screen.queryByTestId('my-ticket-assign')).not.toBeInTheDocument();
  });

  it('does not offer it on a closed ticket', async () => {
    renderAs('cs_manager', { ...ownUnassigned, status: 'Closed' });
    fireEvent.click(await screen.findByText('Branch router keeps rebooting'));

    await waitFor(() => expect(ticketService.getTicketDetails).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText('Branch router keeps rebooting').length).toBeGreaterThan(1));
    expect(screen.queryByTestId('my-ticket-assign')).not.toBeInTheDocument();
  });

  it('does not offer it to employees outside CS', async () => {
    renderAs('technician');
    fireEvent.click(await screen.findByText('Branch router keeps rebooting'));

    await waitFor(() => expect(ticketService.getTicketDetails).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText('Branch router keeps rebooting').length).toBeGreaterThan(1));
    expect(screen.queryByTestId('my-ticket-assign')).not.toBeInTheDocument();
  });
});
