import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DepartmentQueuePanel, DepartmentQueueSwitch, belongsInTeamLeadQueue } from './DepartmentQueueTab';
import { getDepartmentQueue, getEligibleEmployees } from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { emp_id: 20, role: 'service_manager', department: 'Service' } }),
}));

vi.mock('@/components/CustomerTicketDetailModal', () => ({
  default: ({ ticket, onClose, onAssign, assignLabel, extraActions }) => (
    <div data-testid="dept-queue-detail-modal">
      <span>Detail: {ticket.id}</span>
      <button type="button" onClick={onClose}>Close Detail</button>
      {onAssign && <button type="button" onClick={onAssign}>{assignLabel}</button>}
      {extraActions}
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

  it('opens the ticket detail modal from the row or its single Reassign button', () => {
    render(
      <MemoryRouter>
        <DepartmentQueuePanel queue={sampleQueue} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByTestId('department-queue-row-42'));
    expect(screen.getByTestId('dept-queue-detail-modal')).toHaveTextContent('Detail: TKT-0042');

    fireEvent.click(screen.getByText('Close Detail'));
    expect(screen.queryByTestId('dept-queue-detail-modal')).toBeNull();

    // Accept, Assign Members and Return live in the modal, not on the row.
    expect(screen.queryByRole('button', { name: /^Accept$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Assign Members/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Return/i })).toBeNull();
    expect(screen.queryByText('Biomedical Equipment')).toBeNull();

    fireEvent.click(screen.getByTestId('department-queue-assign-42'));
    expect(screen.getByTestId('dept-queue-detail-modal')).toHaveTextContent('Detail: TKT-0042');
    expect(screen.getByRole('button', { name: /Assign Members/i })).toBeInTheDocument();
  });

  it('puts Accept, Escalate (blocked until accepted) and Return under More actions in the modal', async () => {
    render(
      <MemoryRouter>
        <DepartmentQueuePanel queue={sampleQueue} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByTestId('department-queue-assign-42'));
    fireEvent.pointerDown(screen.getByTestId('department-queue-more-actions'), { button: 0, ctrlKey: false, pointerType: 'mouse' });

    expect(await screen.findByTestId('department-queue-action-accept')).toBeInTheDocument();
    expect(screen.getByTestId('department-queue-action-escalate')).toHaveAttribute('data-disabled');
    expect(screen.getByTestId('department-queue-action-return')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('department-queue-action-accept'));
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

    fireEvent.click(screen.getByTestId('department-queue-assign-42'));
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

// Rows from GET /manager/tickets that wait on the team lead without department routing.
const escalatedTicket = {
  ticket_ID: 77,
  id: 'TKT-0077',
  title: 'Analyzer keeps failing QC',
  category: 'Biomedical Equipment',
  priority: 'Critical',
  status: 'Escalated',
  is_escalated: true,
  escalated_to_me: true,
  escalation_reason: 'Repeated failure',
  routed_to_department: false,
};
const assignedTicket = {
  ticket_ID: 78,
  id: 'TKT-0078',
  title: 'Printer jam on 3F',
  category: 'IT',
  priority: 'Low',
  status: 'Pending Assignment',
  can_accept: true,
  assigned_to_me: true,
  routed_to_department: false,
};

describe('belongsInTeamLeadQueue', () => {
  it('keeps tickets escalated to the team lead and tickets waiting on their acceptance', () => {
    expect(belongsInTeamLeadQueue(escalatedTicket)).toBe(true);
    expect(belongsInTeamLeadQueue(assignedTicket)).toBe(true);
  });

  it('leaves out routed tickets, escalations to someone else, and tickets already accepted', () => {
    expect(belongsInTeamLeadQueue({ ...assignedTicket, routed_to_department: true })).toBe(false);
    expect(belongsInTeamLeadQueue({ ...escalatedTicket, escalated_to_me: false })).toBe(false);
    expect(belongsInTeamLeadQueue({ ...assignedTicket, can_accept: false })).toBe(false);
    expect(belongsInTeamLeadQueue(null)).toBe(false);
  });

  it('leaves out a ticket already passed up to the branch admin', () => {
    expect(belongsInTeamLeadQueue({ ...escalatedTicket, escalated_to_branch_admin: true })).toBe(false);
  });

  it('leaves out an escalated ticket the team lead already accepted, since My Tickets lists it', () => {
    expect(belongsInTeamLeadQueue({ ...escalatedTicket, assigned_to_me: true, can_accept: false })).toBe(false);
  });
});

describe('Department Queue with escalated and assigned tickets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists them in the same table as routed tickets, with the host page actions', () => {
    const onOpen = vi.fn();
    render(
      <MemoryRouter>
        <DepartmentQueuePanel
          queue={sampleQueue}
          extraTickets={[escalatedTicket, assignedTicket]}
          renderExtraActions={(t) => <button type="button">host-action-{t.ticket_ID}</button>}
          onOpenExtra={onOpen}
        />
      </MemoryRouter>
    );

    // The routed ticket shows one Assign button; its modal holds Assign Members and More actions.
    expect(screen.getByTestId('department-queue-row-42')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Assign$/i })).toHaveLength(1);

    expect(screen.getByTestId('department-queue-row-77')).toHaveTextContent('Analyzer keeps failing QC');
    expect(screen.getByTestId('department-queue-kind-77')).toHaveTextContent('Escalated');
    expect(screen.getByText('Reason: Repeated failure')).toBeInTheDocument();
    expect(screen.getByTestId('department-queue-kind-78')).toHaveTextContent(/Assigned to You/i);
    expect(screen.getByText('host-action-77')).toBeInTheDocument();
    expect(screen.getByText('host-action-78')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('department-queue-row-77'));
    expect(onOpen).toHaveBeenCalledWith(escalatedTicket);
  });

  it('shows the empty state only when there are no routed, escalated or assigned tickets', () => {
    const { rerender } = render(
      <MemoryRouter>
        <DepartmentQueuePanel queue={{ ...sampleQueue, tickets: [] }} extraTickets={[escalatedTicket]} />
      </MemoryRouter>
    );
    expect(screen.queryByText('Your Department queue is empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('department-queue-row-77')).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <DepartmentQueuePanel queue={{ ...sampleQueue, tickets: [] }} extraTickets={[]} />
      </MemoryRouter>
    );
    expect(screen.getByText('Your Department queue is empty')).toBeInTheDocument();
  });

  it('counts them in the tab and never lists a routed ticket twice', async () => {
    getDepartmentQueue.mockResolvedValue({
      department: { id: 1, name: 'Service' },
      tickets: sampleQueue.tickets,
    });
    // Ticket 42 is already in the routed queue, so passing it again must not duplicate it.
    const duplicateOfRouted = { ...assignedTicket, ticket_ID: 42, id: 'TKT-0042' };

    render(
      <MemoryRouter>
        <DepartmentQueueSwitch
          view="department"
          actionTickets={[escalatedTicket, duplicateOfRouted]}
          renderActionTicketActions={() => null}
          extraTabs={[{ key: 'mine', label: 'My Tickets (0)', content: <div>Mine</div> }]}
        >
          <div>All Tickets Content</div>
        </DepartmentQueueSwitch>
      </MemoryRouter>
    );

    expect(await screen.findByTestId('queue-view-department')).toHaveTextContent('Department Queue2');
    expect(screen.getAllByTestId('department-queue-row-42')).toHaveLength(1);
    expect(screen.getByTestId('department-queue-row-77')).toBeInTheDocument();
  });
});
