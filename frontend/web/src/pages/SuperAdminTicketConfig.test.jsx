import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SuperAdminTicketConfig from './SuperAdminTicketConfig';
import * as configurationService from '@/services/configurationService';
import * as ticketService from '@/services/ticketService';

// Mock AuthContext
vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: {
      emp_id: 1,
      name: 'Super Admin',
      role: 'superadmin',
      department: 'IT',
    },
  })),
}));

// Mock BranchContext
vi.mock('@/context/BranchContext', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useBranch: vi.fn(() => ({
      selectedBranchId: 1,
      selectedBranch: { id: 1, name: 'Main Branch' },
      branches: [{ id: 1, name: 'Main Branch' }],
      loading: false,
      setSelectedBranchId: vi.fn(),
    })),
  };
});

// Mock react-router-dom with active 'messaging' tab
vi.mock('@/services/echo', () => ({
  default: {
    channel: vi.fn(() => ({
      listen: vi.fn(),
      stopListening: vi.fn(),
    })),
    private: vi.fn(() => ({
      listen: vi.fn(),
      stopListening: vi.fn(),
    })),
  },
}));

vi.mock('react-router-dom', () => ({
  useParams: vi.fn(() => ({ subtab: 'messaging' })),
  useNavigate: vi.fn(() => vi.fn()),
  useLocation: vi.fn(() => ({ pathname: '/ticketing/superadmin/config/messaging' })),
}));

// Mock ticketService
vi.mock('@/services/ticketService', () => ({
  getSuperAdminConfig: vi.fn(() => Promise.resolve({ categories: [], priorities: [] })),
  createSuperAdminPriority: vi.fn(() => Promise.resolve({ id: 5 })),
  updateSuperAdminPriority: vi.fn(() => Promise.resolve({})),
  deleteSuperAdminPriority: vi.fn(() => Promise.resolve({})),
  getDepartments: vi.fn(() => Promise.resolve([])),
  getSLARules: vi.fn(() => Promise.resolve([])),
  getWorkflowStatuses: vi.fn(() => Promise.resolve([])),
  getTicketFormOptions: vi.fn(() => Promise.resolve({ problem_categories: [], ticket_priorities: [] })),
  getTicketLimitConfig: vi.fn(() => Promise.resolve({})),
  getTicketNumberFormatConfig: vi.fn(() => Promise.resolve({})),
  getTicketDefaultsConfig: vi.fn(() => Promise.resolve({})),
  getBranchPriorities: vi.fn(() => Promise.resolve([])),
  getPrioritySlas: vi.fn(() => Promise.resolve({ priorities: [] })),
  savePrioritySlas: vi.fn(() => Promise.resolve({ priorities: [] })),
  getBranchCategoriesAndSla: vi.fn(() => Promise.resolve([])),
  getBranches: vi.fn(() => Promise.resolve([{ id: 'sbsi-makati', name: 'SBSI Makati', code: 'MKT' }])),
  saveDepartmentSLARules: vi.fn(() => Promise.resolve({})),
  recalculateOpenTicketSlas: vi.fn(() => Promise.resolve({ message: 'Recalculated SLA deadlines for 3 open ticket(s).', recalculated: 3 })),
  getTicketingDepartments: vi.fn(() => Promise.resolve([])),
  saveTicketingDepartments: vi.fn(() => Promise.resolve([])),
  getTicketingEmployees: vi.fn(() => Promise.resolve({ data: [], total: 0, last_page: 1, pending_count: 0 })),
  setTicketingEmployee: vi.fn(() => Promise.resolve({})),
  bulkDesignateTicketingEmployees: vi.fn(() => Promise.resolve({ designated_count: 0 })),
  updateDepartment: vi.fn(() => Promise.resolve({})),
}));

