import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssignModal } from './CSModals';
import * as ticketService from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'CS Agent', email: 'cs@example.com', role: 'cs' } }),
}));

const baseTicket = {
  id: 'TKT-00202',
  ticket_ID: 202,
  title: 'Analyzer keeps rebooting',
  category: 'Biomedical Equipment',
  priority: 'High',
  branch: 'Main Branch',
  status: 'In Progress',
  assigned: [],
  description: 'Analyzer reboots mid-run.',
};

function renderAssignModal(ticket) {
  return render(
    <MemoryRouter>
      <AssignModal
        ticket={ticket}
        employees={[]}
        departments={['Service', 'IT']}
        priorityOptions={['Low', 'Medium', 'High', 'Critical']}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    </MemoryRouter>
  );
}

describe('AssignModal timeline for reopened tickets', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ticket_id: 202, track: 'service', eligible_employees: [], ineligible_employees: [],
    });
    vi.spyOn(ticketService, 'getAssignableDepartments').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({ problem_categories: [], ticket_priorities: [] });
    vi.spyOn(ticketService, 'getInternalNotes').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getAssignableEmployees').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketTimeline').mockResolvedValue({
      data: [{
        id: 1,
        event_type: 'reopen',
        action_type: 'status_change',
        description: 'Customer reopened the ticket',
        actor_name: 'Jane Customer',
        created_at: '2026-12-10T08:00:00Z',
      }],
      pagination: { current_page: 1, last_page: 1, total: 1 },
    });
  });

  it('offers a collapsed timeline that loads the audit trail only when expanded', async () => {
    renderAssignModal({ ...baseTicket, is_reopened: true, reopened_awaiting_cs: true, reopen_count: 2, reopen_reason: 'Still rebooting' });

    const toggle = await screen.findByTestId('assign-timeline-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('Reopened 2 times');
    expect(toggle).toHaveTextContent('Reason: Still rebooting');
    expect(ticketService.getTicketTimeline).not.toHaveBeenCalled();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('assign-timeline-panel')).toBeInTheDocument();
    await waitFor(() => expect(ticketService.getTicketTimeline).toHaveBeenCalledWith(202, expect.anything()));
    expect(await screen.findByText('Customer reopened the ticket')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.queryByTestId('assign-timeline-panel')).not.toBeInTheDocument();
  });

  it('does not show the timeline section for a fresh, never-reopened ticket', async () => {
    renderAssignModal({ ...baseTicket, status: 'Open' });
    await screen.findByTestId('assign-description-toggle');
    expect(screen.queryByTestId('assign-timeline-section')).not.toBeInTheDocument();
  });
});
