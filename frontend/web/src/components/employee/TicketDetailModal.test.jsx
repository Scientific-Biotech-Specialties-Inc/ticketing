import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDetailModal from './TicketDetailModal';
import * as ticketService from '@/services/ticketService';
import { ToastProvider } from '@/context/ToastContext';
import { isUserAssignedToTicket, isUserRequestorOfTicket } from '../ticket-modal/ticketModalUtils';

const mockUseAuth = vi.fn(() => ({ user: null }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@/services/ticketService', () => ({
  acceptTicket: vi.fn(),
  requestReassignment: vi.fn(),
  getInternalNotes: vi.fn().mockResolvedValue([]),
  getTicketDetails: vi.fn(),
}));

vi.mock('@/components/InternalTicketMessageThread', () => ({
  default: () => <div data-testid="internal-message-thread">Mock Message Thread</div>,
}));

const mockUnacceptedTicket = {
  id: 'TKT-0001',
  ticket_ID: 1,
  title: 'tkttt',
  customer: 'SBSI Demo Customer',
  equipment: 'Bedside Monitor',
  serial_number: 'MON-500-A11',
  category: 'Calibration Required',
  status: 'Open',
  priority: 'Low',
  accepted: false,
  date: '2026-06-20T00:00:00Z',
  created_at: '2026-06-20T00:00:00Z',
};

const mockDeclinedWithReasonTicket = {
  ...mockUnacceptedTicket,
  deniedReassignment: true,
  reassignmentDenyReason: 'Staff shortage in ICU. Please proceed with standard diagnostic protocol.',
  coordinator_name: 'Sarah CS Coordinator',
};

const mockDeclinedWithoutReasonTicket = {
  ...mockUnacceptedTicket,
  deniedReassignment: true,
  reassignmentDenyReason: '',
};

const mockPendingReassignTicket = {
  ...mockUnacceptedTicket,
  reassignmentRequested: true,
  reassignmentStatus: 'Pending',
  reassignmentReason: 'Requires specialist tools not in field kit.',
};

import { MemoryRouter } from 'react-router-dom';

const renderModal = (props = {}) => {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <TicketDetailModal
          ticket={mockUnacceptedTicket}
          onClose={vi.fn()}
          onAccept={vi.fn()}
          onRequestReassign={vi.fn()}
          {...props}
        />
      </ToastProvider>
    </MemoryRouter>
  );
};