// Mock configurationService
vi.mock('@/services/configurationService', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    DEFAULT_PH_HOLIDAYS: actual.DEFAULT_PH_HOLIDAYS,
    getMessagingConfiguration: vi.fn(),
    updateMessagingConfiguration: vi.fn(),
    resetMessagingConfiguration: vi.fn(),
    getEmailConfiguration: vi.fn(() => Promise.resolve({})),
    getEmailTemplates: vi.fn(() => Promise.resolve([])),
    getNotificationChannels: vi.fn(() => Promise.resolve({})),
    updateNotificationChannels: vi.fn((p) => Promise.resolve({ channels: p })),
    resetNotificationChannels: vi.fn(() => Promise.resolve({})),
    getFeedbackQuestions: vi.fn(() => Promise.resolve([])),
    getFeedbackFormStatus: vi.fn(() => Promise.resolve({})),
    getCategoryFeedbackToggles: vi.fn(() => Promise.resolve({})),
    getCachedWindowConfiguration: vi.fn(() => ({})),
    getWindowConfiguration: vi.fn(() => Promise.resolve({})),
    getNotificationRouting: vi.fn(() => Promise.resolve({})),
    updateNotificationRouting: vi.fn((p) => Promise.resolve({ value: p })),
    resetNotificationRouting: vi.fn(() => Promise.resolve({})),
    getTransitionRulesConfig: vi.fn(() => Promise.resolve({})),
    getBusinessHoursConfig: vi.fn(() => Promise.resolve({ enabled: true, timezone: 'Asia/Manila', startTime: '08:00', endTime: '17:00', workingDays: [1, 2, 3, 4, 5] })),
    updateBusinessHoursConfig: vi.fn((p) => Promise.resolve(p)),
    getFileLimitsConfig: vi.fn(() => Promise.resolve({})),
  };
});

describe('SuperAdminTicketConfig Messaging Configuration Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mockMessagingConfig = {
    default_participants: 'customer_cs',
    allow_delegated_employee: true,
    allow_full_history: true,
    notify_on_employee_join: true,
    internal: {
      mode: 'requestor_cs_delegated',
      allow_direct_assigned: true,
      allow_full_history: true,
      notify_on_activity: true,
    },
  };

  it('renders both External Customer Tickets and Internal Employee Tickets side-by-side without subtabs', async () => {
    configurationService.getMessagingConfiguration.mockResolvedValueOnce(mockMessagingConfig);

    render(<SuperAdminTicketConfig />);

    expect(await screen.findByText('Ticket Messaging Configuration')).toBeInTheDocument();
    expect(screen.getByText('Policy Active')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'External Customer Tickets' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Internal Employee Tickets' })).toBeInTheDocument();
    expect(screen.getAllByText('CS & Requester Only')).toHaveLength(2);
    expect(screen.getAllByText('CS, Assigned Employee & Requester')).toHaveLength(2);
  });

  it('allows switching both external and internal participation modes, shows unsaved badge, and saves', async () => {
    configurationService.getMessagingConfiguration.mockResolvedValueOnce(mockMessagingConfig);
    configurationService.updateMessagingConfiguration.mockResolvedValueOnce({
      ...mockMessagingConfig,
      allow_delegated_employee: false,
      internal: {
        ...mockMessagingConfig.internal,
        mode: 'requestor_cs_only',
        allow_direct_assigned: false,
      },
    });

    render(<SuperAdminTicketConfig />);

    await screen.findByText('Ticket Messaging Configuration');

    // Switch External to CS & Requester Only
    fireEvent.click(screen.getByDisplayValue('cs_requester'));
    // Switch Internal to CS & Requester Only
    fireEvent.click(screen.getByDisplayValue('requestor_cs_only'));

    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));

    await waitFor(() => {
      expect(configurationService.updateMessagingConfiguration).toHaveBeenCalledWith(
        expect.objectContaining({
          allow_delegated_employee: false,
          internal: expect.objectContaining({
            mode: 'requestor_cs_only',
            allow_direct_assigned: false,
          }),
        })
      );
    });

    expect(await screen.findByText('Policy Active')).toBeInTheDocument();
  });

  it('resets messaging settings back to system defaults', async () => {
    configurationService.getMessagingConfiguration.mockResolvedValueOnce({
      ...mockMessagingConfig,
      allow_delegated_employee: false,
      internal: { ...mockMessagingConfig.internal, mode: 'requestor_cs_only' },
    });
    configurationService.resetMessagingConfiguration.mockResolvedValueOnce({
      data: mockMessagingConfig,
    });

    render(<SuperAdminTicketConfig />);

    await screen.findByText('Ticket Messaging Configuration');

    fireEvent.click(screen.getByRole('button', { name: /Reset to Defaults/i }));

    await waitFor(() => {
      expect(configurationService.resetMessagingConfiguration).toHaveBeenCalled();
    });

    expect(screen.getByDisplayValue('cs_employee_requester')).toBeChecked();
    expect(screen.getByDisplayValue('requestor_cs_delegated')).toBeChecked();
  });
});

