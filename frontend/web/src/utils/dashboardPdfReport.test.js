import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  exportSuperAdminDashboardPdf,
  exportAdminDashboardPdf,
  extractChartSnapshots,
  PDF_EXPORT_ERROR,
} from './dashboardPdfReport';

const pdfState = vi.hoisted(() => ({
  shouldThrowOnSave: false,
  save: vi.fn(),
  text: vi.fn(),
  setFont: vi.fn(),
  setFontSize: vi.fn(),
  setTextColor: vi.fn(),
  setDrawColor: vi.fn(),
  setFillColor: vi.fn(),
  setLineWidth: vi.fn(),
  roundedRect: vi.fn(),
  rect: vi.fn(),
  line: vi.fn(),
  addPage: vi.fn(),
  setPage: vi.fn(),
  addImage: vi.fn(),
  splitTextToSize: vi.fn((str) => [String(str)]),
  getTextWidth: vi.fn((str) => String(str).length * 1.8),
  pages: 1,
}));

vi.mock('jspdf', () => {
  function MockJsPDF() {
    pdfState.pages = 1;
    this.save = (...args) => {
      if (pdfState.shouldThrowOnSave) throw new Error('disk full');
      return pdfState.save(...args);
    };
    this.text = pdfState.text;
    this.setFont = pdfState.setFont;
    this.setFontSize = pdfState.setFontSize;
    this.setTextColor = pdfState.setTextColor;
    this.setDrawColor = pdfState.setDrawColor;
    this.setFillColor = pdfState.setFillColor;
    this.setLineWidth = pdfState.setLineWidth;
    this.roundedRect = pdfState.roundedRect;
    this.rect = pdfState.rect;
    this.line = pdfState.line;
    this.addPage = (...args) => {
      pdfState.pages += 1;
      return pdfState.addPage(...args);
    };
    this.setPage = pdfState.setPage;
    this.addImage = pdfState.addImage;
    this.splitTextToSize = pdfState.splitTextToSize;
    this.getTextWidth = pdfState.getTextWidth;
    this.internal = {
      getNumberOfPages: () => pdfState.pages,
    };
  }
  return { jsPDF: MockJsPDF };
});

const printedStrings = () =>
  pdfState.text.mock.calls.flatMap((call) => {
    const first = call[0];
    return Array.isArray(first) ? first : [String(first)];
  });

