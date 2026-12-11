import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssignModal } from './CSModals';
import * as ticketService from '@/services/ticketService';
import * as customStatusService from '@/services/customStatusService';
import { chooseMoreAction, openMoreActions } from './assignModalTestUtils';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'CS Agent', role: 'cs' } }),
}));

describe('AssignModal place on hold', () => {
  const baseTicket = {
    id: 'TKT-00103',
    ticket_ID: 103,
    title: 'Analyzer calibration request',
    category: 'Service',
    priority: 'Medium',
    status: 'Open',
    assigned: [],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      eligible_employees: [],
      ineligible_employees: [],
      eligible_count: 0,
    });
    vi.spyOn(ticketService, 'getAssignableDepartments').mockResolvedValue([]);
    vi.spyOn(customStatusService, 'getActiveCustomStatuses').mockResolvedValue({
      statuses: [],
      allowedFrom: {},
    });
  });

  const renderModal = (ticket, extraProps = {}) => {
    const onHeld = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <AssignModal
          ticket={ticket}
          employees={[]}
          departments={['Service']}
          priorityOptions={['Low', 'Medium', 'High']}
          onClose={onClose}
          onSave={vi.fn()}
          onHeld={onHeld}
          {...extraProps}
        />
      </MemoryRouter>
    );
    return { onHeld, onClose };
  };

  it('hides Place on Hold when the matrix does not allow Open -> On Hold/Pending', () => {
    renderModal({ ...baseTicket, allowed_transitions: ['Assigned'] });
    expect(screen.queryByTestId('assign-hold-ticket')).not.toBeInTheDocument();
    expect(screen.queryByTestId('assign-more-actions')).not.toBeInTheDocument();
  });

  it('offers Place on Hold inside More actions and submits reason via holdTicket', async () => {
    const holdSpy = vi.spyOn(ticketService, 'holdTicket').mockResolvedValue({
      ticket: { ticket_ID: 103, status: 'On Hold' },
    });
    const { onHeld, onClose } = renderModal({ ...baseTicket, allowed_transitions: ['Assigned', 'On Hold/Pending'] });

    openMoreActions();
    const holdOption = await screen.findByTestId('assign-hold-ticket');
    expect(holdOption).toHaveTextContent('Place on Hold');
    fireEvent.click(holdOption);

    expect(await screen.findByText('Place Ticket On Hold')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Confirm Place on Hold' });
    expect(confirm).toBeDisabled();

    fireEvent.change(
      screen.getByPlaceholderText(/Explain why this ticket is being placed on hold/i),
      { target: { value: 'Waiting for customer serial number photo.' } }
    );
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(holdSpy).toHaveBeenCalledWith(103, 'Waiting for customer serial number photo.', null)
    );
    await waitFor(() => expect(onHeld).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows backend error inside HoldTicketDialog when hold is rejected', async () => {
    vi.spyOn(ticketService, 'holdTicket').mockRejectedValueOnce({
      response: { data: { message: 'Transition not permitted.' } },
    });
    renderModal({ ...baseTicket, allowed_transitions: ['On Hold/Pending'] });

    await chooseMoreAction('assign-hold-ticket');
    fireEvent.change(
      await screen.findByPlaceholderText(/Explain why this ticket is being placed on hold/i),
      { target: { value: 'Awaiting spare part.' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Place on Hold' }));

    expect(await screen.findByText('Transition not permitted.')).toBeInTheDocument();
  });
});