describe('SuperAdminTicketConfig - SLA business hours', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'sla' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/sla' });
    ticketService.getDepartments.mockResolvedValue({ departments: [{ id: 1, name: 'Service' }] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [],
      priorities: [{ id: 1, name: 'Low' }, { id: 2, name: 'Medium' }, { id: 3, name: 'High' }],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
    configurationService.updateMessagingConfiguration?.mockResolvedValue?.({});
    configurationService.resetMessagingConfiguration?.mockResolvedValue?.({});
  });

  it('lists only the database priorities and no hardcoded Critical', async () => {
    render(<SuperAdminTicketConfig />);
    expect(await screen.findByText('Business Hours')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('High:')).toBeInTheDocument());
    expect(screen.queryByText('Critical:')).not.toBeInTheDocument();
  });

  it('defaults business hours timezone to Asia/Manila when backend returns no timezone', async () => {
    configurationService.getBusinessHoursConfig.mockResolvedValueOnce({});
    render(<SuperAdminTicketConfig />);
    expect(await screen.findByLabelText('Timezone')).toHaveValue('Asia/Manila');
  });

  it('lists one timezone per clock and keeps a saved zone outside the short list', async () => {
    configurationService.getBusinessHoursConfig.mockResolvedValueOnce({ enabled: true, timezone: 'Pacific/Kiritimati', startTime: '09:00', endTime: '17:00', workingDays: [1, 2, 3, 4, 5] });
    render(<SuperAdminTicketConfig />);

    const select = await screen.findByLabelText('Timezone');
    const options = Array.from(select.querySelectorAll('option'));
    expect(options.length).toBeLessThan(40);
    expect(options.find((o) => o.value === 'Asia/Manila')).toHaveTextContent('(UTC+08:00) Manila, Singapore');
    expect(options.some((o) => o.value === 'Asia/Singapore')).toBe(false);
    expect(select).toHaveValue('Pacific/Kiritimati');
  });

  it('confirms before saving business hours, then saves them', async () => {
    render(<SuperAdminTicketConfig />);
    const start = await screen.findByLabelText('Start Time');
    fireEvent.change(start, { target: { value: '09:00' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Business Hours/i }));

    expect(await screen.findByText('Update Business Hours?')).toBeInTheDocument();
    const confirmButtons = screen.getAllByRole('button', { name: /Save Business Hours/i });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(configurationService.updateBusinessHoursConfig).toHaveBeenCalledWith(
      expect.objectContaining({ startTime: '09:00', timezone: 'Asia/Manila', workingDays: [1, 2, 3, 4, 5] })
    ));
    // Saving business hours also moves existing open tickets onto the new hours.
    await waitFor(() => expect(ticketService.recalculateOpenTicketSlas).toHaveBeenCalledTimes(1));
  });

  it('warns when business hours use a timezone other than the local one and offers a fix', async () => {
    configurationService.getBusinessHoursConfig.mockResolvedValueOnce({ enabled: true, timezone: 'Pacific/Kiritimati', startTime: '09:00', endTime: '17:00', workingDays: [1, 2, 3, 4, 5] });
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    render(<SuperAdminTicketConfig />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/not your local time/);
    fireEvent.click(screen.getByRole('button', { name: `Use ${localTz}` }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Timezone')).toHaveValue(localTz);
  });

  it('loads default PH holidays and adds a custom holiday before saving business hours', async () => {
    render(<SuperAdminTicketConfig />);
    await screen.findByText('Holiday Calendar (SLA Exclusions)');

    fireEvent.click(screen.getByRole('button', { name: /Load Default Holidays \(PH\)/i }));
    expect(screen.getByText('Christmas Day')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-07-15' } });
    fireEvent.change(screen.getByLabelText('Holiday Name'), { target: { value: 'Company Day' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Holiday/i }));
    expect(screen.getByText('Company Day')).toBeInTheDocument();
  });

  it('recalculates open ticket deadlines after confirmation', async () => {
    render(<SuperAdminTicketConfig />);
    fireEvent.click(await screen.findByRole('button', { name: /Recalculate Open Tickets/i }));
    expect(await screen.findByText('Recalculate Open Ticket Deadlines?')).toBeInTheDocument();
    expect(ticketService.recalculateOpenTicketSlas).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Recalculate' }));
    await waitFor(() => expect(ticketService.recalculateOpenTicketSlas).toHaveBeenCalledTimes(1));
  });

  it('warns that SLA limits count only during working hours before saving department rules', async () => {
    render(<SuperAdminTicketConfig />);
    fireEvent.click(await screen.findByText('Service'));

    for (const name of ['High', 'Medium', 'Low']) {
      fireEvent.change(await screen.findByLabelText(`${name} response limit`), { target: { value: '30' } });
      fireEvent.change(screen.getByLabelText(`${name} resolution limit`), { target: { value: '4' } });
      fireEvent.change(screen.getByLabelText(`${name} resolution limit unit`), { target: { value: 'hours' } });
    }

    fireEvent.click(screen.getAllByRole('button', { name: /Save SLA Rules for Service/i })[0]);

    expect(await screen.findByText('Save SLA Rules?')).toBeInTheDocument();
    expect(screen.getByText(/only count during working hours: 08:00 to 17:00 \(Asia\/Manila\)/)).toBeInTheDocument();
    expect(ticketService.saveDepartmentSLARules).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save SLA Rules' }));
    await waitFor(() => expect(ticketService.saveDepartmentSLARules).toHaveBeenCalledWith(1, expect.arrayContaining([
      { priority: 'High', response_time_limit: 30, resolution_time_limit: 240 },
    ])));
  });
});

describe('SuperAdminTicketConfig - Ticket Defaults tab', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'defaults' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/defaults' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [],
      priorities: [
        { id: 1, name: 'Low' },
        { id: 2, name: 'Medium' },
        { id: 3, name: 'High' },
      ],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    ticketService.getTicketFormOptions.mockResolvedValue({
      problem_categories: [],
      ticket_priorities: [],
      slas: [
        { sla_ID: 1, sla_name: 'Standard SLA', response_time_minutes: 240, resolution_time_minutes: 1440 },
        { sla_ID: 2, sla_name: 'Critical SLA', response_time_minutes: 30, resolution_time_minutes: 240 },
      ],
    });
    ticketService.getTicketDefaultsConfig.mockResolvedValue({
      status: 'Open',
      priority: 'Low',
      slaPolicy: 'Standard SLA',
    });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
  });

  it('shows only the two configurable default cards and notes Open status in the notice', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByRole('heading', { name: 'Ticket Defaults' })).toBeInTheDocument();
    expect(screen.getByText('Default Priority')).toBeInTheDocument();
    expect(screen.getByText('Default SLA Policy')).toBeInTheDocument();
    expect(screen.getByText(/All newly created tickets start in/i)).toHaveTextContent(/Open/);

    expect(screen.queryByText('Default Status')).not.toBeInTheDocument();
    expect(screen.queryByText('Active Defaults Snapshot')).not.toBeInTheDocument();
  });
});

