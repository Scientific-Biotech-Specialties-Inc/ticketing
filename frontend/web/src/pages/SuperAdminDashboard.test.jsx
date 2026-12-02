import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import SuperAdminDashboard from './SuperAdminDashboard';
import * as ticketService from '@/services/ticketService';
import * as configurationService from '@/services/configurationService';

vi.mock('@/services/ticketService', () => ({
  getSystemDashboard: vi.fn(),
  getAdminDashboard: vi.fn(),
  getAdminPredictiveInsights: vi.fn(),
  getBranches: vi.fn(),
  getEtlSyncStatus: vi.fn(),
}));

const authState = { user: { role: 'superadmin' } };
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onClick }) => <button onClick={onClick} type="button">{children}</button>,
  DropdownMenuSeparator: () => <hr />,
}));

vi.mock('react-chartjs-2', () => ({
  Bar: () => <div data-testid="bar-chart" />,
  Line: () => <div data-testid="line-chart" />,
  Doughnut: () => <div data-testid="doughnut-chart" />,
}));

const branch = (overrides) => ({
  resolved_tickets: 0,
  active_tickets: 0,
  escalated_tickets: 0,
  sla_breaches: 0,
  avg_resolution_hours: null,
  csat_score: null,
  ...overrides,
});

const apiPayload = {
  summary: {
    total_tickets: 16,
    active_tickets: 10,
    escalated_tickets: 1,
    unassigned_tickets: 4,
    resolved_tickets: 44,
    previous_total_tickets: 8,
    sla_breaches: 6,
    tickets_created_today: 3,
    users_by_role: { customer: 46, employee: 37, cs: 4, admin: 1, superadmin: 2, total: 90 },
  },
  kpis: {
    sla_compliance_rate: 62.5,
    avg_resolution_hours: 3.3,
    avg_first_response_hours: 1.5,
    csat_score: 4.4,
    csat_available: true,
    csat_responses: 14,
    csat_response_rate: 31.8,
  },
  branch_comparisons: [
    branch({ branch_id: 3, branch_slug: 'davao', branch_name: 'Davao Hub', branch_code: 'DVO', total_tickets: 4, active_tickets: 1, sla_compliance_rate: 95 }),
    branch({ branch_id: 1, branch_slug: 'main', branch_name: 'Main Branch', branch_code: 'MAIN', total_tickets: 12, resolved_tickets: 3, active_tickets: 7, sla_breaches: 6, sla_compliance_rate: 50, avg_resolution_hours: 3.3 }),
    branch({ branch_id: 5, branch_slug: 'cebu', branch_name: 'Cebu City Office', branch_code: 'CEBU', total_tickets: 0, sla_compliance_rate: null }),
    branch({ branch_id: 4, branch_slug: 'iloilo', branch_name: 'Iloilo Office', branch_code: 'ILO', total_tickets: 10, active_tickets: 2, sla_compliance_rate: 90 }),
  ],
};

const branchList = [
  { id: 'main', name: 'Main Branch', code: 'MAIN' },
  { id: 'cebu', name: 'Cebu City Office', code: 'CEBU' },
  { id: 'davao', name: 'Davao Hub', code: 'DVO' },
  { id: 'iloilo', name: 'Iloilo Office', code: 'ILO' },
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

function renderPage(url = '/superadmin/dashboard') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SuperAdminDashboard />
      <LocationProbe />
    </MemoryRouter>
  );
}

const currentSearch = () => new URLSearchParams(screen.getByTestId('location-search').textContent);
const branchRowNames = () =>
  screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);