describe('Technician TicketDetailModal (Awaiting Acceptance & Declined States)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. renders ModalHeader with ticket ID, Copy ID, 44x44 Close button, and no redundant view badges', () => {
    const handleClose = vi.fn();
    renderModal({ onClose: handleClose });

    expect(screen.getByText('TKT-0001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy ticket id/i })).toBeInTheDocument();
    expect(screen.queryByText('Technician view')).toBeNull();
    expect(screen.queryByText('Staff view')).toBeNull();

    const closeBtn = screen.getByRole('button', { name: /^close$/i });
    expect(closeBtn).toBeInTheDocument();
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalled();
  });

  it('2. renders TicketTitleBlock with title, priority, "Awaiting your acceptance" pill, subtitle, and NO standalone Open pill', () => {
    renderModal();

    expect(screen.getByRole('heading', { level: 2, name: 'tkttt' })).toBeInTheDocument();
    expect(screen.getAllByText('Low').length).toBeGreaterThan(0);
    expect(screen.getByText('Awaiting your acceptance')).toBeInTheDocument();
    expect(screen.getByText(/Bedside Monitor · MON-500-A11 · Calibration Required/)).toBeInTheDocument();

    // Must not have standalone "Open" pill in header (status communicated by stepper and status pill)
    expect(screen.queryByText(/^open$/i)).toBeNull();
  });

  it('3. renders StatusStepper with Submitted, Assigned to you, In Progress, Resolved', () => {
    renderModal();

    expect(screen.getAllByText('Submitted').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Assigned to you').length).toBeGreaterThan(0);
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    expect(screen.getByText('Resolved')).toBeInTheDocument();
  });

  it('4. renders DecisionCard with ACTION NEEDED, Accept ticket, and Request reassignment', () => {
    const handleAccept = vi.fn();
    renderModal({ onAccept: handleAccept });

    expect(screen.getByText('ACTION NEEDED')).toBeInTheDocument();
    expect(screen.getByText(/This ticket is assigned to you\. Accept it to start work\./i)).toBeInTheDocument();

    // Accept ticket button (with accessible name matching /^accept$/i)
    const acceptBtn = screen.getByRole('button', { name: /^accept$/i });
    expect(acceptBtn).toBeInTheDocument();
    expect(screen.getByText('Accept ticket')).toBeInTheDocument();

    // Initial first-time assignment: second button is labeled "Request reassignment"
    expect(screen.getByRole('button', { name: 'Request reassignment' })).toBeInTheDocument();
    // Helper text for declined re-request is NOT shown
    expect(screen.queryByText(/Requesting again needs a new reason/i)).toBeNull();

    fireEvent.click(acceptBtn);
    expect(handleAccept).toHaveBeenCalledWith(1);
  });

  it('5. renders amber ReassignmentNotice when request was declined WITH a reason', () => {
    renderModal({ ticket: mockDeclinedWithReasonTicket });

    // Warning amber banner
    expect(screen.getByText(/Your reassignment request wasn't approved/i)).toBeInTheDocument();
    expect(screen.getByText(/Reason from Sarah CS Coordinator:/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Staff shortage in ICU\. Please proceed with standard diagnostic protocol\./i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /ask coordinator why/i })).not.toBeInTheDocument();

    // Decision card button switches to "Request reassignment again" with helper text
    expect(screen.getByRole('button', { name: 'Request reassignment again' })).toBeInTheDocument();
    expect(screen.getByText(/Requesting again needs a new reason\./i)).toBeInTheDocument();
  });

  it('6. renders amber ReassignmentNotice when request was declined WITHOUT a reason', () => {
    renderModal({ ticket: mockDeclinedWithoutReasonTicket });

    expect(screen.getByText(/Your reassignment request wasn't approved/i)).toBeInTheDocument();
    expect(screen.getByText(/The coordinator didn't give a reason\. You can accept this ticket, or ask again with new details\./i)).toBeInTheDocument();
  });

  it('7. opens ReassignDialog, validates against empty and identical reasons, and submits via requestReassignment', async () => {
    ticketService.requestReassignment.mockResolvedValue({});
    renderModal({ ticket: mockDeclinedWithReasonTicket });

    // Click "Request reassignment again"
    const reassignBtn = screen.getByRole('button', { name: 'Request reassignment again' });
    fireEvent.click(reassignBtn);

    // Dialog opens with focus on textarea
    expect(screen.getByRole('dialog', { name: /Request Reassignment Again/i })).toBeInTheDocument();
    const textarea = screen.getByPlaceholderText(/Detail why you cannot complete this assignment/i);
    expect(textarea).toBeInTheDocument();
    expect(textarea.value).toBe(''); // Prefills nothing after a declined request

    const submitBtn = screen.getByRole('button', { name: /submit request/i });

    // Try entering identical reason to previous declined reason
    fireEvent.change(textarea, {
      target: { value: 'Staff shortage in ICU. Please proceed with standard diagnostic protocol.' },
    });
    fireEvent.click(submitBtn);

    expect(await screen.findByText(/Please enter a new reason\. It cannot be identical to your previous request\./i)).toBeInTheDocument();
    expect(ticketService.requestReassignment).not.toHaveBeenCalled();

    // Enter a new valid reason
    fireEvent.change(textarea, {
      target: { value: 'Dispatched to Emergency Room trauma unit for immediate defibrillator servicing.' },
    });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(ticketService.requestReassignment).toHaveBeenCalledWith({
        ticketId: 1,
        reason: 'Dispatched to Emergency Room trauma unit for immediate defibrillator servicing.',
      });
    });
  });

  it('8. renders TabBar with Details, Timeline (n), Files (n) and FieldGrid with PHT timestamps', () => {
    renderModal({ ticket: mockDeclinedWithReasonTicket });

    expect(screen.getByRole('tab', { name: /^Details/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Timeline/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Files/i })).toBeInTheDocument();

    // FieldGrid fields
    expect(screen.getByText('SBSI Demo Customer')).toBeInTheDocument();
    expect(screen.getAllByText(/8:00 AM PHT/i).length).toBeGreaterThan(0);

    // Compact TIMELINE preview below grid
    expect(screen.getByText('TIMELINE')).toBeInTheDocument();
    expect(screen.getByText('Reassignment request declined')).toBeInTheDocument();
    expect(screen.getAllByText('Assigned to you').length).toBeGreaterThan(0);
  });

  it('9. replaces decision card with info banner when reassignment is currently pending', () => {
    renderModal({ ticket: mockPendingReassignTicket });

    expect(screen.getByText('Reassignment requested')).toBeInTheDocument();
    expect(screen.getByText(/Waiting for the coordinator's decision/i)).toBeInTheDocument();
    expect(screen.queryByText('ACTION NEEDED')).toBeNull();
  });

  it('10. renders sticky footer with "Open message" button and navigates to employee messages', async () => {
    const onClose = vi.fn();
    renderModal({ ticket: mockDeclinedWithReasonTicket, onClose });

    const msgBtn = screen.getByRole('button', { name: /Open message/i });
    expect(msgBtn).toBeInTheDocument();
    expect(msgBtn).toHaveTextContent('Open message');

    fireEvent.click(msgBtn);

    expect(onClose).toHaveBeenCalled();
  });

  it('11. hides timeline visibility filters (All / Customer-visible / Internal) for employees', () => {
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: /Timeline/i }));

    expect(screen.queryByRole('button', { name: 'Customer-visible' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Internal' })).not.toBeInTheDocument();
  });

  it('12. hides Accept ticket and Request reassignment when the employee is the requestor and not assigned', () => {
    mockUseAuth.mockReturnValue({
      user: { emp_id: 50, id: 50, name: 'General Employee', role: 'employee' },
    });

    const requestorTicket = {
      ...mockUnacceptedTicket,
      created_by: 50,
      customer: 'General Employee',
      assigned_employees: [{ emp_id: 88, name: 'Assigned Tech' }],
    };

    renderModal({ ticket: requestorTicket });

    expect(screen.queryByText('ACTION NEEDED')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request reassignment/i })).not.toBeInTheDocument();
    mockUseAuth.mockReturnValue({ user: null });
  });

  it('13. accurately distinguishes assigned technician vs requestor in ticketModalUtils', () => {
    const requestorUser = { emp_id: 50, id: 50, name: 'General Employee' };
    const assignedUser = { emp_id: 88, id: 88, name: 'Assigned Tech' };
    const ticket = {
      created_by: 50,
      customer: 'General Employee',
      assigned_employees: [{ emp_id: 88, name: 'Assigned Tech' }],
    };

    expect(isUserRequestorOfTicket(ticket, requestorUser)).toBe(true);
    expect(isUserAssignedToTicket(ticket, requestorUser)).toBe(false);
    expect(isUserAssignedToTicket(ticket, assignedUser)).toBe(true);
  });

  it('14. renders SLA Due Date in FieldGrid from resolution_due_at and enriches missing SLA via getTicketDetails', async () => {
    renderModal({
      ticket: {
        ...mockUnacceptedTicket,
        resolution_due_at: '2026-10-22T08:00:00Z',
        response_due_at: '2026-10-22T02:00:00Z',
        first_response_at: '2026-10-22T01:45:00Z',
        response_sla_status: 'MET',
      },
    });

    expect(screen.getByText('SLA Due Date')).toBeInTheDocument();
    expect(screen.getByText(/Oct 22, 4:00 PM PHT/i)).toBeInTheDocument();
    expect(screen.getByText('Response SLA')).toBeInTheDocument();
    expect(screen.getByText(/Responded Oct 22, 9:45 AM PHT \(Met\)/i)).toBeInTheDocument();

    ticketService.getTicketDetails.mockResolvedValueOnce({
      ...mockUnacceptedTicket,
      resolution_due_at: '2026-10-23T09:30:00Z',
    });
    renderModal({ ticket: { ...mockUnacceptedTicket, ticket_ID: 2, id: 'TKT-0002' } });

    await waitFor(() => {
      expect(screen.getByText(/Oct 23, 5:30 PM PHT/i)).toBeInTheDocument();
    });
  });
});