describe('SuperAdminTicketConfig - Notification Recipients tab', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'recipients' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/recipients' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [],
      priorities: [],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
    configurationService.getNotificationRouting.mockResolvedValue({
      value: {
        new_ticket: ['role_cs'],
        new_message: ['assigned_employee'],
        overdue_ticket: ['role_admin'],
      },
    });
  });

  it('places Reset to Defaults and Save Recipients in the top-right header row above the routing list', async () => {
    render(<SuperAdminTicketConfig />);

    const heading = await screen.findByRole('heading', { name: 'Notification Recipient Routing' });
    const saveBtn = screen.getByRole('button', { name: /Save Recipients/i });
    const resetBtn = screen.getByRole('button', { name: /Reset to Defaults/i });

    const headerRow = heading.closest('.justify-between');
    expect(headerRow).not.toBeNull();
    expect(headerRow).toContainElement(saveBtn);
    expect(headerRow).toContainElement(resetBtn);

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(configurationService.updateNotificationRouting).toHaveBeenCalledWith({
        new_ticket: ['role_cs'],
        new_message: ['assigned_employee'],
        overdue_ticket: ['role_admin'],
      });
    });
  });
});

describe('SuperAdminTicketConfig - Notification Channels tab', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'channels' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/channels' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [],
      priorities: [],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
    configurationService.getNotificationChannels.mockResolvedValue({
      channels: [
        { alert_key: 'new_ticket', channel: 'both' },
        { alert_key: 'new_message', channel: 'in_app' },
        { alert_key: 'reassignment', channel: 'both' },
        { alert_key: 'overdue_ticket', channel: 'both' },
        { alert_key: 'system_alert', channel: 'both' },
      ],
    });
  });

  it('places Reset to Defaults and Save Configuration in the top-right header row above the channel list', async () => {
    render(<SuperAdminTicketConfig />);

    const heading = await screen.findByRole('heading', { name: 'Notification Channel Configuration' });
    const saveBtn = screen.getByRole('button', { name: /Save Configuration/i });
    const resetBtn = screen.getByRole('button', { name: /Reset to Defaults/i });

    const headerRow = heading.closest('.justify-between');
    expect(headerRow).not.toBeNull();
    expect(headerRow).toContainElement(saveBtn);
    expect(headerRow).toContainElement(resetBtn);

    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(configurationService.updateNotificationChannels).toHaveBeenCalled();
    });
  });
});

