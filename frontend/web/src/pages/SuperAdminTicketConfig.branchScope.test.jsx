import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import SuperAdminTicketConfig from './SuperAdminTicketConfig';
import * as ticketService from '@/services/ticketService';

// A live BranchContext stand in: the config page must never write to it.
const branchContext = {
  selectedBranchId: 'all',
  selectedBranch: null,
  branches: [],
  loading: false,
  setSelectedBranchId: vi.fn(),
  selectBranch: vi.fn(),
};
vi.mock('@/context/BranchContext', () => ({
  useBranch: vi.fn(() => branchContext),
  BranchProvider: ({ children }) => children,
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({ user: { emp_id: 1, name: 'Super Admin', role: 'superadmin', department: 'IT' } })),
}));

vi.mock('@/services/echo', () => ({
  default: {
    channel: vi.fn(() => ({ listen: vi.fn(), stopListening: vi.fn() })),
    private: vi.fn(() => ({ listen: vi.fn(), stopListening: vi.fn() })),
  },
}));

const route = vi.hoisted(() => ({ subtab: 'branch-sla', navigate: vi.fn() }));
vi.mock('react-router-dom', () => ({
  useParams: vi.fn(() => ({ subtab: route.subtab })),
  useNavigate: vi.fn(() => route.navigate),
  useLocation: vi.fn(() => ({ pathname: `/ticketing/superadmin/config/${route.subtab}` })),
}));

const BRANCHES = [
  { id: 'sbsi-makati', name: 'SBSI Makati', code: 'MKT' },
  { id: 'sbsi-cebu', name: 'SBSI Cebu', code: 'CEB' },
];

const categoriesFor = (branchId) => ({
  branch: { id: branchId, name: branchId, code: 'X' },
  categories: [
    {
      id: 10, name: 'Service', branchIds: [], visibleIn: [], visibleInLabel: 'All branches',
      isSystemDefault: true, isActive: true, ticketCount: 4,
    },
    {
      id: 11, name: 'Makati Network', branchIds: ['sbsi-makati'], visibleIn: ['SBSI Makati'], visibleInLabel: 'SBSI Makati',
      isSystemDefault: false, isActive: false, ticketCount: 2,
    },
  ],
  slaPolicies: [
    {
      id: null, key: 'sla-10-high', branchId, categoryId: 10, categoryName: 'Service', priority: 'High',
      isOverride: false, resolutionTimeLimit: 480, responseTimeLimit: 30, systemDefaultResolution: 480, systemDefaultResponse: 30,
    },
  ],
  priorities: ['Critical', 'High', 'Medium', 'Low'],
});

vi.mock('@/services/ticketService', () => ({
  getSuperAdminConfig: vi.fn(() => Promise.resolve({
    equipment: [],
    priorities: [],
    ticket_categories: [
      { id: 10, name: 'Service', is_active: 1, is_system_default: 1, branch_ids: [], ticket_count: 4 },
      { id: 11, name: 'Makati Network', is_active: 0, is_system_default: 0, branch_ids: ['sbsi-makati'], ticket_count: 2 },
      { id: 12, name: 'Cebu Imaging', is_active: 1, is_system_default: 0, branch_ids: ['sbsi-cebu'], ticket_count: 0 },
    ],
  })),
  updateSuperAdminTicketCategory: vi.fn(() => Promise.resolve({})),
  getDepartments: vi.fn(() => Promise.resolve([])),
  getSLARules: vi.fn(() => Promise.resolve([])),
  getWorkflowStatuses: vi.fn(() => Promise.resolve([])),
  getTicketFormOptions: vi.fn(() => Promise.resolve({ problem_categories: [], ticket_priorities: [] })),
  getTicketLimitConfig: vi.fn(() => Promise.resolve({})),
  getTicketNumberFormatConfig: vi.fn(() => Promise.resolve({})),
  getTicketDefaultsConfig: vi.fn(() => Promise.resolve({})),
  getBranchPriorities: vi.fn(() => Promise.resolve({ priorities: [] })),
  getPrioritySlas: vi.fn(() => Promise.resolve({ priorities: [] })),
  savePrioritySlas: vi.fn(() => Promise.resolve({ priorities: [] })),
  getBranchCategoriesAndSla: vi.fn((branchId) => Promise.resolve(categoriesFor(branchId))),
  getBranches: vi.fn(() => Promise.resolve(BRANCHES)),
}));

vi.mock('@/services/configurationService', () => ({
  getMessagingConfiguration: vi.fn(() => Promise.resolve({})),
  updateMessagingConfiguration: vi.fn(),
  resetMessagingConfiguration: vi.fn(),
  getEmailConfiguration: vi.fn(() => Promise.resolve({})),
  getEmailTemplates: vi.fn(() => Promise.resolve([])),
  getNotificationChannels: vi.fn(() => Promise.resolve({})),
  getFeedbackQuestions: vi.fn(() => Promise.resolve([])),
  getFeedbackFormStatus: vi.fn(() => Promise.resolve({})),
  getCategoryFeedbackToggles: vi.fn(() => Promise.resolve({})),
  getCachedWindowConfiguration: vi.fn(() => ({})),
  getWindowConfiguration: vi.fn(() => Promise.resolve({})),
  getNotificationRouting: vi.fn(() => Promise.resolve({})),
  getTransitionRulesConfig: vi.fn(() => Promise.resolve({})),
  getBusinessHoursConfig: vi.fn(() => Promise.resolve({ enabled: true, timezone: 'Asia/Manila', startTime: '08:00', endTime: '17:00', workingDays: [1, 2, 3, 4, 5] })),
  updateBusinessHoursConfig: vi.fn((p) => Promise.resolve(p)),
  getFileLimitsConfig: vi.fn(() => Promise.resolve({})),
  getEscalationStepUpConfig: vi.fn(() => Promise.resolve({
    enabled: true, reminder_percent: 75, priorities: {}, fallback: { minutes: 480, clock: 'business' }, branches: [],
  })),
  saveEscalationStepUpConfig: vi.fn((p) => Promise.resolve(p)),
  resetEscalationStepUpConfig: vi.fn(),
}));