describe('SuperAdminDashboard (Organization Overview)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.spyOn(configurationService, 'getPredictiveAnalyticsConfig').mockResolvedValue({ enabled: true });
    authState.user = { role: 'superadmin' };
    ticketService.getSystemDashboard.mockResolvedValue(apiPayload);
    ticketService.getAdminPredictiveInsights.mockResolvedValue({
      status: 'success',
      branch: { id: 'all', name: 'All Branches', slug: 'all' },
      historical_basis: { days_used: 30, minimum_days_required: 14, model: '7-day WMA' },
      volume_forecast: [
        { date: '2026-12-01', day_of_week: 'Tue', predicted_volume: 14, lower_bound: 10, upper_bound: 18 },
        { date: '2026-12-02', day_of_week: 'Wed', predicted_volume: 19, lower_bound: 15, upper_bound: 23 },
      ],
      recurring_issues: {
        categories: [{ item_name: 'Network Outage', recent_frequency: 11, change_percentage: 18 }],
        machines: [{ item_name: 'MRI Scanner', recent_frequency: 7 }],
      },
    });
    ticketService.getBranches.mockResolvedValue(branchList);
    ticketService.getEtlSyncStatus.mockResolvedValue({
      state: 'healthy',
      last_synced_at: new Date().toISOString(),
      last_failed_at: null,
      last_error: null,
      expected_interval_hours: 24,
    });
  });

  it('shows the new title without the subtitle, live clock or ETL button', async () => {
    renderPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Organization Overview' })).toBeInTheDocument();
    expect(screen.queryByText('System-wide Support Ecosystem Dashboard')).not.toBeInTheDocument();
    expect(screen.getByText('Organization-wide monitoring across all branches')).toBeInTheDocument();
    expect(screen.queryByText(/ETL Pipeline/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('16')).toBeInTheDocument());
    expect(screen.queryByText(/\d{1,2}:\d{2}:\d{2}\s?(AM|PM)/i)).not.toBeInTheDocument();
  });

  it('renders the five KPI cards with their combined subtexts from the API', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('16')).toBeInTheDocument());

    for (const title of ['Total Tickets', 'Open Backlog', 'SLA Compliance', 'Avg Resolution Time', 'Avg CSAT']) {
      expect(screen.getAllByText(title).length).toBeGreaterThanOrEqual(1);
    }
    for (const removed of ['Total Users', 'Created Today', 'Active / Escalated', 'SLA Breaches']) {
      expect(screen.queryByText(removed)).not.toBeInTheDocument();
    }

    expect(screen.getByText(/\+3 today/)).toBeInTheDocument();
    expect(screen.getByText(/100% vs previous 7 days/)).toBeInTheDocument();
    expect(screen.getByText('10', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('1 escalated · 4 unassigned')).toBeInTheDocument();
    expect(screen.getByText('62.5%')).toBeInTheDocument();
    expect(screen.getByText('6 breaches · target ≥ 90%')).toBeInTheDocument();
    expect(screen.getByText('3.3 hrs', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('First response avg 1.5 hrs')).toBeInTheDocument();
    expect(screen.getByText('4.4 / 5.0')).toBeInTheDocument();
    expect(screen.getByText('from 14 surveys (32%)')).toBeInTheDocument();
  });

  it('labels CSAT as unavailable when the feedback service did not answer', async () => {
    ticketService.getSystemDashboard.mockResolvedValue({
      ...apiPayload,
      kpis: { ...apiPayload.kpis, csat_score: null, csat_available: false, csat_responses: 0, csat_response_rate: null },
    });
    renderPage();

    await waitFor(() => expect(screen.getByText('Customer feedback service unavailable')).toBeInTheDocument());
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
  });

  it('writes the default view into the URL and requests 7 days for all branches', async () => {
    renderPage();

    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenCalledWith({ preset: 'last_7_days' }));
    await waitFor(() => expect(currentSearch().get('range')).toBe('7d'));
    expect(currentSearch().get('branch')).toBe('all');
    expect(screen.getByRole('button', { name: '7 Days' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the four organization level charts for the same range and branch', async () => {
    ticketService.getAdminDashboard.mockResolvedValue({
      has_data: true,
      kpis: { total_tickets: 12, sla_compliance_rate: 90 },
      trends: { labels: ['Mon', 'Tue'], new: [3, 4], resolved: [2, 3] },
      sla: { compliance_trend: [90, 91] },
      csat: { average_score: 4.2, total_reviews: 5, trend: [4, 4.4] },
      workload: { by_employee: [{ name: 'Ana Cruz', active_tickets: 2 }] },
      employee_performance: { employees: [{ name: 'Ana Cruz', tickets_resolved: 4 }] },
      recurring_issues: { top_categories: [{ name: 'Calibration', count: 3, percentage: 25 }] },
    });
    renderPage('/superadmin/dashboard?branch=cebu&range=30d');

    await waitFor(() =>
      expect(ticketService.getAdminDashboard).toHaveBeenCalledWith({ preset: 'last_30_days', branch: 'cebu' })
    );
    const section = screen.getByRole('heading', { name: 'Operational Analytics' }).closest('section');
    for (const title of ['Ticket Trends', 'SLA Compliance', 'Customer Satisfaction', 'Recurring Issues']) {
      expect(await within(section).findByRole('heading', { name: title })).toBeInTheDocument();
    }
    // Per technician charts stay on /superadmin/employees and /superadmin/departments.
    expect(within(section).queryByRole('heading', { name: 'Employee Performance' })).not.toBeInTheDocument();
    expect(within(section).queryByRole('heading', { name: 'Workload Distribution' })).not.toBeInTheDocument();
  });

  it('shows the charts for the latest range when an earlier request answers last', async () => {
    const payload = (category) => ({
      has_data: true,
      kpis: { total_tickets: 5 },
      trends: { labels: ['Mon'], new: [1], resolved: [1] },
      recurring_issues: { top_categories: [{ name: category, count: 2, percentage: 40 }] },
    });
    let resolveFirst;
    let calls = 0;
    ticketService.getAdminDashboard.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return new Promise((resolve) => { resolveFirst = resolve; });
      return Promise.resolve(payload('Latest Range Category'));
    });
    renderPage();
    await waitFor(() => expect(ticketService.getAdminDashboard).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '90 Days' }));
    expect(await screen.findByText('Latest Range Category')).toBeInTheDocument();

    resolveFirst(payload('Stale Range Category'));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('Stale Range Category')).not.toBeInTheDocument();
    expect(screen.getByText('Latest Range Category')).toBeInTheDocument();
  });

  it('keeps the KPI strip when only the operational charts fail', async () => {
    ticketService.getAdminDashboard.mockRejectedValue(new Error('boom'));
    renderPage();

    await waitFor(() => expect(screen.getByText('16')).toBeInTheDocument());
    const section = screen.getByRole('heading', { name: 'Operational Analytics' }).closest('section');
    await waitFor(() => expect(within(section).getByRole('alert')).toHaveTextContent('Data unavailable'));
  });

  it('restores branch and range from the URL, mapping legacy range names', async () => {
    renderPage('/superadmin/dashboard?branch=cebu&range=this_month');

    await waitFor(() =>
      expect(ticketService.getSystemDashboard).toHaveBeenCalledWith({ preset: 'last_30_days', branch: 'cebu' })
    );
    expect(screen.getByRole('button', { name: '30 Days' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('selecting a branch scopes the request, updates the URL and highlights that row', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('All Branches (4)')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Davao Hub/ }));

    await waitFor(() =>
      expect(ticketService.getSystemDashboard).toHaveBeenLastCalledWith({ preset: 'last_7_days', branch: 'davao' })
    );
    expect(currentSearch().get('branch')).toBe('davao');
    const highlighted = document.querySelector('tr[data-highlighted="true"]');
    expect(highlighted).not.toBeNull();
    expect(highlighted).toHaveTextContent('Davao Hub');
    expect(within(highlighted).getByText('Selected')).toBeInTheDocument();
  });

  it('hides the scope filter from roles other than Super Admin', async () => {
    authState.user = { role: 'admin' };
    renderPage('/superadmin/dashboard?branch=cebu');

    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenCalledWith({ preset: 'last_7_days' }));
    expect(screen.queryByText(/All Branches/)).not.toBeInTheDocument();
    expect(ticketService.getBranches).not.toHaveBeenCalled();
  });

  it('the segmented control requests the chosen range; Today drops the "+N today" note', async () => {
    renderPage();
    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '90 Days' }));
    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenLastCalledWith({ preset: 'last_90_days' }));
    expect(currentSearch().get('range')).toBe('90d');

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenLastCalledWith({ preset: 'today' }));
    await waitFor(() => expect(screen.getByText(/vs previous day/)).toBeInTheDocument());
    expect(screen.queryByText(/\+3 today/)).not.toBeInTheDocument();
  });

  it('custom range is applied from the popover and shown as the segment label', async () => {
    renderPage();
    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Custom range' }));
    fireEvent.change(await screen.findByLabelText('Start date'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-11-27' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(ticketService.getSystemDashboard).toHaveBeenLastCalledWith({ preset: 'custom', date_from: '2026-11-01', date_to: '2026-11-27' })
    );
    expect(screen.getByRole('button', { name: 'Custom range: Nov 1 – Nov 27' })).toHaveAttribute('aria-pressed', 'true');
    expect(currentSearch().get('from')).toBe('2026-11-01');
    expect(currentSearch().get('to')).toBe('2026-11-27');
  });

  it('rejects an end date earlier than the start date in the custom popover', async () => {
    renderPage();
    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Custom range' }));
    const startInput = await screen.findByLabelText('Start date');
    const endInput = screen.getByLabelText('End date');
    fireEvent.change(startInput, { target: { value: '2026-11-10' } });
    fireEvent.change(endInput, { target: { value: '2026-11-12' } });
    fireEvent.change(endInput, { target: { value: '2026-11-05' } });

    expect(screen.getByRole('alert')).toHaveTextContent('End date cannot be earlier than start date.');
    expect(endInput.value).toBe('2026-11-12');
    expect(ticketService.getSystemDashboard).toHaveBeenCalledTimes(1);
  });

  it('shows the last successful sync time with a green status', async () => {
    renderPage();

    const indicator = await screen.findByTestId('data-sync-status');
    expect(indicator).toHaveAttribute('data-state', 'healthy');
    expect(indicator).toHaveTextContent(/Data synced \d{1,2}:\d{2} (AM|PM)/);
  });

  it('on a failed sync shows "Sync failed · View details" linking to the data settings', async () => {
    ticketService.getEtlSyncStatus.mockResolvedValue({
      state: 'failed',
      last_synced_at: new Date(Date.now() - 3600000).toISOString(),
      last_failed_at: new Date().toISOString(),
      last_error: 'Connection refused',
      expected_interval_hours: 24,
    });
    renderPage();

    const indicator = await screen.findByTestId('data-sync-status');
    expect(indicator).toHaveAttribute('data-state', 'failed');
    expect(indicator).toHaveTextContent('Sync failed');
    expect(within(indicator).getByRole('link', { name: 'View details' })).toHaveAttribute('href', '/superadmin/settings?tab=data');
  });

  it('ranks branches by health worst first, with a resettable column sort', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByRole('row').length).toBeGreaterThan(1));

    expect(branchRowNames().map((n) => n.replace(/[A-Z]{3,4}$/, '').trim())).toEqual([
      'Main Branch',
      'Iloilo Office',
      'Davao Hub',
      'Cebu City Office',
    ]);
    expect(screen.getByText('Sorted by Health (worst first)')).toBeInTheDocument();
    expect(screen.getByText('Critical')).toBeInTheDocument();
    expect(screen.getByText('Attention')).toBeInTheDocument();
    expect(screen.getByText('Healthy')).toBeInTheDocument();
    expect(screen.getByText('No Data')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Branch Name' }));
    expect(screen.getByText('Sorted by Branch Name (ascending)')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Branch Name/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(branchRowNames()[0]).toMatch(/^Cebu City Office/);

    fireEvent.click(screen.getByRole('button', { name: /Reset to Health/ }));
    expect(screen.getByText('Sorted by Health (worst first)')).toBeInTheDocument();
    expect(branchRowNames()[0]).toMatch(/^Main Branch/);
  });

  it('always shows the branch search box and filters rows by name or code, never by region', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByRole('row').length).toBeGreaterThan(1));

    fireEvent.change(screen.getByPlaceholderText('Search branches...'), { target: { value: 'office' } });
    expect(branchRowNames().map((n) => n.replace(/[A-Z]{3,4}$/, '').trim()).sort()).toEqual(['Cebu City Office', 'Iloilo Office']);

    fireEvent.change(screen.getByPlaceholderText('Search branches...'), { target: { value: 'visayas' } });
    expect(screen.getByText('No branches matching search criteria.')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Search branches...'), { target: { value: 'zzz' } });
    expect(screen.getByText('No branches matching search criteria.')).toBeInTheDocument();
  });

  it('shows no Region column', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByRole('row').length).toBeGreaterThan(1));
    expect(screen.queryByRole('columnheader', { name: /Region/i })).not.toBeInTheDocument();
  });

  it('a manual Retry never forces a server refresh', async () => {
    ticketService.getSystemDashboard.mockRejectedValue(new Error('Network Error'));
    renderPage();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThanOrEqual(1));

    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);

    await waitFor(() => expect(ticketService.getSystemDashboard).toHaveBeenCalledTimes(2));
    expect(ticketService.getSystemDashboard).toHaveBeenLastCalledWith({ preset: 'last_7_days' });
  });

  it('shows a data unavailable state for each section when the request fails', async () => {
    ticketService.getSystemDashboard.mockRejectedValue(new Error('Network Error'));
    renderPage();

    // KPI strip and branch comparison each show their own unavailable state and Retry.
    await waitFor(() => expect(screen.getAllByText(/Data unavailable/i).length).toBeGreaterThanOrEqual(2));
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThanOrEqual(2);
  });

  it('has no activity feed or branch volume chart, which repeated the branch table and audit logs', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('16')).toBeInTheDocument());

    expect(screen.queryByText('Live Recent Activity Feed')).not.toBeInTheDocument();
    expect(screen.queryByText('Branch Volume vs. SLA Target')).not.toBeInTheDocument();
    expect(screen.queryByTitle(/Inspect details for/)).not.toBeInTheDocument();
  });

  it('shows a Predictive Analytics tab, loads global forecasts on click, and scopes by branch and horizon', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('All Branches (4)')).toBeInTheDocument());
    expect(ticketService.getAdminPredictiveInsights).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: 'Predictive Analytics' }));

    await waitFor(() =>
      expect(ticketService.getAdminPredictiveInsights).toHaveBeenCalledWith({
        branch_id: 'all',
        horizon_days: 7,
      })
    );
    expect(currentSearch().get('tab')).toBe('predictive');
    expect(await screen.findByText('Predictive Insights & Forecasting')).toBeInTheDocument();
    const report = document.getElementById('predictive-analytics-report');
    expect(within(report).getByText('All Branches')).toBeInTheDocument();
    expect(within(report).getByText('33')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Davao Hub/ }));
    fireEvent.click(screen.getByRole('button', { name: '30 Days' }));

    await waitFor(() =>
      expect(ticketService.getAdminPredictiveInsights).toHaveBeenLastCalledWith({
        branch_id: 'davao',
        horizon_days: 30,
      })
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(currentSearch().get('tab')).toBeNull();
    expect(await screen.findByText('Branch Comparison & Performance Ranking')).toBeInTheDocument();
  });

  it('supports opening ?tab=predictive directly and retries failed predictive requests', async () => {
    ticketService.getAdminPredictiveInsights
      .mockRejectedValueOnce(new Error('Forecast down'))
      .mockResolvedValueOnce({
        status: 'success',
        branch: { id: 'all', name: 'All Branches', slug: 'all' },
        historical_basis: { days_used: 25, minimum_days_required: 14 },
        volume_forecast: [
          { date: '2026-12-01', day_of_week: 'Tue', predicted_volume: 12, lower_bound: 9, upper_bound: 15 },
        ],
        recurring_issues: { categories: [], machines: [] },
      });

    renderPage('/superadmin/dashboard?tab=predictive');

    expect(await screen.findByText('Predictive Forecast Unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry predictive calculation/i }));

    expect(await screen.findByText('Predictive Insights & Forecasting')).toBeInTheDocument();
    expect(ticketService.getAdminPredictiveInsights).toHaveBeenCalledTimes(2);
  });

  it('hides the Predictive Analytics tab and shows a disabled notice on ?tab=predictive when turned off', async () => {
    configurationService.getPredictiveAnalyticsConfig.mockResolvedValue({ enabled: false });
    ticketService.getEtlSyncStatus.mockResolvedValue({
      state: 'healthy',
      predictive_enabled: false,
      last_synced_at: new Date().toISOString(),
    });

    renderPage('/superadmin/dashboard?tab=predictive');

    expect(await screen.findByText('Predictive Analytics is disabled')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Predictive Analytics' })).toBeNull();
    expect(screen.getByText('Forecasting paused')).toBeInTheDocument();
    expect(ticketService.getAdminPredictiveInsights).not.toHaveBeenCalled();
  });
});
