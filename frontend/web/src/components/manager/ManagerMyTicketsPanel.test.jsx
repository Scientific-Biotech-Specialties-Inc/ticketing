import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ManagerMyTicketsPanel from './ManagerMyTicketsPanel';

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

const heldTicket = { ...activeTicket, ticket_ID: 16, id: 'TKT-0016', status: 'On Hold' };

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
