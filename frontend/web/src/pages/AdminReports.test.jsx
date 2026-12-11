import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AdminReports from './AdminReports';
import * as ticketService from '@/services/ticketService';
import * as configurationService from '@/services/configurationService';

const mockUseBranch = vi.fn(() => ({
  selectedBranch: { id: 1, name: 'Downtown Health Clinic' },
  selectedBranchId: 1,
  isSuperAdmin: false,
}));

// Mock BranchContext
vi.mock('@/context/BranchContext', () => ({
  useBranch: () => mockUseBranch(),
}));

// Mock BranchSelector component
vi.mock('@/components/BranchSelector', () => ({
  default: () => <div data-testid="branch-selector">Downtown Health Clinic</div>,
}));

// Mock DropdownMenu component for clean testing
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onClick, disabled }) => (
    <button onClick={onClick} disabled={disabled} type="button">
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

// Mock ticketService APIs
vi.mock('@/services/ticketService', () => ({
  getAdminReports: vi.fn(),
  exportAdminReport: vi.fn(),
  getDepartments: vi.fn(),
}));

describe('AdminReports Component Tests', () => {
  const sampleTicketVolumeResponse = {
    headers: ['Ticket ID', 'Subject', 'Branch', 'Department', 'Assigned Technician', 'Priority', 'Status', 'Created Date'],
    rows: [
      {
        'Ticket ID': 'TCK-2001',
        Subject: 'MRI Network Drop',
        Branch: 'Downtown Health Clinic',
        Department: 'Service',
        'Assigned Technician': 'John Doe',
        Priority: 'High',
        Status: 'Resolved',
        'Created Date': '2026-11-01',
      },
    ],
    branch: { name: 'Downtown Health Clinic' },
    summary: { total: 1, resolved: 1 },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    ticketService.getDepartments.mockResolvedValue([{ id: 1, name: 'Service' }, { id: 2, name: 'IT Support' }]);
    mockUseBranch.mockReturnValue({
      selectedBranch: { id: 1, name: 'Downtown Health Clinic' },
      selectedBranchId: 1,
      isSuperAdmin: false,
    });
  });

  it('covers AC-14: renders filter controls, branch scope, and generate button', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce(sampleTicketVolumeResponse);

    render(<AdminReports />);

    expect(screen.getByText('Report Generator & Document Exporter')).toBeInTheDocument();
    expect(screen.getByLabelText('Report Type')).toBeInTheDocument();
    expect(screen.getByLabelText('Date Range')).toBeInTheDocument();
    expect(screen.getByLabelText('Technician Department')).toBeInTheDocument();
    expect(screen.getByLabelText('Severity / Priority')).toBeInTheDocument();

    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledWith(
        expect.objectContaining({
          report_type: 'ticket_volume',
          preset: 'Last 30 Days',
        })
      );
      expect(screen.getAllByText('Generate & Preview Report')).toHaveLength(1);
    });
  });

  it('covers AC-14 and AC-15: renders live preview table matching backend response rows and headers', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce(sampleTicketVolumeResponse);

    render(<AdminReports />);

    await waitFor(() => {
      expect(screen.getByText('MRI Network Drop')).toBeInTheDocument();
      expect(screen.getByText('TCK-2001')).toBeInTheDocument();
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });

    expect(screen.getByText('Report:')).toBeInTheDocument();
    expect(screen.getAllByText('Ticket Volume & Status Summary').length).toBeGreaterThan(0);
  });

  it('covers AC-14: queries updated scope when changing report type or department filter', async () => {
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);

    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledTimes(1);
    });

    const reportTypeSelect = screen.getByLabelText('Report Type');
    fireEvent.change(reportTypeSelect, { target: { value: 'sla_compliance' } });

    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledWith(
        expect.objectContaining({
          report_type: 'sla_compliance',
        })
      );
    });

    const deptSelect = screen.getByLabelText('Technician Department');
    fireEvent.change(deptSelect, { target: { value: 'Service' } });

    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledWith(
        expect.objectContaining({
          report_type: 'sla_compliance',
          department: 'Service',
        })
      );
    });
  });

  it('covers AC-14: passes date_from and date_to when custom date range is selected', async () => {
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);

    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledTimes(1);
    });

    const dateRangeSelect = screen.getByLabelText('Date Range');
    fireEvent.change(dateRangeSelect, { target: { value: 'Custom Range' } });

    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: 'Custom Range',
          date_from: expect.any(String),
          date_to: expect.any(String),
        })
      );
    });
  });

  it('covers AC-15: distinguishes empty search results from server errors with informative notice', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce({
      headers: ['Ticket ID', 'Subject'],
      rows: [],
      branch: { name: 'Downtown Health Clinic' },
    });

    render(<AdminReports />);

    await waitFor(() => {
      expect(screen.getByText('No data found for the selected filters')).toBeInTheDocument();
    });

    expect(screen.queryByText('Failed to retrieve and compile live report data')).not.toBeInTheDocument();
  });

  it('covers AC-15: renders error alert banner and retry button upon API query failure', async () => {
    ticketService.getAdminReports.mockRejectedValueOnce({
      response: { data: { message: 'Gateway timeout querying records' } },
    });

    render(<AdminReports />);

    await waitFor(() => {
      expect(screen.getByText('Gateway timeout querying records')).toBeInTheDocument();
      expect(screen.getByText('Retry')).toBeInTheDocument();
    });
  });

  it('covers AC-16 and AC-17: exports through the server with the same filters as the preview', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce(sampleTicketVolumeResponse);
    ticketService.exportAdminReport.mockResolvedValue({
      data: new Blob(['x']),
      headers: { 'content-disposition': 'attachment; filename="ticket_volume_test.csv"' },
    });
    window.URL.createObjectURL = vi.fn(() => 'blob:test');
    window.URL.revokeObjectURL = vi.fn();

    render(<AdminReports />);

    await waitFor(() => {
      expect(screen.getByText('MRI Network Drop')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Export as PDF'));
    await waitFor(() => expect(ticketService.exportAdminReport).toHaveBeenCalledTimes(1));
    expect(ticketService.exportAdminReport).toHaveBeenCalledWith(
      expect.objectContaining({
        reportType: 'ticket_volume',
        format: 'pdf',
        filters: expect.objectContaining({ preset: expect.any(String) }),
      })
    );

    fireEvent.click(screen.getByText('Export as Excel (.xlsx)'));
    await waitFor(() => expect(ticketService.exportAdminReport).toHaveBeenCalledTimes(2));
    expect(ticketService.exportAdminReport).toHaveBeenLastCalledWith(expect.objectContaining({ format: 'xlsx' }));

    fireEvent.click(screen.getByText('Export as CSV'));
    await waitFor(() => expect(ticketService.exportAdminReport).toHaveBeenCalledTimes(3));
    expect(ticketService.exportAdminReport).toHaveBeenLastCalledWith(expect.objectContaining({ format: 'csv' }));
    // Every format downloads the server rendered file rather than rebuilding it in the browser.
    await waitFor(() => expect(window.URL.createObjectURL).toHaveBeenCalledTimes(3));
  });

  it('shows the server message when an export has too many rows', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce(sampleTicketVolumeResponse);
    ticketService.exportAdminReport.mockRejectedValueOnce({
      response: {
        status: 422,
        data: new Blob([JSON.stringify({ message: 'This report has too many rows for a PDF export. Narrow the filters and try again.' })]),
      },
    });

    render(<AdminReports />);
    await waitFor(() => expect(screen.getByText('MRI Network Drop')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Export as PDF'));
    await waitFor(() => {
      expect(screen.getByText('This report has too many rows for a PDF export. Narrow the filters and try again.')).toBeInTheDocument();
    });
  });

  it('lists departments from the managed departments API', async () => {
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'IT Support' })).toBeInTheDocument();
    });
    expect(screen.getByRole('option', { name: 'All Departments' })).toBeInTheDocument();
  });

  it('shows the applied filter summary next to the preview', async () => {
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);

    await waitFor(() => {
      const summary = screen.getByTestId('applied-filter-summary');
      expect(summary).toHaveTextContent('Branch: Downtown Health Clinic');
      expect(summary).toHaveTextContent('Period: Last 30 Days');
      expect(summary).toHaveTextContent('Department: All Departments');
    });
  });

  it('ignores an outdated preview response that arrives after a newer one', async () => {
    let resolveFirst;
    ticketService.getAdminReports
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({
        ...sampleTicketVolumeResponse,
        rows: [{ ...sampleTicketVolumeResponse.rows[0], Subject: 'Newer Result' }],
      });

    render(<AdminReports />);
    await waitFor(() => expect(ticketService.getAdminReports).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Severity / Priority'), { target: { value: 'High' } });
    await waitFor(() => expect(screen.getByText('Newer Result')).toBeInTheDocument());

    resolveFirst({
      ...sampleTicketVolumeResponse,
      rows: [{ ...sampleTicketVolumeResponse.rows[0], Subject: 'Stale Result' }],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Stale Result')).not.toBeInTheDocument();
    expect(screen.getByText('Newer Result')).toBeInTheDocument();
  });

  it('shows an error message when the server export fails', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce(sampleTicketVolumeResponse);
    ticketService.exportAdminReport.mockRejectedValueOnce({ response: { status: 500 } });

    render(<AdminReports />);
    await waitFor(() => expect(screen.getByText('MRI Network Drop')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Export as CSV'));
    await waitFor(() => {
      expect(screen.getByText('The export could not be generated. Please try again.')).toBeInTheDocument();
    });
  });

  it('rejects End date earlier than Start date under Custom Range', async () => {
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);
    await waitFor(() => expect(ticketService.getAdminReports).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Date Range'), { target: { value: 'Custom Range' } });
    await waitFor(() => expect(ticketService.getAdminReports).toHaveBeenCalledTimes(2));

    const startInput = screen.getByLabelText('Start date');
    const endInput = screen.getByLabelText('End date');

    fireEvent.change(startInput, { target: { value: '2026-11-10' } });
    fireEvent.change(endInput, { target: { value: '2026-11-12' } });
    await waitFor(() => expect(endInput.value).toBe('2026-11-12'));

    const callsBeforeInvalid = ticketService.getAdminReports.mock.calls.length;

    // Attempt to set an End date earlier than Start date
    fireEvent.change(endInput, { target: { value: '2026-11-05' } });

    expect(screen.getByRole('alert')).toHaveTextContent('End date cannot be earlier than start date.');
    expect(endInput.value).toBe('2026-11-12');
    expect(ticketService.getAdminReports).toHaveBeenCalledTimes(callsBeforeInvalid);
  });

  it('renders branch breakdown toggle when provided without KPI cards', async () => {
    ticketService.getAdminReports.mockResolvedValueOnce({
      ...sampleTicketVolumeResponse,
      summary: {
        total_tickets: 12,
        open_tickets: 4,
        unassigned_tickets: 2,
        resolved_tickets: 8,
        compliance_rate: 91.7,
      },
      branch_breakdown: [
        {
          Branch: 'Makati Branch',
          'Total Tickets': 8,
          Open: 3,
          Unassigned: 1,
          Resolved: 5,
          Breached: 1,
          'SLA Compliance (%)': '87.5%',
        },
        {
          Branch: 'Cebu Branch',
          'Total Tickets': 4,
          Open: 1,
          Unassigned: 1,
          Resolved: 3,
          Breached: 0,
          'SLA Compliance (%)': '100%',
        },
      ],
    });

    render(<AdminReports />);

    const summaryTab = await screen.findByRole('tab', { name: /Summary by Branch \(2\)/i });
    const detailsTab = screen.getByRole('tab', { name: /Detailed Records \(1\)/i });
    expect(summaryTab).toBeInTheDocument();
    expect(detailsTab).toBeInTheDocument();
    expect(screen.queryByTestId('report-kpi-strip')).not.toBeInTheDocument();

    fireEvent.click(summaryTab);
    expect(screen.getByText('Makati Branch')).toBeInTheDocument();
    expect(screen.getByText('87.5%')).toBeInTheDocument();

    fireEvent.click(detailsTab);
    expect(screen.getByText('MRI Network Drop')).toBeInTheDocument();
  });

  it('supports selecting Branch Performance & Comparison report and paginates large previews', async () => {
    const thirtyRows = Array.from({ length: 30 }, (_, i) => ({
      Branch: `Branch ${i + 1}`,
      'Total Tickets': 10 + i,
      Open: 2,
      Unassigned: 1,
      Resolved: 8 + i,
      Breached: 0,
      'SLA Compliance (%)': '100%',
      'Avg Resolution (hrs)': '2.5h',
      'CSAT Score': '4.8 / 5.0',
    }));

    ticketService.getAdminReports.mockResolvedValue({
      headers: ['Branch', 'Total Tickets', 'Open', 'Unassigned', 'Resolved', 'Breached', 'SLA Compliance (%)', 'Avg Resolution (hrs)', 'CSAT Score'],
      rows: thirtyRows,
      branch: { name: 'All Branches' },
      summary: { total_branches: 30, total_tickets: 300, open_tickets: 60, unassigned_tickets: 30, compliance_rate: 100 },
    });

    render(<AdminReports />);
    await waitFor(() => expect(ticketService.getAdminReports).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Report Type'), { target: { value: 'branch_performance' } });
    await waitFor(() => {
      expect(ticketService.getAdminReports).toHaveBeenCalledWith(
        expect.objectContaining({ report_type: 'branch_performance' })
      );
    });

    expect(screen.getByText('Previewing 1–25 of 30 records (full dataset included in export)')).toBeInTheDocument();
    expect(screen.getByText('Branch 1')).toBeInTheDocument();
    expect(screen.queryByText('Branch 26')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Branch 26')).toBeInTheDocument();
    expect(screen.getByText('Previewing 26–30 of 30 records (full dataset included in export)')).toBeInTheDocument();
  });

  it('allows superadmin to click a branch row to drill down into that branch', async () => {
    const setSelectedBranchId = vi.fn();
    mockUseBranch.mockReturnValue({
      selectedBranch: { id: null, slug: 'all', name: 'All Branches (Global Scope)' },
      selectedBranchId: null,
      isSuperAdmin: true,
      branches: [
        { id: 10, slug: 'makati', name: 'Makati Branch' },
        { id: 11, slug: 'cebu', name: 'Cebu Branch' },
      ],
      setSelectedBranchId,
    });

    ticketService.getAdminReports.mockResolvedValue({
      ...sampleTicketVolumeResponse,
      branch_breakdown: [
        {
          Branch: 'Makati Branch',
          'Total Tickets': 8,
          Open: 3,
          Unassigned: 1,
          Resolved: 5,
          Breached: 1,
          'SLA Compliance (%)': '87.5%',
        },
        {
          Branch: 'Cebu Branch',
          'Total Tickets': 4,
          Open: 1,
          Unassigned: 1,
          Resolved: 3,
          Breached: 0,
          'SLA Compliance (%)': '100%',
        },
      ],
    });

    render(<AdminReports />);

    const makatiCell = await screen.findByText('Makati Branch');
    fireEvent.click(makatiCell);

    expect(setSelectedBranchId).toHaveBeenCalledWith(10);
  });

  it('hides Predictive Risk & Forecasting Model report when predictive analytics is disabled', async () => {
    localStorage.clear();
    vi.spyOn(configurationService, 'getPredictiveAnalyticsConfig').mockResolvedValueOnce({ enabled: false });
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);

    await waitFor(() => {
      expect(configurationService.getPredictiveAnalyticsConfig).toHaveBeenCalled();
    });

    expect(screen.queryByRole('option', { name: 'Predictive Risk & Forecasting Model' })).toBeNull();
    expect(screen.getByRole('option', { name: 'Ticket Volume & Status Summary' })).toBeInTheDocument();
  });

  it('shows the Reset button when a dropdown filter is changed and resets all filters to defaults', async () => {
    ticketService.getAdminReports.mockResolvedValue(sampleTicketVolumeResponse);

    render(<AdminReports />);

    expect(screen.queryByRole('button', { name: /Reset/i })).toBeNull();

    const prioritySelect = screen.getByLabelText('Severity / Priority');
    fireEvent.change(prioritySelect, { target: { value: 'High' } });

    const resetBtn = await screen.findByRole('button', { name: /Reset/i });
    expect(resetBtn).toBeInTheDocument();

    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(prioritySelect.value).toBe('All');
      expect(screen.queryByRole('button', { name: /Reset/i })).toBeNull();
    });
  });
});
