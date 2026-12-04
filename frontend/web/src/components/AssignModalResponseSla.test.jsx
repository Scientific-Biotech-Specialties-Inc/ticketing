import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssignModal } from './CSModals';
import * as ticketService from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: 'CS Agent', email: 'cs@example.com', role: 'cs' } }),
}));

const baseTicket = {
  id: 'TKT-00101',
  ticket_ID: 101,
  title: 'Centrifuge',
  category: 'Biomedical Equipment',
  priority: 'High',
  branch: 'Main Branch',
  status: 'Open',
  assigned: [],
};

function renderModal(ticket) {
  render(
    <MemoryRouter>
      <AssignModal
        ticket={ticket}
        employees={[]}
        departments={['Service', 'IT']}
        priorityOptions={['Low', 'High']}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    </MemoryRouter>
  );
}

describe('AssignModal first-response SLA', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ticket_id: 101,
      track: 'service',
      eligible_employees: [],
      ineligible_employees: [],
    });
  });

  it('shows when the response is due on the ticket card', async () => {
    renderModal({ ...baseTicket, response_due_at: '2026-11-03T10:00:00Z', response_sla_status: 'PENDING' });

    const line = await screen.findByTestId('assign-response-sla');
    expect(line).toHaveTextContent(/^Response SLA: Due .+\(Pending\)$/);
  });

  it('shows the recorded response time once CS has responded', async () => {
    renderModal({
      ...baseTicket,
      response_due_at: '2026-11-03T10:00:00Z',
      first_response_at: '2026-11-03T09:20:00Z',
      response_sla_status: 'MET',
    });

    expect(await screen.findByTestId('assign-response-sla')).toHaveTextContent(/^Response SLA: Responded .+\(Met\)$/);
  });

  it('shows no response line for a ticket without an SLA', async () => {
    renderModal(baseTicket);

    await waitFor(() => expect(ticketService.getEligibleEmployees).toHaveBeenCalled());
    expect(screen.queryByTestId('assign-response-sla')).not.toBeInTheDocument();
  });
});
