import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ManagerMyTicketsPanel, { ManagerMyTicketWorkActions } from './ManagerMyTicketsPanel';
import * as ticketService from '@/services/ticketService';

vi.mock('@/services/ticketService', () => ({
  resumeTicket: vi.fn(() => Promise.resolve({})),
  requestHoldTicket: vi.fn(() => Promise.resolve({ hold_request: { id: 99 } })),
}));

vi.mock('@/components/employee/HoldRequestModal', () => ({
  default: ({ isOpen, ticket, onSubmitted }) => (
    isOpen ? (
      <div data-testid="mock-hold-request-modal">
        <span>Hold {ticket?.id}</span>
        <button type="button" onClick={() => onSubmitted?.({ id: 99 })}>Submit Hold</button>
      </div>
    ) : null
  ),
}));

vi.mock('@/components/manager/EscalationRowActions', () => ({
  default: () => null,
}));

const activeTicket = {
  ticket_ID: 15,
  id: 'TKT-0015',
  title: 'Analyzer error',
  description: 'Display offline',
  priority: 'High',
  status: 'In Progress',
  dueDate: null,
};

const heldTicket = {
  ...activeTicket,
  ticket_ID: 16,
  id: 'TKT-0016',
  status: 'On Hold',
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="route-probe">{loc.pathname}</div>;
}

describe('ManagerMyTicketsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows only Update (and escalation) on each row and opens the manager ticket-update view', () => {
    const onOpen = vi.fn();

    render(
      <MemoryRouter initialEntries={['/it-manager/tickets']}>
        <Routes>
          <Route
            path="/it-manager/tickets"
            element={
              <ManagerMyTicketsPanel
                tickets={[activeTicket, heldTicket]}
                loading={false}
                managerBase="/it-manager"
                onOpen={onOpen}
                onChanged={vi.fn()}
              />
            }
          />
          <Route path="/it-manager/ticket-update" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.queryByRole('button', { name: /^On Hold$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resume$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resolve$/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('manager-my-ticket-15'));
    expect(onOpen).toHaveBeenCalledWith(activeTicket);

    const updateButtons = screen.getAllByRole('button', { name: /^Update$/i });
    expect(updateButtons).toHaveLength(2);
    fireEvent.click(updateButtons[0]);
    expect(screen.getByTestId('route-probe')).toHaveTextContent('/it-manager/ticket-update');
  });
});

describe('ManagerMyTicketWorkActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requests On Hold and resolves a ticket in progress', async () => {
    const onResolve = vi.fn();
    const onChanged = vi.fn();
    const onNotice = vi.fn();

    render(
      <ManagerMyTicketWorkActions ticket={activeTicket} onResolve={onResolve} onChanged={onChanged} onNotice={onNotice} />
    );

    fireEvent.click(screen.getByRole('button', { name: /^On Hold$/i }));
    expect(screen.getByTestId('mock-hold-request-modal')).toHaveTextContent('Hold TKT-0015');
    fireEvent.click(screen.getByText('Submit Hold'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }));

    fireEvent.click(screen.getByRole('button', { name: /^Resolve$/i }));
    expect(onResolve).toHaveBeenCalledWith(activeTicket);
  });

  it('resumes an On Hold ticket after confirmation', async () => {
    const onChanged = vi.fn();

    render(
      <ManagerMyTicketWorkActions ticket={heldTicket} onResolve={vi.fn()} onChanged={onChanged} onNotice={vi.fn()} />
    );

    expect(screen.getByRole('button', { name: /^Resolve$/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /^Resume$/i }));
    expect(screen.getByText('Resume this ticket?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume Ticket' }));
    await waitFor(() => expect(ticketService.resumeTicket).toHaveBeenCalledWith(16));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
});
