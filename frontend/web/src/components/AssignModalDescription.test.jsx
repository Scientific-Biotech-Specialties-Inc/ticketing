import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssignModal, TicketSummary } from './CSModals';
import * as ticketService from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'CS Agent', email: 'cs@example.com', role: 'cs' } }),
}));

const longAiDescription =
  'Customer reported an issue regarding "Centrifuge Rotor Error E4". Machine: Beckman Allegra X-15R. ' +
  'Problem details: Error code E4 appears after 2 minutes of spinning at 4000 RPM and the lid lock clicks repeatedly. ' +
  'Automated troubleshooting was attempted but the issue persists. Ticket escalated to technical team for follow-up.';

const baseTicket = {
  id: 'TKT-00101',
  ticket_ID: 101,
  title: 'Centrifuge Rotor Error E4',
  category: 'Biomedical Equipment',
  priority: 'High',
  branch: 'Main Branch',
  status: 'Open',
  assigned: [],
  description: longAiDescription,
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

describe('AssignModal customer description with chevron', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ticket_id: 101,
      track: 'service',
      eligible_employees: [],
      ineligible_employees: [],
    });
    vi.spyOn(ticketService, 'getAssignableDepartments').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({
      problem_categories: [],
      ticket_priorities: [],
    });
    vi.spyOn(ticketService, 'getInternalNotes').mockResolvedValue([]);
    vi.spyOn(ticketService, 'getAssignableEmployees').mockResolvedValue([]);
  });

  it('shows a collapsible description with chevron and expands full AI description on click', async () => {
    renderAssignModal(baseTicket);

    const toggle = await screen.findByTestId('assign-description-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('assign-description-preview')).toHaveTextContent(longAiDescription);
    expect(screen.queryByTestId('assign-description-full')).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('assign-description-full')).toHaveTextContent(longAiDescription);
    expect(screen.queryByTestId('assign-description-preview')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('assign-description-preview')).toBeInTheDocument();
  });

  it('shows a clear fallback when ticket description is empty', async () => {
    renderAssignModal({ ...baseTicket, description: '' });

    const preview = await screen.findByTestId('assign-description-preview');
    expect(preview).toHaveTextContent('No description provided.');
    await waitFor(() => expect(ticketService.getEligibleEmployees).toHaveBeenCalled());
  });

  it('shows expandable description chevron in TicketSummary for long AI descriptions', async () => {
    render(
      <MemoryRouter>
        <TicketSummary
          ticket={{ ...baseTicket, status: 'Pending Assignment', assigned: [10], assigned_employee: 'Juan Dela Cruz' }}
          employees={[]}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );

    const expandBtn = await screen.findByRole('button', { name: /Show full description/i });
    expect(expandBtn).toBeInTheDocument();

    fireEvent.click(expandBtn);
    expect(screen.getByRole('button', { name: /Show less/i })).toBeInTheDocument();
  });
});
