import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LeaveRequestsCard from './LeaveRequestsCard';
import * as ticketService from '@/services/ticketService';

vi.mock('@/services/ticketService', () => ({
  getMyLeaveRequests: vi.fn(),
  submitLeaveRequest: vi.fn(),
  cancelLeaveRequest: vi.fn(),
}));

describe('LeaveRequestsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ticketService.getMyLeaveRequests.mockResolvedValue({
      approver_label: 'Department Manager',
      requests: [
        {
          id: 10,
          leave_type: 'vacation',
          start_date: '2026-12-20',
          end_date: '2026-12-21',
          days_count: 2,
          reason: 'Family holiday trip',
          status: 'pending',
          approver_tier_label: 'Department Manager',
        },
      ],
    });
    ticketService.submitLeaveRequest.mockResolvedValue({
      message: 'Leave request submitted for Department Manager approval.',
    });
  });

  it('shows approver tier, renders history, and submits a new leave request', async () => {
    render(
      <MemoryRouter>
        <LeaveRequestsCard role="Engineer" />
      </MemoryRouter>
    );

    expect(await screen.findByText('Department Manager', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Family holiday trip')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Reason / Handover Notes'), {
      target: { value: 'Medical appointment' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Request Leave/i }));

    await waitFor(() => expect(ticketService.submitLeaveRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        leave_type: 'vacation',
        reason: 'Medical appointment',
      })
    ));
  });

  it('shows Superadmin review link instead of submission form for superadmin role', () => {
    render(
      <MemoryRouter>
        <LeaveRequestsCard role="superadmin" />
      </MemoryRouter>
    );

    expect(screen.getByRole('link', { name: /Review Leave Approvals/i })).toHaveAttribute('href', '/superadmin/leave-requests');
    expect(screen.queryByRole('button', { name: /Request Leave/i })).not.toBeInTheDocument();
  });
});