describe('SuperAdminTicketConfig - Priority SLAs tab & cross-tab sync', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'priority-sla' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/priority-sla' });
    ticketService.getDepartments.mockResolvedValue({ departments: [{ id: 1, name: 'Service' }] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [],
      priorities: [
        { id: 4, name: 'Critical', color: 'bg-red-100 text-red-700', response_time_limit: 15, resolution_time_limit: 240 },
        { id: 3, name: 'High', color: 'bg-orange-100 text-orange-700', response_time_limit: 30, resolution_time_limit: 480 },
      ],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    ticketService.getPrioritySlas.mockResolvedValue({
      priorities: [
        {
          id: 4,
          name: 'Critical',
          color: 'bg-red-100 text-red-700',
          responseTimeLimit: 15,
          resolutionTimeLimit: 240,
          branchOverrideCount: 1,
          overriddenBranches: [{ id: 'sbsi-makati', name: 'SBSI Makati' }],
        },
        {
          id: 3,
          name: 'High',
          color: 'bg-orange-100 text-orange-700',
          responseTimeLimit: 30,
          resolutionTimeLimit: 480,
          branchOverrideCount: 0,
          overriddenBranches: [],
        },
      ],
    });
    ticketService.savePrioritySlas.mockResolvedValue({
      message: 'System-wide Priority SLAs saved.',
      priorities: [
        {
          id: 4,
          name: 'Critical',
          color: 'bg-red-100 text-red-700',
          responseTimeLimit: 20,
          resolutionTimeLimit: 240,
          branchOverrideCount: 1,
          overriddenBranches: [{ id: 'sbsi-makati', name: 'SBSI Makati' }],
        },
        {
          id: 3,
          name: 'High',
          color: 'bg-orange-100 text-orange-700',
          responseTimeLimit: 30,
          resolutionTimeLimit: 480,
          branchOverrideCount: 0,
          overriddenBranches: [],
        },
      ],
    });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
  });

  it('renders Priority SLAs under SLA & Escalations and saves changes while refreshing Branch SLAs', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByRole('heading', { name: 'Priority SLAs' })).toBeInTheDocument();
    expect(screen.getByText('Overridden in 1 branch')).toBeInTheDocument();
    expect(screen.getByText('Inherited by all branches')).toBeInTheDocument();

    const respInput = screen.getByLabelText('Critical system response limit');
    fireEvent.change(respInput, { target: { value: '20' } });

    const saveBtn = screen.getByRole('button', { name: /Save Priority SLAs/i });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    expect(await screen.findByText('Save System-wide Priority SLAs?')).toBeInTheDocument();
    const confirmBtns = screen.getAllByRole('button', { name: /Save Priority SLAs/i });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(ticketService.savePrioritySlas).toHaveBeenCalledWith({
        priorities: [
          { id: 4, response_time_limit: 20, resolution_time_limit: 240 },
          { id: 3, response_time_limit: 30, resolution_time_limit: 480 },
        ],
      });
    });

    await waitFor(() => {
      expect(ticketService.getBranchPriorities).toHaveBeenCalled();
      expect(ticketService.getBranchCategoriesAndSla).toHaveBeenCalled();
    });
  });

  it('validates that resolution time cannot be shorter than response time', async () => {
    render(<SuperAdminTicketConfig />);

    const respInput = await screen.findByLabelText('High system response limit');
    fireEvent.change(respInput, { target: { value: '600' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Priority SLAs/i }));

    expect(await screen.findByText('Resolution time cannot be shorter than response time.')).toBeInTheDocument();
    expect(ticketService.savePrioritySlas).not.toHaveBeenCalled();
  });
});