describe('dashboardPdfReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfState.shouldThrowOnSave = false;
    pdfState.pages = 1;
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('builds the SuperAdmin Organization Overview with letterhead, figures, branch table, and Page X of Y footer', async () => {
    const dashboardData = {
      period: 'Last 7 Days',
      totalUsers: { total: 90, customer: 46, employee: 37, cs: 4, admin: 1, superAdmin: 2 },
      totalTickets: 16,
      activeEscalated: 10,
      escalatedTickets: 1,
      unassignedTickets: 4,
      previousTotalTickets: 8,
      slaBreaches: 6,
      ticketsCreatedToday: 3,
      systemKpis: {
        overallSlaCompliance: 62.5,
        overallAvgCsat: null,
        overallResolutionTime: 3.3,
        avgFirstResponseTime: 1.5,
        csatAvailable: false,
      },
      branchComparison: [
        {
          id: 1,
          name: 'Main Branch',
          code: 'MAIN',
          totalTickets: 12,
          activeTickets: 7,
          resolvedTickets: 3,
          slaBreaches: 6,
          slaCompliance: 50,
          avgResolutionTime: 3.3,
          avgCsat: null,
          healthStatus: 'Needs Attention',
        },
        {
          id: 2,
          name: 'Cebu City Office',
          code: 'CEBU',
          totalTickets: 0,
          activeTickets: 0,
          resolvedTickets: 0,
          slaBreaches: 0,
          slaCompliance: null,
          avgResolutionTime: null,
          avgCsat: null,
          healthStatus: 'No Data',
        },
      ],
    };

    await exportSuperAdminDashboardPdf({
      dashboardData,
      operationalData: {
        kpis: { total_tickets: 16 },
        status_distribution: { open: 5, inProgress: 5, resolved: 4, closed: 2 },
        recurring_issues: {
          top_categories: [{ name: 'Printer Jam', count: 6, percentage: 37.5 }],
          top_equipment: [{ name: 'HP LaserJet', count: 4, percentage: 25 }],
        },
      },
      range: { rangeId: '7d', from: '', to: '', branches: [] },
      branchName: 'All Branches',
      syncStatus: { state: 'healthy', last_synced_at: '2026-11-29T10:00:00Z' },
      user: { name: 'Jane Super', role: 'superadmin' },
    });

    expect(pdfState.save).toHaveBeenCalledTimes(1);
    expect(pdfState.save.mock.calls[0][0]).toMatch(/^SBSI_Organization_Overview_All_Branches_\d{4}-\d{2}-\d{2}\.pdf$/);

    const texts = printedStrings();
    expect(texts).toContain('Organization Overview');
    expect(texts).toContain('Prepared by Jane Super');
    expect(texts).toContain('Total tickets');
    expect(texts).toContain('Branch performance');
    expect(texts).toContain('Unavailable');
    expect(texts).toContain('Main Branch (MAIN)');
    expect(texts.some((t) => /Page 1 of \d+/.test(t))).toBe(true);
  });

  it('paginates cleanly across multiple pages and repeats headers for large branch lists', async () => {
    const manyBranches = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      name: `Branch Office ${i + 1}`,
      code: `BR${i + 1}`,
      totalTickets: 20 + i,
      activeTickets: 5,
      resolvedTickets: 15 + i,
      slaBreaches: 1,
      slaCompliance: 92,
      avgResolutionTime: 2.4,
      avgCsat: 4.5,
      healthStatus: 'Healthy',
    }));

    await exportSuperAdminDashboardPdf({
      dashboardData: {
        totalTickets: 600,
        activeEscalated: 150,
        escalatedTickets: 10,
        slaBreaches: 30,
        ticketsCreatedToday: 12,
        totalUsers: { total: 100 },
        systemKpis: { overallSlaCompliance: 92, overallResolutionTime: 2.4, csatAvailable: true, overallAvgCsat: 4.5 },
        branchComparison: manyBranches,
      },
      branchName: 'All Branches',
    });

    expect(pdfState.addPage).toHaveBeenCalled();
    expect(pdfState.pages).toBeGreaterThan(1);
    const texts = printedStrings();
    expect(texts.some((t) => t.includes(`Page 2 of ${pdfState.pages}`))).toBe(true);
  });

  it('exports tab-specific Branch Admin PDFs for overview, departments, employees, and predictive', async () => {
    await exportAdminDashboardPdf({
      activeTab: 'overview',
      branchName: 'Cebu Branch',
      period: 'Last 7 Days',
      dashboardData: {
        kpis: { total_tickets: 42, resolved_tickets: 35, open_tickets: 5, sla_compliance_rate: 94.2, csat_score: 4.8, avg_resolution_hours: 2.8, active_employees_count: 6 },
        status_distribution: { open: 5, inProgress: 2, resolved: 25, closed: 10 },
      },
      user: { first_name: 'Ana', last_name: 'Reyes', role: 'admin' },
    });

    await exportAdminDashboardPdf({
      activeTab: 'departments',
      branchName: 'Cebu Branch',
      period: 'Last 30 Days',
      departmentData: {
        summary: { totalHandled: 40, avgSla: '95.0', totalOverdue: 1, highImbalanceCount: 1 },
        departments: [
          { name: 'Service', employeeCount: 4, hasData: true, totalTicketsHandled: 30, openCount: 3, overdueCount: 1, avgResolutionTime: 2.1, slaCompliance: 95, avgCsat: 4.7, workloadPerEmployee: 3, imbalanceLevel: 'High Imbalance' },
        ],
      },
    });

    await exportAdminDashboardPdf({
      activeTab: 'employees',
      branchName: 'Cebu Branch',
      period: 'Last 7 Days',
      employeeRows: [
        { employee_id: 1, name: 'Maria Dela Cruz', department: 'Service', tickets_assigned: 15, has_data: true, resolution_rate: 93, average_resolution_hours: 2.2, sla_compliance_rate: 96, reassignment_rate: 5, csat_score: 4.9 },
      ],
    });

    await exportAdminDashboardPdf({
      activeTab: 'predictive',
      branchName: 'Cebu Branch',
      period: 'Next 7 Days',
      analyticsData: {
        predictive: {
          historical_basis: { model: 'Linear Regression', days_used: 45, minimum_days_required: 14 },
          volume_forecast: [{ date: '2026-12-01', day_of_week: 'Tue', predicted_volume: 18, lower_bound: 14, upper_bound: 22 }],
          recurring_issues: {
            categories: [{ item_name: 'Network', recent_frequency: 12, baseline_frequency: 8, change_percentage: 50 }],
            machines: [{ item_name: 'Sysmex KX-21N', recent_frequency: 7, baseline_frequency: 5, change_percentage: 40 }],
          },
        },
      },
    });

    expect(pdfState.save).toHaveBeenCalledTimes(4);
    expect(pdfState.save.mock.calls[0][0]).toMatch(/^SBSI_Branch_overview_Cebu_Branch_/);
    expect(pdfState.save.mock.calls[1][0]).toMatch(/^SBSI_Branch_departments_Cebu_Branch_/);
    expect(pdfState.save.mock.calls[2][0]).toMatch(/^SBSI_Branch_employees_Cebu_Branch_/);
    expect(pdfState.save.mock.calls[3][0]).toMatch(/^SBSI_Branch_predictive_Cebu_Branch_/);
  });

  it('extracts tagged Chart.js canvases cleanly without UI controls and ignores broken canvases', () => {
    const root = document.createElement('div');
    root.id = 'chart-host';
    root.innerHTML = `
      <div data-pdf-chart="trends" data-pdf-chart-title="Ticket Trends" data-pdf-chart-subtitle="Daily flow">
        <canvas width="400" height="200"></canvas>
      </div>
      <div data-pdf-chart="empty" data-pdf-chart-title="Empty">
        <canvas width="0" height="0"></canvas>
      </div>
    `;
    const firstCanvas = root.querySelector('[data-pdf-chart="trends"] canvas');
    firstCanvas.toDataURL = vi.fn(() => 'data:image/png;base64,VALID');
    document.body.appendChild(root);

    const snapshots = extractChartSnapshots('chart-host', ['trends', 'empty']);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].title).toBe('Ticket Trends');
    expect(snapshots[0].imageDataUrl).toBe('data:image/png;base64,VALID');
  });

  it('throws PDF_EXPORT_ERROR when jsPDF save fails', async () => {
    pdfState.shouldThrowOnSave = true;
    await expect(exportSuperAdminDashboardPdf({ dashboardData: { totalUsers: {}, systemKpis: {} } })).rejects.toThrow(PDF_EXPORT_ERROR);
    await expect(exportAdminDashboardPdf({ dashboardData: { kpis: {} } })).rejects.toThrow(PDF_EXPORT_ERROR);
  });
});
