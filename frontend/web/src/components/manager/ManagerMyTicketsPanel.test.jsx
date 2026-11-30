import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ManagerMyTicketsPanel from './ManagerMyTicketsPanel';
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

  it('navigates to the manager ticket-update view and supports On Hold, Resume, and Resolve', async () => {
    const onResolve = vi.fn();
    const onChanged = vi.fn();
    const onNotice = vi.fn();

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
                onOpen={vi.fn()}
                onResolve={onResolve}
                onChanged={onChanged}
                onNotice={onNotice}
              />
            }
          />
          <Route path="/it-manager/ticket-update" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    );

    const holdButtons = screen.getAllByRole('button', { name: /^On Hold$/i });
    fireEvent.click(holdButtons[0]);
    expect(screen.getByTestId('mock-hold-request-modal')).toHaveTextContent('Hold TKT-0015');
    fireEvent.click(screen.getByText('Submit Hold'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /^Resume$/i }));
    expect(screen.getByText('Resume this ticket?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume Ticket' }));
    await waitFor(() => expect(ticketService.resumeTicket).toHaveBeenCalledWith(16));

    const resolveButtons = screen.getAllByRole('button', { name: /^Resolve$/i });
    fireEvent.click(resolveButtons[0]);
    expect(onResolve).toHaveBeenCalledWith(activeTicket);

    const updateButtons = screen.getAllByRole('button', { name: /^Update$/i });
    fireEvent.click(updateButtons[0]);
    expect(screen.getByTestId('route-probe')).toHaveTextContent('/it-manager/ticket-update');
  });
});
