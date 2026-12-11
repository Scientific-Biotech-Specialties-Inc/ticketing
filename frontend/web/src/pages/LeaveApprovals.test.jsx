import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LeaveApprovals from './LeaveApprovals';
import * as ticketService from '@/services/ticketService';

vi.mock('@/services/ticketService', () => ({
  getLeaveRequestsForApproval: vi.fn(),
  respondToLeaveRequest: vi.fn(),
}));

describe('LeaveApprovals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ticketService.getLeaveRequestsForApproval.mockResolvedValue({
      pending_count: 1,
      requests: [
        {
          id: 5,
          emp_id: 42,
          employee_name: 'Jane Technician',
          department: 'IT',
          branch: 'Main Branch',
          leave_type: 'sick',
          start_date: '2026-12-02',
          end_date: '2026-12-03',
          days_count: 2,
          reason: 'Flu recovery',
          status: 'pending',
          approver_tier_label: 'Department Manager',
          can_act: true,
          active_open_tickets_count: 2,
        },
      ],
    });
    ticketService.respondToLeaveRequest.mockResolvedValue({
      message: 'Leave request approved. Reminder: employee currently has 2 active ticket(s) that may need reassignment.',
    });
  });

  it('blocks Approve while the employee still holds open tickets', async () => {
    render(<LeaveApprovals />);

    expect(await screen.findByText('Jane Technician')).toBeInTheDocument();
    expect(screen.getByText(/2 open tickets\. Reassign or return them to the department queue before approving\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Approve$/i })).toBeDisabled();
    expect(screen.getByTestId('leave-approve-blocked-5')).toBeInTheDocument();
    // Rejecting is never blocked.
    expect(screen.getByRole('button', { name: /^Reject$/i })).not.toBeDisabled();
  });

  it('approves once no tickets are left with the employee', async () => {
    ticketService.getLeaveRequestsForApproval.mockResolvedValue({
      pending_count: 1,
      requests: [{
        id: 5, emp_id: 42, employee_name: 'Jane Technician', department: 'IT', branch: 'Main Branch',
        leave_type: 'sick', start_date: '2026-12-02', end_date: '2026-12-03', days_count: 2, reason: 'Flu recovery',
        status: 'pending', approver_tier_label: 'Department Manager', can_act: true, active_open_tickets_count: 0,
      }],
    });
    render(<LeaveApprovals />);

    expect(await screen.findByText('Jane Technician')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Optional decision note...'), {
      target: { value: 'Rest well, reassigned queue' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Approve$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Approve/i }));

    await waitFor(() => expect(ticketService.respondToLeaveRequest).toHaveBeenCalledWith(
      5,
      'approve',
      'Rest well, reassigned queue'
    ));
  });
});