describe('SuperAdminTicketConfig - Brevo email delivery', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ group: 'notifications', subtab: 'email-delivery' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/email-delivery' });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
    configurationService.getEmailConfiguration.mockResolvedValue({ is_configured: false, data: null });
  });

  const openAddForm = async () => {
    render(<SuperAdminTicketConfig />);
    fireEvent.click(await screen.findByRole('button', { name: /Add Email Configuration/i }));
    expect(await screen.findByText('Add Brevo Email Configuration')).toBeInTheDocument();
  };

  it('labels the provider as Brevo API v3 and never mentions Resend', async () => {
    await openAddForm();
    expect(screen.getByText('Brevo API v3')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/^xkeysib-/)).toBeInTheDocument();
    expect(screen.getByText('Must be a verified sender in your Brevo account.')).toBeInTheDocument();
    expect(screen.queryByText(/Resend/)).not.toBeInTheDocument();
  });

  it('rejects a Brevo SMTP key with a specific message', async () => {
    await openAddForm();
    fireEvent.change(screen.getByPlaceholderText(/^xkeysib-/), { target: { value: 'xsmtpsib-abc123456789' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Configuration/i }));
    expect(await screen.findByText('This is a Brevo SMTP key. Paste an API v3 key instead.')).toBeInTheDocument();
  });

  it('rejects an old Resend style key', async () => {
    await openAddForm();
    fireEvent.change(screen.getByPlaceholderText(/^xkeysib-/), { target: { value: 're_oldkey123456789' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Configuration/i }));
    expect(await screen.findByText('Brevo API Key must start with "xkeysib-".')).toBeInTheDocument();
  });

  it('renders configured Brevo state with masked xkeysib key and no Resend references', async () => {
    configurationService.getEmailConfiguration.mockResolvedValue({
      is_configured: true,
      data: {
        provider: 'Brevo',
        api_key: 'xkeysib-•••••••••',
        from_name: 'SBSI Support',
        from_email: 'support@sbs-med.com',
      },
    });
    render(<SuperAdminTicketConfig />);
    expect(await screen.findByText('Brevo API v3')).toBeInTheDocument();
    expect(screen.getByLabelText('Masked Brevo API Key')).toHaveValue('xkeysib-•••••••••');
    expect(screen.queryByText(/Resend/)).not.toBeInTheDocument();
  });
});

describe('SuperAdminTicketConfig - Access tab', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'ticketing-access' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/ticketing-access' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({ ticket_categories: [], priorities: [] });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    ticketService.getTicketingDepartments.mockResolvedValue([
      { department_name: 'IT', is_enabled: true, active_staff_count: 2, designated_count: 2, manager_count: 1, department_id: 1, code: 'IT' },
    ]);
    ticketService.getTicketingEmployees.mockResolvedValue({ data: [], total: 0, last_page: 1, pending_count: 3 });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
  });

  it('omits the redundant single-item Settings Menu card and renders TicketingAccessPanel', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByRole('heading', { name: 'Allowed Departments' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ticketing Employees' })).toBeInTheDocument();
    expect(screen.queryByText('Settings Menu')).not.toBeInTheDocument();
    expect(screen.getByLabelText('3 not yet designated')).toBeInTheDocument();
  });
});

