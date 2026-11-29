import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

vi.mock('react-router-dom', () => ({
  useParams: vi.fn(() => ({ subtab: 'number-format' })),
  useNavigate: vi.fn(() => vi.fn()),
  useLocation: vi.fn(() => ({ pathname: '/ticketing/superadmin/config/number-format' })),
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
  slaPolicies: [],
  priorities: ['Critical', 'High', 'Medium', 'Low'],
});

vi.mock('@/services/ticketService', () => ({
  getSuperAdminConfig: vi.fn(() => Promise.resolve({ equipment: [], ticket_categories: [], priorities: [] })),
  getDepartments: vi.fn(() => Promise.resolve([{ id: 1, name: 'Service', code: 'SVC' }, { id: 9, name: 'Ops' }])),
  getSLARules: vi.fn(() => Promise.resolve([])),
  getWorkflowStatuses: vi.fn(() => Promise.resolve([])),
  getEscalationRules: vi.fn(() => Promise.resolve([])),
  getTicketFormOptions: vi.fn(() => Promise.resolve({ problem_categories: [], ticket_priorities: [] })),
  getTicketLimitConfig: vi.fn(() => Promise.resolve({})),
  getTicketNumberFormatConfig: vi.fn(() => Promise.resolve({ value: { prefix: 'TKT', includeBranchCode: true, includeDeptCode: true, dateSegment: 'none', digitLength: 4 } })),
  updateTicketNumberFormatConfig: vi.fn((p) => Promise.resolve({ value: p })),
  getTicketDefaultsConfig: vi.fn(() => Promise.resolve({})),
  getBranchPriorities: vi.fn(() => Promise.resolve({ priorities: [] })),
  getPrioritySlas: vi.fn(() => Promise.resolve({ priorities: [] })),
  savePrioritySlas: vi.fn(() => Promise.resolve({ priorities: [] })),
  getBranchCategoriesAndSla: vi.fn((branchId) => Promise.resolve(categoriesFor(branchId))),
  getBranches: vi.fn(() => Promise.resolve(BRANCHES)),
  createBranchCategory: vi.fn(() => Promise.resolve({ message: 'ok' })),
  updateBranchCategory: vi.fn(() => Promise.resolve({ message: 'ok' })),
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
}));

describe('Ticket Number Format tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('previews PREFIX-BRANCH-DEPT-SEQ from the preview only samples and has no department code input', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByText('TKT-MKT-SVC-0001')).toBeInTheDocument();
    expect(document.getElementById('dept-code-input')).toBeNull();

    fireEvent.change(screen.getByLabelText(/Sample branch/i), { target: { value: 'CEB' } });
    expect(await screen.findByText('TKT-CEB-SVC-0001')).toBeInTheDocument();

    // Departments without a code are not offered as samples.
    const deptOptions = Array.from(screen.getByLabelText(/Sample department/i).querySelectorAll('option')).map((o) => o.value);
    expect(deptOptions).toEqual(['SVC']);
  });

  it('disables a sample dropdown when its segment is off and drops the segment from the preview', async () => {
    render(<SuperAdminTicketConfig />);
    await screen.findByText('TKT-MKT-SVC-0001');

    fireEvent.click(screen.getByLabelText(/Include branch code/i));

    expect(screen.getByLabelText(/Sample branch/i)).toBeDisabled();
    expect(await screen.findByText('TKT-SVC-0001')).toBeInTheDocument();
  });
});
