import React from 'react';
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeMyTickets from './EmployeeMyTickets';
import * as ticketService from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 3, emp_id: 3, email: 'cs@example.com', name: 'Carla Santos', role: 'cs', branch: 'SBSI Makati Branch' } }),
}));
vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));
vi.mock('@/components/DepartmentQueueTab', () => ({
  DepartmentQueuePanel: () => null,
  useDepartmentQueue: () => ({ available: false, tickets: [] }),
}));
vi.mock('@/components/TicketModal', () => ({
  default: ({ onSubmit }) => (
    <button type="button" onClick={() => onSubmit({ title: 'Printer offline', description: 'Paper jam', equipment_name: 'Printer' })}>
      Submit test ticket
    </button>
  ),
}));
vi.mock('@/components/CSModals', () => ({
  AssignModal: ({ ticket }) => <div data-testid="assign-modal">{`${ticket.customer}|${ticket.customer_email}|${ticket.branch}`}</div>,
}));

it('shows CS as the requester when the assign window opens after submitting a ticket', async () => {
  vi.spyOn(ticketService, 'getInternalTickets').mockResolvedValue([]);
  vi.spyOn(ticketService, 'getTicketDrafts').mockResolvedValue([]);
  vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({});
  vi.spyOn(ticketService, 'getAssignableEmployees').mockResolvedValue([]);
  vi.spyOn(ticketService, 'getDepartments').mockResolvedValue([]);
  vi.spyOn(ticketService, 'createInternalTicket').mockResolvedValue({ ticket: { ticket_ID: 60, title: 'Printer offline' } });

  render(<MemoryRouter><EmployeeMyTickets roleContext="cs" /></MemoryRouter>);
  fireEvent.click(await screen.findByText('Submit test ticket'));

  expect(await screen.findByTestId('assign-modal')).toHaveTextContent('Carla Santos|cs@example.com|SBSI Makati Branch');
});