describe('Branch SLAs tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    route.subtab = 'branch-sla';
  });

  it('starts at the first active branch and switching never touches BranchContext', async () => {
    render(<SuperAdminTicketConfig />);

    const select = await screen.findByTestId('branch-sla-branch-select');
    await waitFor(() => expect(select.value).toBe('sbsi-makati'));
    await waitFor(() => expect(ticketService.getBranchCategoriesAndSla).toHaveBeenCalledWith('sbsi-makati'));
    expect(ticketService.getBranchCategoriesAndSla).not.toHaveBeenCalledWith('system');

    fireEvent.change(select, { target: { value: 'sbsi-cebu' } });

    await waitFor(() => expect(ticketService.getBranchCategoriesAndSla).toHaveBeenCalledWith('sbsi-cebu'));
    expect(branchContext.setSelectedBranchId).not.toHaveBeenCalled();
    expect(branchContext.selectBranch).not.toHaveBeenCalled();
    expect(branchContext.selectedBranchId).toBe('all');
  });

  it('expands one chevron section at a time from category policies to priority overrides to escalation', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByText(/1\. Category × Priority SLA Policies/)).toBeInTheDocument();
    expect(screen.getByTestId('sla-precedence-note')).toHaveTextContent('The first match applies');
    expect(screen.queryByRole('button', { name: /Add Category/i })).not.toBeInTheDocument();

    const header = (testId) => within(screen.getByTestId(testId)).getAllByRole('button')[0];
    expect(header('config-section-category')).toHaveAttribute('aria-expanded', 'true');
    expect(header('config-section-priority')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/2\. Priority SLA Overrides/)).not.toBeInTheDocument();

    fireEvent.click(header('config-section-priority'));
    expect(await screen.findByText(/2\. Priority SLA Overrides/)).toBeInTheDocument();
    expect(screen.queryByText(/1\. Category × Priority SLA Policies/)).not.toBeInTheDocument();

    fireEvent.click(header('config-section-escalation'));
    expect(await screen.findByText(/3\. Escalation Step-Up/)).toBeInTheDocument();
    expect(screen.getByText(/follows the system-wide step-up windows/)).toBeInTheDocument();

    // Clicking the open header collapses it.
    fireEvent.click(header('config-section-escalation'));
    expect(screen.queryByText(/3\. Escalation Step-Up/)).not.toBeInTheDocument();
    expect(header('config-section-escalation')).toHaveAttribute('aria-expanded', 'false');

    // Back to the first section so later tests start from it.
    fireEvent.click(header('config-section-category'));
  });

  it.each(['branch-config', 'branch-priority'])('opens for the old %s link', async (oldLink) => {
    route.subtab = oldLink;
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByTestId('branch-sla-branch-select')).toBeInTheDocument();
    expect(route.navigate).toHaveBeenCalledWith('/superadmin/config/branch-sla', { replace: true });
  });
});

describe('Ticket Categories tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    route.subtab = 'ticket-categories';
  });

  it('shows status and ticket count, and filters by branch', async () => {
    render(<SuperAdminTicketConfig />);

    const table = await screen.findByTestId('ticket-category-table');
    await waitFor(() => expect(table).toHaveTextContent('Makati Network'));
    expect(table).toHaveTextContent('Inactive');
    expect(table).toHaveTextContent('Tickets (All Branches)');

    await screen.findByRole('option', { name: 'SBSI Cebu' });
    fireEvent.change(screen.getByTestId('ticket-category-branch-filter'), { target: { value: 'sbsi-cebu' } });

    expect(table).toHaveTextContent('Cebu Imaging');
    expect(table).toHaveTextContent('Service');
    expect(table).not.toHaveTextContent('Makati Network');
  });

  it('activates an inactive category from the row menu', async () => {
    render(<SuperAdminTicketConfig />);

    const row = (await screen.findByText('Makati Network')).closest('tr');
    // The row menu is a Radix dropdown: it opens on pointer down and its entries are menu items.
    fireEvent.pointerDown(within(row).getByRole('button', { name: 'Actions' }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Activate' }));

    await waitFor(() => expect(ticketService.updateSuperAdminTicketCategory).toHaveBeenCalledWith(11, {
      name: 'Makati Network',
      is_active: true,
    }));
  });

  it('opens for the old branch-categories link', async () => {
    route.subtab = 'branch-categories';
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByTestId('ticket-category-table')).toBeInTheDocument();
  });
});
