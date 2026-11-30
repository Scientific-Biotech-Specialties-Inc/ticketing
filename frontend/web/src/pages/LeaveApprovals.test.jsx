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

  it('displays pending leave requests with active ticket warning and approves them', async () => {
    render(<LeaveApprovals />);

    expect(await screen.findByText('Jane Technician')).toBeInTheDocument();
    expect(screen.getByText(/Currently assigned 2 active ticket\(s\)/)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Optional decision note...'), {
      target: { value: 'Rest well, reassigned queue' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Approve$/i }));

    await waitFor(() => expect(ticketService.respondToLeaveRequest).toHaveBeenCalledWith(
      5,
      'approve',
      'Rest well, reassigned queue'
    ));
  });
});
