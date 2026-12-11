import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AssignModal, TicketSummary } from './CSModals';
import * as ticketService from '@/services/ticketService';
import { chooseMoreAction } from './assignModalTestUtils';

const render = (ui, options) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>, options);

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, name: 'CS Agent', email: 'cs@sbsi.com.ph', role: 'cs' },
  }),
}));

describe('AssignModal Eligibility & Reassignment Escalation Tests', () => {
  const mockTicket = {
    id: 'TKT-00101',
    ticket_ID: 101,
    title: 'Centrifuge Motor Overheating',
    category: 'Biomedical Equipment',
    priority: 'High',
    branch: 'Main Branch',
    branch_name: 'Main Branch',
    sla: '4h Remaining',
    status: 'Open',
    assigned: [],
  };

  const mockDepartments = ['Service', 'IT'];
  const mockPriorityOptions = ['Low', 'Medium', 'High', 'Urgent'];

  const mockEligibleData = {
    ticket_id: 101,
    category: 'Biomedical Equipment',
    track: 'service',
    branch: 'Main Branch',
    rule: {
      department: ['Service'],
      min_position_level: 'Senior',
      allowed_roles: ['Lead Service Engineer'],
      allow_cross_branch: false,
    },
    department_managers: {
      service: {
        id: 1097,
        name: 'Reymie Gonzaga',
        email: 'shelleysesantee@gmail.com',
        phone: '+63 917 123 4567',
        department: 'Service',
      },
      it: {
        id: 1140,
        name: 'Ejay Detera',
        email: 'eggiesailor123@gmail.com',
        phone: '+63 917 234 5678',
        department: 'IT',
      },
    },
    eligible_count: 1,
    ineligible_count: 0,
    eligible_employees: [
      {
        id: 10,
        name: 'Juan Dela Cruz',
        department: 'Service',
        branch: 'Main Branch',
        position_level: 'Senior',
        technical_role: 'Lead Service Engineer',
        availability: 'Available',
        status: 'active',
      },
    ],
    ineligible_employees: [],
    empty_state_guidance: 'No active personnel at this branch meet category requirements. Escalate to Reymie Gonzaga.',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders AssignModal and fetches eligible employees based on category escalation rules', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: 'Assign Ticket' })).toBeInTheDocument();

    await waitFor(() => {
      expect(ticketService.getEligibleEmployees).toHaveBeenCalled();
    });

    expect(screen.getByText('Eligible Staff (1)')).toBeInTheDocument();
    expect(screen.getAllByText('Juan Dela Cruz').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Lead Service Engineer').length).toBeGreaterThan(0);
  });

  it('does not render an ineligible tab as ineligible tab is removed', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Eligible Staff (1)')).toBeInTheDocument();
    });

    expect(screen.queryByText(/Ineligible/i)).not.toBeInTheDocument();
  });

  it('displays the escalation chain (team leads, then branch admin) when employees are selected', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    const previewSpy = vi.spyOn(ticketService, 'getEscalationPreview').mockResolvedValue({
      first_level: 'team_lead',
      departments: [{
        department: 'Service',
        team_leads: [{ id: 70, name: 'Reymie Gonzaga', email: 'reymie@example.com', department: 'Service' }],
      }],
      branch_admins: [{ id: 25, name: 'Branch Admin', email: 'branchadmin@example.com', department: 'IT' }],
      has_branch_admin: true,
    });

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText('Juan Dela Cruz').length).toBeGreaterThan(0);
    });

    // Select Juan Dela Cruz (Service) so Service escalation manager is displayed
    fireEvent.click(screen.getAllByRole('checkbox')[0]);

    fireEvent.click(screen.getByText(/Escalation Chain/i));

    expect(await screen.findByText('Reymie Gonzaga')).toBeInTheDocument();
    expect(screen.getByText('branchadmin@example.com')).toBeInTheDocument();
    expect(previewSpy).toHaveBeenCalled();
  });

  it('distinguishes empty state with escalation guidance when no eligible candidates exist', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ...mockEligibleData,
      eligible_count: 0,
      eligible_employees: [],
      empty_state_guidance: 'Escalate to Service Manager Reymie Gonzaga immediately.',
    });

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText('No Eligible Employees Found').length).toBeGreaterThan(0);
    });

    expect(screen.getAllByText(/Escalate to Service Manager Reymie Gonzaga/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText('View Escalation Managers').length).toBeGreaterThan(0);
  });

  it('displays clear error state with retry action when eligibility fetch fails', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees')
      .mockRejectedValueOnce(new Error('Gateway timeout while reaching Configuration Service'))
      .mockResolvedValueOnce(mockEligibleData);

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Unable to load employee eligibility data')).toBeInTheDocument();
    });

    expect(screen.getByText('Gateway timeout while reaching Configuration Service')).toBeInTheDocument();

    const retryBtn = screen.getByText('Retry Loading');
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getAllByText('Juan Dela Cruz').length).toBeGreaterThan(0);
    });
  });

  it('recalculates eligibility when ticket category changes', async () => {
    const fetchSpy = vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({
      problem_categories: [
        { problem_category_ID: 1, category_name: 'Software', branch_ids: [] },
        { problem_category_ID: 2, category_name: 'Service', branch_ids: [] },
      ],
      ticket_priorities: [],
    });

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    await screen.findByRole('option', { name: 'Software' });
    const categorySelect = screen.getByDisplayValue('Biomedical Equipment');
    fireEvent.change(categorySelect, { target: { value: 'Software' } });

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'Software',
        })
      );
    });
    // One request per category change, not two.
    expect(fetchSpy.mock.calls.filter(([arg]) => arg?.category === 'Software')).toHaveLength(1);
  });

  it('offers branch limited categories only on tickets of that branch', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({
      problem_categories: [
        { problem_category_ID: 1, category_name: 'Software', branch_ids: [] },
        { problem_category_ID: 5, category_name: 'Network', branch_ids: ['sbsi-makati-branch'] },
        { problem_category_ID: 6, category_name: 'Hardware', branch_ids: ['sbsi-isabela-branch'] },
      ],
      ticket_priorities: [],
    });

    render(
      <AssignModal
        ticket={{ ...mockTicket, branch_id: 'sbsi-makati-branch' }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await screen.findByRole('option', { name: 'Network' });
    const categorySelect = screen.getByDisplayValue('Biomedical Equipment');
    const offered = Array.from(categorySelect.querySelectorAll('option')).map((o) => o.textContent);
    expect(offered).toContain('Network');
    expect(offered).toContain('Software');
    expect(offered).not.toContain('Hardware');
    expect(offered).not.toContain('IT');
  });

  it('excludes team leads and department managers from Eligible Staff when CS assigns in Members mode', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ...mockEligibleData,
      eligible_count: 3,
      eligible_employees: [
        ...mockEligibleData.eligible_employees,
        {
          id: 70,
          name: 'Reymie Gonzaga',
          department: 'Service',
          branch: 'Main Branch',
          position_level: 'Manager',
          role: 'Service Manager',
          technical_role: 'Service Manager',
          is_active: true,
        },
        {
          id: 71,
          name: 'Alex Lead',
          department: 'Service',
          branch: 'Main Branch',
          position_level: 'Lead',
          role: 'Team Lead',
          technical_role: 'Team Lead',
          is_active: true,
        },
      ],
    });

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Eligible Staff (1)')).toBeInTheDocument();
    });

    expect(screen.getByText('Juan Dela Cruz')).toBeInTheDocument();
    expect(screen.queryByText('Reymie Gonzaga')).not.toBeInTheDocument();
    expect(screen.queryByText('Alex Lead')).not.toBeInTheDocument();
  });

  it('previews the escalation chain for the scoped department before any employee is selected', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    const previewSpy = vi.spyOn(ticketService, 'getEscalationPreview').mockResolvedValue({
      first_level: 'team_lead',
      departments: [{
        department: 'Service',
        team_leads: [{ id: 70, name: 'Reymie Gonzaga', email: 'reymie@example.com', department: 'Service' }],
      }],
      branch_admins: [{ id: 25, name: 'Branch Admin', email: 'branchadmin@example.com', department: 'IT' }],
      has_branch_admin: true,
    });

    render(
      <AssignModal
        ticket={{ ...mockTicket, department: 'Service' }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText('Juan Dela Cruz').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByText(/Escalation Chain/i));

    expect(await screen.findByText('Reymie Gonzaga')).toBeInTheDocument();
    expect(screen.getByText('branchadmin@example.com')).toBeInTheDocument();
    expect(previewSpy).toHaveBeenCalledWith(101, undefined, { department: 'Service' });
  });

  it('lets CS escalate a Pending Assignment ticket to the team lead from AssignModal', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    vi.spyOn(ticketService, 'getEscalationPreview').mockResolvedValue({
      first_level: 'team_lead',
      departments: [{
        department: 'Service',
        team_leads: [{ id: 70, name: 'Reymie Gonzaga', email: 'reymie@example.com', department: 'Service' }],
      }],
      branch_admins: [{ id: 25, name: 'Branch Admin', email: 'branchadmin@example.com', department: 'IT' }],
      has_branch_admin: true,
    });
    const updateSpy = vi.spyOn(ticketService, 'updateTicket').mockResolvedValue({ status: 'success' });
    const noteSpy = vi.spyOn(ticketService, 'addInternalNote').mockResolvedValue({});
    const onClose = vi.fn();
    const onEscalated = vi.fn();

    render(
      <AssignModal
        ticket={{ ...mockTicket, status: 'Pending Assignment', assigned: [10], department: 'Service' }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={onClose}
        onSave={vi.fn()}
        onEscalated={onEscalated}
      />
    );

    await screen.findByTestId('assign-more-actions');
    await chooseMoreAction('assign-escalate');

    expect(await screen.findByRole('heading', { name: 'Escalate Ticket' })).toBeInTheDocument();
    expect(await screen.findByText('Reymie Gonzaga')).toBeInTheDocument();
    // CS picks who receives the escalation.
    fireEvent.click(screen.getByLabelText('Escalate to Reymie Gonzaga'));

    fireEvent.change(screen.getByLabelText(/Reason for Escalation/i), {
      target: { value: 'Assigned technician has not accepted within SLA window.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Escalation' }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({
        ticketId: 101,
        statusId: 5,
        escalation_reason: 'Assigned technician has not accepted within SLA window.',
        escalation_recipient_ids: [70],
        assignedByEmail: 'cs@sbsi.com.ph',
      });
    });
    expect(noteSpy).toHaveBeenCalled();
    await waitFor(() => expect(onEscalated).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('displays backend error inside EscalateTicketModal when escalating from AssignModal fails', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    vi.spyOn(ticketService, 'getEscalationPreview').mockResolvedValue({
      first_level: 'team_lead',
      departments: [{
        department: 'Service',
        team_leads: [{ id: 70, name: 'Reymie Gonzaga', email: 'reymie@example.com', department: 'Service' }],
      }],
      branch_admins: [],
    });
    vi.spyOn(ticketService, 'updateTicket').mockRejectedValue({
      response: { data: { message: 'Transition not allowed.' } },
    });
    const onClose = vi.fn();

    render(
      <AssignModal
        ticket={{ ...mockTicket, status: 'Pending Assignment', assigned: [10] }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={onClose}
        onSave={vi.fn()}
      />
    );

    await screen.findByTestId('assign-more-actions');
    await chooseMoreAction('assign-escalate');
    expect(await screen.findByText('Reymie Gonzaga')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Escalate to Reymie Gonzaga'));
    fireEvent.change(screen.getByLabelText(/Reason for Escalation/i), {
      target: { value: 'Needs immediate lead intervention.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Escalation' }));

    expect(await screen.findByText('Transition not allowed.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('hides Escalate in AssignModal when already escalated or locked to a manager department', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);

    const { rerender } = render(
      <AssignModal
        ticket={{ ...mockTicket, status: 'Pending Assignment', sla_breached: true }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => expect(ticketService.getEligibleEmployees).toHaveBeenCalled());
    expect(screen.queryByTestId('assign-more-actions')).not.toBeInTheDocument();
    expect(screen.getByTestId('assign-escalated-badge')).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <AssignModal
          ticket={{ ...mockTicket, status: 'Pending Assignment' }}
          employees={[]}
          departments={mockDepartments}
          priorityOptions={mockPriorityOptions}
          onClose={vi.fn()}
          onSave={vi.fn()}
          lockedDepartment="Service"
        />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('assign-more-actions')).not.toBeInTheDocument();
  });

  it('reflects equipment category in TicketSummary and dynamic categories in AssignModal', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    vi.spyOn(ticketService, 'getTicketFormOptions').mockResolvedValue({
      problem_categories: [
        { problem_category_ID: 1, category_name: 'Service' },
        { problem_category_ID: 2, category_name: 'IT' },
        { problem_category_ID: 7, category_name: 'Hiloo' },
      ],
      ticket_priorities: [],
    });
    vi.spyOn(ticketService, 'getInternalNotes').mockResolvedValue([]);

    render(
      <TicketSummary
        ticket={{ ...mockTicket, equipment: 'Analyzer - SN-1', equipment_category: 'Hiloo' }}
        employees={[]}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Equipment Category')).toBeInTheDocument();
    expect(screen.getByText('Hiloo')).toBeInTheDocument();

    render(
      <AssignModal
        ticket={{ ...mockTicket, equipment_category: 'Hiloo' }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Hiloo' })).toBeInTheDocument();
    });
    expect(screen.getByText('Hiloo', { selector: 'strong' })).toBeInTheDocument();
  });

  it('allows CS to clear Department Scoping after first pick and add an employee from another department', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ...mockEligibleData,
      eligible_count: 2,
      eligible_employees: [
        ...mockEligibleData.eligible_employees,
        {
          id: 22,
          name: 'Maria Santos',
          department: 'IT',
          branch: 'Main Branch',
          position_level: 'Senior',
          technical_role: 'Network Engineer',
          availability: 'Available',
          status: 'active',
        },
      ],
    });
    const onSave = vi.fn().mockResolvedValue(true);

    render(
      <AssignModal
        ticket={mockTicket}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={onSave}
      />
    );

    await screen.findByText('Juan Dela Cruz');
    expect(screen.getByText('Maria Santos')).toBeInTheDocument();

    // Selecting first employee (Service) auto-scopes and informs CS how to include other departments.
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(screen.getByText(/Change Department Scoping above to include other departments/i)).toBeInTheDocument();
    expect(screen.queryByText('Maria Santos')).not.toBeInTheDocument();

    // Clearing Department Scoping reveals IT staff and keeps the filter open when picking Maria Santos.
    fireEvent.change(screen.getByDisplayValue('Service'), { target: { value: '' } });
    expect(screen.getByText('Maria Santos')).toBeInTheDocument();

    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[1]);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(screen.getAllByText('Juan Dela Cruz').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Maria Santos').length).toBeGreaterThan(0);
  });

  it('opens AssignModal on All eligible departments when ticket already spans multiple departments', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue({
      ...mockEligibleData,
      eligible_count: 2,
      eligible_employees: [
        ...mockEligibleData.eligible_employees,
        {
          id: 22,
          name: 'Maria Santos',
          department: 'IT',
          branch: 'Main Branch',
          position_level: 'Senior',
          technical_role: 'Network Engineer',
          availability: 'Available',
          status: 'active',
        },
      ],
    });

    render(
      <AssignModal
        ticket={{
          ...mockTicket,
          status: 'Pending Assignment',
          department: 'Service',
          departments: ['Service', 'IT'],
          assigned: [10, 22],
        }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await screen.findAllByText('Juan Dela Cruz');
    expect(screen.getAllByText('Maria Santos').length).toBeGreaterThan(0);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('warns in Department mode when the ticket already has assigned staff', async () => {
    vi.spyOn(ticketService, 'getEligibleEmployees').mockResolvedValue(mockEligibleData);
    vi.spyOn(ticketService, 'getAssignableDepartments').mockResolvedValue([
      { id: 1, name: 'IT', code: 'IT', manager_count: 1, routable: true },
      { id: 2, name: 'Service', code: 'SVC', manager_count: 1, routable: true },
    ]);

    render(
      <AssignModal
        ticket={{ ...mockTicket, status: 'Pending Assignment', assigned: [10], department: 'Service' }}
        employees={[]}
        departments={mockDepartments}
        priorityOptions={mockPriorityOptions}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />
    );

    await screen.findByTestId('assign-mode-toggle');
    fireEvent.click(screen.getByRole('radio', { name: 'Department' }));

    expect(await screen.findByTestId('department-route-unassign-notice')).toHaveTextContent(
      /Routing to a department will unassign currently assigned staff/i
    );
  });

  it('renders all assigned department badges in TicketSummary when assignees span multiple departments', async () => {
    vi.spyOn(ticketService, 'getInternalNotes').mockResolvedValue([]);

    render(
      <TicketSummary
        ticket={{
          ...mockTicket,
          status: 'Pending Assignment',
          department: 'Service',
          departments: ['Service', 'IT'],
          assigned_employees: [
            { id: 10, name: 'Juan Dela Cruz', department: 'Service', assignment_status: 'assigned' },
            { id: 22, name: 'Maria Santos', department: 'IT', assignment_status: 'assigned' },
          ],
        }}
        employees={[]}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Service Dept')).toBeInTheDocument();
    expect(screen.getByText('IT Dept')).toBeInTheDocument();
    expect(screen.getByText('Service, IT')).toBeInTheDocument();
  });
});
