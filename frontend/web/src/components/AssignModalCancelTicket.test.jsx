import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssignModal } from './CSModals';
import * as ticketService from '@/services/ticketService';
import { chooseMoreAction } from './assignModalTestUtils';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'CS Agent', role: 'cs' } }),
}));

// Cancel Ticket follows the Transition Matrix (Open -> Cancelled) and always asks for a reason.
describe('AssignModal cancel ticket', () => {
  const baseTicket = {
    id: 'TKT-00102',
    ticket_ID: 102,
    title: 'Duplicate of an existing request',
    category: 'Service',
    priority: 'High',
    status: 'Open',
    assigned: [],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({ eligible_employees: [], ineligible_employees: [], eligible_count: 0 });
  });

  const renderModal = (ticket, onCancelTicket = vi.fn(() => Promise.resolve())) => {
    render(
      <MemoryRouter>
        <AssignModal
          ticket={ticket}
          employees={[]}
          departments={['Service']}
          priorityOptions={['Low', 'High']}
          onClose={vi.fn()}
          onSave={vi.fn()}
          onCancelTicket={onCancelTicket}
        />
      </MemoryRouter>
    );
    return onCancelTicket;
  };

  it('no longer shows the footer Cancel button that only dismissed the modal', () => {
    renderModal({ ...baseTicket, allowed_transitions: ['Assigned'] });
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('hides Cancel Ticket when the matrix does not allow Open -> Cancelled', () => {
    renderModal({ ...baseTicket, allowed_transitions: ['Assigned'] });
    expect(screen.queryByTestId('assign-cancel-ticket')).not.toBeInTheDocument();
    // Nothing else to offer either, so the More actions menu is not shown at all.
    expect(screen.queryByTestId('assign-more-actions')).not.toBeInTheDocument();
  });

  it('requires a reason and sends the preset with details', async () => {
    const onCancelTicket = renderModal({ ...baseTicket, allowed_transitions: ['Assigned', 'Cancelled'] });

    await chooseMoreAction('assign-cancel-ticket');
    expect(await screen.findByText('Cancel this ticket?')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Yes, Cancel Ticket' });
    expect(confirm).toBeDisabled();

    fireEvent.click(screen.getByLabelText('Duplicate ticket'));
    fireEvent.change(screen.getByLabelText('Details (optional)'), { target: { value: 'same as TKT-00099' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(onCancelTicket).toHaveBeenCalledWith(
      expect.objectContaining({ ticket_ID: 102 }),
      'Duplicate ticket: same as TKT-00099'
    ));
  });

  it('needs written details when the reason is Other', async () => {
    renderModal({ ...baseTicket, allowed_transitions: ['Cancelled'] });

    await chooseMoreAction('assign-cancel-ticket');
    fireEvent.click(await screen.findByLabelText('Other'));
    expect(screen.getByRole('button', { name: 'Yes, Cancel Ticket' })).toBeDisabled();
  });

  it('shows the backend error if cancelling is rejected', async () => {
    const onCancelTicket = vi.fn(() => Promise.reject({ response: { data: { message: 'A reason is required to cancel a ticket.' } } }));
    renderModal({ ...baseTicket, allowed_transitions: ['Cancelled'] }, onCancelTicket);

    await chooseMoreAction('assign-cancel-ticket');
    fireEvent.click(await screen.findByLabelText('Spam or test ticket'));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Cancel Ticket' }));
    expect(await screen.findByText('A reason is required to cancel a ticket.')).toBeInTheDocument();
  });
});