describe('SuperAdminTicketConfig - Priority Levels color picker', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'priority' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/priority' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [],
      priorities: [
        { id: 1, name: 'Low', color: '#22c55e' },
        { id: 4, name: 'Critical', color: 'bg-red-100 text-red-700' },
      ],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    ticketService.createSuperAdminPriority.mockResolvedValue({ id: 5, message: 'Priority level created successfully.' });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
  });

  it('renders seeded hex priority colors and lets SuperAdmin pick solid or custom hex colors', async () => {
    render(<SuperAdminTicketConfig />);

    const lowBadge = await screen.findByText('Low');
    expect(lowBadge).toHaveStyle({ backgroundColor: '#22c55e' });

    fireEvent.click(screen.getByRole('button', { name: /Add Priority/i }));

    expect(screen.getByText('Solid Colors')).toBeInTheDocument();
    expect(screen.getByText('Soft / Pastel Colors')).toBeInTheDocument();

    const nameInput = screen.getByPlaceholderText(/Enter priority name/i);
    fireEvent.change(nameInput, { target: { value: 'Blocker' } });

    const hexInput = screen.getByLabelText('Custom priority hex color');
    fireEvent.change(hexInput, { target: { value: '#1D4ED8' } });

    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      expect(ticketService.createSuperAdminPriority).toHaveBeenCalledWith({
        name: 'Blocker',
        color: '#1D4ED8',
      });
    });
  });

  it('opens the 3-dots action menu via collision-aware DropdownMenu and supports Edit and Delete', async () => {
    render(<SuperAdminTicketConfig />);

    await screen.findByText('Critical');

    const triggers = screen.getAllByRole('button', { name: 'Actions' });
    const lastTrigger = triggers[triggers.length - 1];
    fireEvent.pointerDown(lastTrigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(lastTrigger);

    const editItem = await screen.findByRole('menuitem', { name: 'Edit' });
    const deleteItem = await screen.findByRole('menuitem', { name: 'Delete' });
    expect(editItem).toBeInTheDocument();
    expect(deleteItem).toBeInTheDocument();

    fireEvent.click(editItem);
    expect(await screen.findByText('Edit Priority')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Critical')).toBeInTheDocument();
  });
});

describe('SuperAdminTicketConfig - removed Equipment Categories tab', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'equipment' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/equipment' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [{ id: 1, name: 'Service', is_active: true, branch_ids: [] }],
      priorities: [],
    });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
  });

  it('sends an old equipment link to Ticket Categories and no longer offers the tab', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByTestId('ticket-category-table')).toBeInTheDocument();
    expect(screen.queryByText('Equipment Categories')).not.toBeInTheDocument();
  });
});

describe('SuperAdminTicketConfig - feedback category tabs', () => {
  const question = (id, category) => ({
    id, category, text: `${category} question`, responseType: 'Free Text', isEnabled: true,
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const router = await import('react-router-dom');
    router.useParams.mockReturnValue({ subtab: 'feedback' });
    router.useLocation.mockReturnValue({ pathname: '/ticketing/superadmin/config/feedback' });
    ticketService.getDepartments.mockResolvedValue({ departments: [] });
    ticketService.getSLARules.mockResolvedValue({ sla_rules: [] });
    ticketService.getSuperAdminConfig.mockResolvedValue({
      ticket_categories: [
        { id: 1, name: 'Software', is_active: 1, branch_ids: [] },
        { id: 2, name: 'Retired', is_active: 0, branch_ids: [] },
      ],
      priorities: [],
    });
    configurationService.getMessagingConfiguration.mockResolvedValue({});
    configurationService.getFeedbackQuestions.mockResolvedValueOnce({
      grouped: {
        Software: [question(1, 'Software')],
        Retired: [question(2, 'Retired')],
        Trial: [question(3, 'Trial')],
        Others: [question(4, 'Others')],
      },
      categories: ['Others', 'Retired', 'Software', 'Trial'],
    });
  });

  it('lists active ticket categories plus Others, and hides deleted or deactivated ones', async () => {
    render(<SuperAdminTicketConfig />);

    expect(await screen.findByRole('button', { name: /^Software\s*1\/1$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Others\s*1\/1$/ })).toBeInTheDocument();
    expect(screen.getByText('Software question')).toBeInTheDocument();
    ['Trial', 'Retired', 'IT'].forEach((name) => {
      expect(screen.queryByRole('button', { name: new RegExp(`^${name}\s*\d+/\d+$`) })).not.toBeInTheDocument();
    });
  });
});
