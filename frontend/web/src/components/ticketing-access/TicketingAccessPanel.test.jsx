import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getTicketingDepartments: vi.fn(),
  saveTicketingDepartments: vi.fn(),
  getTicketingEmployees: vi.fn(),
  setTicketingEmployee: vi.fn(),
  bulkDesignateTicketingEmployees: vi.fn(),
  updateDepartment: vi.fn(),
}));
vi.mock('@/services/ticketService', () => svc);

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/context/ToastContext', () => ({ useToast: () => toast }));

import TicketingAccessPanel from './TicketingAccessPanel';

const sampleDepartments = [
  {
    department_name: 'Customer Service',
    is_enabled: true,
    active_staff_count: 4,
    designated_count: 4,
    manager_count: 1,
    department_id: 1,
    code: 'CS',
  },
  {
    department_name: 'Finance',
    is_enabled: false,
    active_staff_count: 4,
    designated_count: 0,
    manager_count: 2,
    department_id: null,
    code: null,
  },
  {
    department_name: 'IT',
    is_enabled: true,
    active_staff_count: 3,
    designated_count: 3,
    manager_count: 1,
    department_id: 2,
    code: 'IT',
  },
  {
    department_name: 'IT Department',
    is_enabled: true,
    active_staff_count: 2,
    designated_count: 1,
    manager_count: 0,
    department_id: 3,
    code: 'ID',
  },
];

const sampleEmployees = [
  {
    emp_id: 10,
    name: 'Alex Reyes',
    email: 'alex@sbsi.com',
    department: 'IT',
    branch: 'SBSI Makati Branch',
    ticketing_role: 'Technician',
    designation_status: 'designated',
    is_ticketing_employee: true,
  },
  {
    emp_id: 11,
    name: 'Jamie Cruz',
    email: 'jamie@sbsi.com',
    department: 'IT Department',
    branch: 'SBSI Makati Branch',
    ticketing_role: 'Technician',
    designation_status: 'pending',
    is_ticketing_employee: false,
  },
];

describe('TicketingAccessPanel clarity and navigation', () => {
  beforeEach(() => {
    Object.values(svc).forEach((fn) => fn.mockReset());
    toast.success.mockReset();
    toast.error.mockReset();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    svc.getTicketingDepartments.mockResolvedValue(sampleDepartments);
    svc.getTicketingEmployees.mockResolvedValue({
      data: sampleEmployees,
      total: 2,
      last_page: 1,
      pending_count: 1,
    });
  });

  it('shows allowed departments, inline no-team-lead note, and compact other departments without KPI cards', async () => {
    render(<TicketingAccessPanel isSuperAdmin />);

    expect(await screen.findByRole('heading', { name: 'Allowed Departments' })).toBeInTheDocument();
    const itDeptRow = screen.getByTestId('department-row-IT Department');
    expect(within(itDeptRow).getByText('No Team Lead')).toBeInTheDocument();
    expect(within(itDeptRow).getByText(/cannot route to the whole department/i)).toBeInTheDocument();

    expect(screen.getByText('Other Departments (1)')).toBeInTheDocument();
    expect(screen.getByTestId('department-row-Finance')).toBeInTheDocument();
    expect(screen.queryByText(/CS can assign to these/i)).not.toBeInTheDocument();
  });

  it('filters employees when clicking View staff on an allowed department row', async () => {
    render(<TicketingAccessPanel isSuperAdmin />);

    const itRow = await screen.findByTestId('department-row-IT');
    fireEvent.click(within(itRow).getByRole('button', { name: /view staff/i }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Department' })).toHaveValue('IT');
    });
    expect(screen.getByRole('button', { name: 'Add Everyone in IT' })).toBeEnabled();
    expect(svc.getTicketingEmployees).toHaveBeenLastCalledWith(
      expect.objectContaining({ department: 'IT', status: '', page: 1 })
    );
  });

  it('filters employees via quick department pills and Not Yet Designated badge', async () => {
    render(<TicketingAccessPanel isSuperAdmin />);

    const pillGroup = await screen.findByRole('group', { name: /filter by allowed department/i });
    fireEvent.click(within(pillGroup).getByRole('button', { name: /Customer Service/i }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Department' })).toHaveValue('Customer Service');
    });

    fireEvent.click(screen.getByRole('button', { name: /1 Not Yet Designated/i }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('pending');
    });
  });

  it('keeps disabled departments collapsed by default for branch admins', async () => {
    render(<TicketingAccessPanel isSuperAdmin={false} />);

    expect(await screen.findByTestId('department-row-IT')).toBeInTheDocument();
    expect(screen.queryByTestId('department-row-Finance')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /show 1 other department/i }));
    expect(screen.getByTestId('department-row-Finance')).toBeInTheDocument();
  });
});
