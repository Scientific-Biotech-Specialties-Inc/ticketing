import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SuperAdminDashboard from './SuperAdminDashboard';
import * as ticketService from '@/services/ticketService';
import * as exportUtils from '@/utils/reportExportUtils';

vi.mock('@/services/ticketService', () => ({
  getSystemDashboard: vi.fn(),
  getAdminDashboard: vi.fn(),
  getBranches: vi.fn(),
  getEtlSyncStatus: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'superadmin' } }),
}));

const toastError = vi.fn();
vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

vi.mock('@/utils/reportExportUtils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    exportSuperAdminDashboardPdf: vi.fn(),
    exportAnalyticsToExcel: vi.fn(),
    exportAnalyticsToCsv: vi.fn(),
  };
});

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }) => <div data-testid="export-menu">{children}</div>,
  DropdownMenuItem: ({ children, onClick }) => <button onClick={onClick} type="button">{children}</button>,
  DropdownMenuSeparator: () => <hr />,
}));

vi.mock('react-chartjs-2', () => ({
  Bar: () => <div data-testid="bar-chart" />,
  Line: () => <div data-testid="line-chart" />,
}));

const payload = {
  summary: { total_tickets: 3, active_tickets: 1, users_by_role: { total: 5 } },
  kpis: { sla_compliance_rate: 90, csat_available: false },
  branch_comparisons: [],
};

describe('SuperAdminDashboard export menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ticketService.getSystemDashboard.mockResolvedValue(payload);
    ticketService.getBranches.mockResolvedValue([]);
    ticketService.getEtlSyncStatus.mockResolvedValue({ state: 'healthy', last_synced_at: new Date().toISOString() });
  });

  const renderPage = () => render(<MemoryRouter initialEntries={['/superadmin/dashboard']}><SuperAdminDashboard /></MemoryRouter>);

  it('offers PDF, Excel and CSV', async () => {
    renderPage();
    const pdf = await screen.findByText('Export as PDF');
    expect(pdf).toBeInTheDocument();
    expect(screen.getByText('Export as Excel (.xlsx)')).toBeInTheDocument();
    expect(screen.getByText('Export as CSV (.csv)')).toBeInTheDocument();
    expect(screen.queryByText(/Print View/i)).not.toBeInTheDocument();
  });

  it('exports the structured SuperAdmin executive PDF and shows an error toast when it fails', async () => {
    exportUtils.exportSuperAdminDashboardPdf.mockRejectedValueOnce(new Error(exportUtils.PDF_EXPORT_ERROR));
    renderPage();

    fireEvent.click(await screen.findByText('Export as PDF'));

    await waitFor(() =>
      expect(exportUtils.exportSuperAdminDashboardPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          containerId: 'superadmin-system-dashboard',
          branchName: 'All Branches',
          dashboardData: expect.objectContaining({ totalTickets: 3 }),
        })
      )
    );
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Couldn't create the PDF. Try again or use Excel.", 'Export failed'));
  });

  it('exports Excel labeled with the range and branch', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('Export as Excel (.xlsx)'));

    expect(exportUtils.exportAnalyticsToExcel).toHaveBeenCalledWith(
      expect.objectContaining({ totalTickets: 3 }),
      expect.objectContaining({ branchName: 'All Branches', period: expect.any(String) })
    );
  });

  it('exports CSV with the same data and scope as Excel', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('Export as CSV (.csv)'));

    expect(exportUtils.exportAnalyticsToCsv).toHaveBeenCalledWith(
      expect.objectContaining({ totalTickets: 3 }),
      expect.objectContaining({ branchName: 'All Branches' })
    );
    expect(exportUtils.exportAnalyticsToExcel).not.toHaveBeenCalled();
  });
});
