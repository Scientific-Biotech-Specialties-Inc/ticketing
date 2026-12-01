import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ManagerReassignmentDecision from './ManagerReassignmentDecision';
import { respondReassignment, getEligibleEmployees } from '@/services/ticketService';

vi.mock('@/services/ticketService', () => ({
  respondReassignment: vi.fn(() => Promise.resolve({})),
  // The team lead's replacements come from the ticket's eligibility list.
  getEligibleEmployees: vi.fn(() => Promise.resolve({ eligible_employees: [] })),
}));

const ticket = {
  ticket_ID: 21,
  id: 'TKT-0021',
  title: 'Printer jam',
  reassignmentRequested: true,
  can_respond_reassignment: true,
  reassignmentRequestedBy: 'Jasmine Aninion',
  reassignmentRequestedById: 11,
  reassignmentReason: 'On leave tomorrow.',
};

const staff = [
  { id: 11, name: 'Jasmine Aninion', department: 'Service' },
  { id: 49, name: 'Camille Torres', department: 'Service' },
  { id: 52, name: 'Grace Uy', department: 'Service' },
  { id: 74, name: 'Ejay Detera', department: 'IT' },
];

const renderDialog = (props = {}) => render(
  <ManagerReassignmentDecision
    ticket={ticket}
    staff={staff}
    department="Service"
    managerId={49}
    onDone={vi.fn()}
    {...props}
  />
);

describe('ManagerReassignmentDecision', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEligibleEmployees.mockResolvedValue({ eligible_employees: staff });
  });

  it('offers only other employees of the team lead\'s department', async () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /Search and select technicians/i }));

    expect(await screen.findByText('Grace Uy')).toBeInTheDocument();
    expect(getEligibleEmployees).toHaveBeenCalled();
    // Not the requester, not the team lead, and nobody from another department.
    expect(screen.queryByLabelText(/Jasmine Aninion/)).not.toBeInTheDocument();
    expect(screen.queryByText('Camille Torres')).not.toBeInTheDocument();
    expect(screen.queryByText('Ejay Detera')).not.toBeInTheDocument();
  });

  it('approves and reassigns to the picked employee', async () => {
    const onDone = vi.fn();
    renderDialog({ onDone });
    fireEvent.click(screen.getByRole('button', { name: /Search and select technicians/i }));
    fireEvent.click(await screen.findByText('Grace Uy'));
    fireEvent.click(screen.getByRole('button', { name: /Approve and reassign/i }));

    await waitFor(() => {
      expect(respondReassignment).toHaveBeenCalledWith({ ticketId: 21, action: 'approve', newEmployeeId: 52, newEmployeeIds: [52] });
    });
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }));
  });

  it('shows the server error when the decision is refused', async () => {
    respondReassignment.mockRejectedValueOnce({ response: { data: { message: 'You can only reassign this ticket to employees in your own department.' } } });
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /Search and select technicians/i }));
    fireEvent.click(await screen.findByText('Grace Uy'));
    fireEvent.click(screen.getByRole('button', { name: /Approve and reassign/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/own department/);
  });
});

describe('ManagerReassignmentDecision take over', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEligibleEmployees.mockResolvedValue({ eligible_employees: staff });
  });

  it('lets the team lead take the ticket themself', async () => {
    const onDone = vi.fn();
    renderDialog({ onDone });
    fireEvent.click(screen.getByRole('button', { name: 'Take it myself' }));

    await waitFor(() => {
      expect(respondReassignment).toHaveBeenCalledWith({ ticketId: 21, action: 'approve', newEmployeeId: 49, newEmployeeIds: [49] });
    });
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }));
  });
});

describe('ManagerReassignmentDecision visibility', () => {
  it('renders nothing when the team lead cannot decide on the request', () => {
    const { container } = render(
      <ManagerReassignmentDecision ticket={{ ...ticket, can_respond_reassignment: false }} staff={staff} department="Service" managerId={49} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
