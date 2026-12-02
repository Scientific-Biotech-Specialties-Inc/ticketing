import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DepartmentQueuePanel, DepartmentQueueSwitch } from './DepartmentQueueTab';
import { getDepartmentQueue, getEligibleEmployees } from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { emp_id: 20, role: 'service_manager', department: 'Service' } }),
}));

vi.mock('@/components/CustomerTicketDetailModal', () => ({
  default: ({ ticket, onClose }) => (
    <div data-testid="dept-queue-detail-modal">
      <span>Detail: {ticket.id}</span>
      <button type="button" onClick={onClose}>Close Detail</button>
    </div>
  ),
}));

vi.mock('@/services/ticketService', () => ({
  CS_TICKET_REFRESH_EVENT: 'cs-ticket:refresh',
  claimDepartmentTicket: vi.fn(),
  delegateDepartmentTicket: vi.fn(),
  departmentRoutingErrorMessage: (err, fallback) => err?.message || fallback,
  getDepartmentQueue: vi.fn(),
  getEligibleEmployees: vi.fn(() => Promise.resolve({ eligible_employees: [], ineligible_employees: [] })),
  returnDepartmentTicket: vi.fn(),
}));

const sampleQueue = {
  loading: false,
  available: true,
  error: '',
  department: { id: 1, name: 'Service' },
  tickets: [
    {
      ticket_id: 42,
      ticket_number: 'TKT-0042',
      title: 'Centrifuge calibration failure',
      category: 'Biomedical Equipment',
      priority: 'High',
      priority_color: '#F59E0B',
      sla_label: 'On Track',
      routed_by: 'CS Agent',
      routed_at: '2026-11-30T10:00:00Z',
      note: 'Needs technician inspection',
    },
  ],
  reload: vi.fn(),
};

describe('DepartmentQueuePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens the ticket detail modal when clicking a row, without triggering on action button clicks', () => {
    render(
      <MemoryRouter>
        <DepartmentQueuePanel queue={sampleQueue} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByTestId('department-queue-row-42'));
    expect(screen.getByTestId('dept-queue-detail-modal')).toHaveTextContent('Detail: TKT-0042');

    fireEvent.click(screen.getByText('Close Detail'));
    expect(screen.queryByTestId('dept-queue-detail-modal')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Accept/i }));
    expect(screen.queryByTestId('dept-queue-detail-modal')).toBeNull();
    expect(screen.getByText('Accept this ticket?')).toBeInTheDocument();
  });

  it('never lets the team lead pick someone on leave in Assign Members', async () => {
    getEligibleEmployees.mockResolvedValueOnce({
      eligible_employees: [{ id: 31, name: 'Ana Engineer', department: 'Service', role: 'Engineer' }],
      ineligible_employees: [{ id: 32, name: 'Ben Away', department: 'Service', role: 'Engineer', on_leave: true }],
    });
    render(
      <MemoryRouter>
        <DepartmentQueuePanel queue={sampleQueue} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /Assign Members/i }));
    const away = await screen.findByTestId('delegate-person-32');
    expect(away).toHaveTextContent('On Leave');
    expect(away).not.toHaveTextContent('Outside Track');
    const box = away.querySelector('input[type="checkbox"]');
    expect(box).toBeDisabled();
    fireEvent.click(box);
    expect(box).not.toBeChecked();
    expect(screen.getByTestId('delegate-person-31').querySelector('input[type="checkbox"]')).not.toBeDisabled();
  });
});

describe('DepartmentQueueSwitch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('places the Department Queue tab in the center between All Tickets and extra tabs, and keeps it active when selected', async () => {
    getDepartmentQueue.mockResolvedValue({
      department: { id: 1, name: 'Service' },
      tickets: sampleQueue.tickets,
    });

    render(
      <MemoryRouter>
        <DepartmentQueueSwitch
          view="department"
          extraTabs={[{ key: 'mine', label: 'My Tickets (0)', content: <div>My Tickets Content</div> }]}
        >
          <div>All Tickets Content</div>
        </DepartmentQueueSwitch>
      </MemoryRouter>
    );

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('data-testid'))).toEqual([
      'queue-view-all',
      'queue-view-department',
      'queue-view-mine',
    ]);
    expect(screen.getByTestId('queue-view-department')).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('department-queue')).toBeInTheDocument();
  });
});
