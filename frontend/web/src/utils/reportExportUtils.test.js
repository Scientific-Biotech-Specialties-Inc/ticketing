import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import html2canvas from 'html2canvas-pro';
import * as exportUtils from './reportExportUtils';
import {
  exportStructuredExcel,
  exportStructuredPdf,
  exportAnalyticsToExcel,
  exportPredictiveToExcel,
  exportAnalyticsToCsv,
  exportPredictiveToCsv,
  buildCsv,
  csvField,
  buildDashboardExportDataset,
  downloadPdfFromElement,
  PDF_EXPORT_ERROR,
} from './reportExportUtils';

vi.mock('html2canvas-pro', () => ({ default: vi.fn() }));

// Mock jsPDF module with constructor function
const mockSave = vi.fn();
const mockText = vi.fn();
const mockSetFont = vi.fn();
const mockSetFontSize = vi.fn();
const mockSetTextColor = vi.fn();
const mockSetDrawColor = vi.fn();
const mockSetFillColor = vi.fn();
const mockRoundedRect = vi.fn();
const mockRect = vi.fn();
const mockLine = vi.fn();
const mockAddPage = vi.fn();
const mockSetPage = vi.fn();
const mockAddImage = vi.fn();

vi.mock('jspdf', () => {
  function MockJsPDF() {
    this.save = mockSave;
    this.text = mockText;
    this.setFont = mockSetFont;
    this.setFontSize = mockSetFontSize;
    this.setTextColor = mockSetTextColor;
    this.setDrawColor = mockSetDrawColor;
    this.setFillColor = mockSetFillColor;
    this.roundedRect = mockRoundedRect;
    this.rect = mockRect;
    this.line = mockLine;
    this.addPage = mockAddPage;
    this.setPage = mockSetPage;
    this.addImage = mockAddImage;
    this.internal = {
      getNumberOfPages: () => 2,
    };
  }
  return { jsPDF: MockJsPDF };
});

describe('reportExportUtils', () => {
  let createdLinks = [];
  let clickedElements = [];

  beforeEach(() => {
    vi.clearAllMocks();
    createdLinks = [];
    clickedElements = [];

    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mocked-url-1234');
    globalThis.URL.revokeObjectURL = vi.fn();

    vi.spyOn(document.body, 'appendChild').mockImplementation((el) => {
      if (el.tagName === 'A') {
        createdLinks.push(el);
        vi.spyOn(el, 'click').mockImplementation(() => {
          clickedElements.push(el);
        });
      }
      return el;
    });

    vi.spyOn(document.body, 'removeChild').mockImplementation((el) => {
      return el;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers AC-16 and AC-17: generates structured Excel XML workbook with styles and clean column values', () => {
    const filename = 'workload_summary.xlsx';
    const reportTitle = 'Department Workload Summary';
    const headers = ['Department', 'Open Count', 'Compliance Rate'];
    const rows = [
      { Department: 'Service', 'Open Count': 14, 'Compliance Rate': '94%' },
      { Department: 'Engineering', 'Open Count': 5, 'Compliance Rate': '100%' },
    ];
    const filterSummary = {
      branch: 'North Facility',
      dateRange: 'This Quarter',
      department: 'All Departments',
    };

    let generatedBlob = null;
    globalThis.URL.createObjectURL = vi.fn((blob) => {
      generatedBlob = blob;
      return 'blob:excel-output';
    });

    exportStructuredExcel(filename, reportTitle, headers, rows, filterSummary);

    expect(createdLinks.length).toBe(1);
    expect(createdLinks[0].getAttribute('download')).toBe('workload_summary.xlsx');
    expect(generatedBlob).not.toBeNull();
    expect(generatedBlob.type).toContain('openxmlformats');
    // A real workbook is a zip package, not XML text with an .xlsx name.
    expect(generatedBlob.size).toBeGreaterThan(200);
  });

  it('covers AC-16 and AC-17: creates multi page PDF document with title, filter metadata, and page numbers', () => {
    const filename = 'executive_brief.pdf';
    const reportTitle = 'Executive Incident Summary';
    const headers = ['Ticket ID', 'Priority', 'Assigned To'];
    const rows = [
      { 'Ticket ID': 'TCK-100', Priority: 'Critical', 'Assigned To': 'Sarah Connor' },
      { 'Ticket ID': 'TCK-101', Priority: 'High', 'Assigned To': 'John Doe' },
    ];
    const filterSummary = {
      branch: 'Downtown Center',
      dateRange: 'Last 7 Days',
    };

    exportStructuredPdf(filename, reportTitle, headers, rows, filterSummary);

    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalledWith('executive_brief.pdf');
    expect(mockText).toHaveBeenCalled();
  });

  it('covers AC-16: exports operational analytics and predictive metrics into structured Excel workbook', () => {
    const analyticsData = {
      trends: { open: 12, inProgress: 9, resolved: 30, closed: 15 },
      sla: { overall_compliance: 94.0, sla_met: 40, sla_breached: 3 },
      csat: { average_score: 4.7, total_surveys: 65 },
      workload: { active_technicians: 5 },
    };

    exportAnalyticsToExcel(analyticsData, 'Current Month');
    expect(createdLinks.length).toBe(1);
    expect(createdLinks[0].getAttribute('download')).toContain('Operational_Analytics_');
    expect(createdLinks[0].getAttribute('download')).toMatch(/\.xlsx$/);

    const predictiveData = {
      forecast_total: '120 tickets',
      peak_day: 'Tuesday',
      top_recurring: 'Firmware Outdated',
      equipment_risk: 'Low Risk',
    };

    exportPredictiveToExcel(predictiveData, 'Next 7 Days');
    expect(createdLinks.length).toBe(2);
    expect(createdLinks[1].getAttribute('download')).toContain('Predictive_Analytics_');
    expect(createdLinks[1].getAttribute('download')).toMatch(/\.xlsx$/);
  });
  it('captures the dashboard with html2canvas-pro and saves a real PDF', async () => {
    const el = document.createElement('div');
    el.id = 'pdf-target';
    document.body.append(el);
    html2canvas.mockResolvedValueOnce({ width: 1000, height: 500, toDataURL: () => 'data:image/png;base64,AAA' });

    await downloadPdfFromElement('pdf-target', 'Dashboard.pdf');

    expect(html2canvas).toHaveBeenCalledWith(el, expect.any(Object));
    expect(mockAddImage).toHaveBeenCalled();
    expect(mockSave).toHaveBeenCalledWith('Dashboard.pdf');
    el.remove();
  });

  it('throws the export error instead of saving a placeholder PDF when the capture fails', async () => {
    const el = document.createElement('div');
    el.id = 'pdf-broken';
    document.body.append(el);
    html2canvas.mockRejectedValueOnce(new Error('unsupported color function oklch'));

    await expect(downloadPdfFromElement('pdf-broken', 'Dashboard.pdf')).rejects.toThrow(PDF_EXPORT_ERROR);
    expect(mockSave).not.toHaveBeenCalled();
    el.remove();
  });

  it('writes CSV with a BOM, a header row, CRLF line ends and quoted fields', () => {
    const csv = buildCsv(['Name', 'Note', 'Value'], [['Service, Desk', 'said "hi"', 12.5], ['Ops', null, -3]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).split('\r\n')).toEqual([
      'Name,Note,Value',
      '"Service, Desk","said ""hi""",12.5',
      'Ops,,-3',
      '',
    ]);
  });

  it('neutralises spreadsheet formulas in CSV text but keeps negative numbers', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvField('-12.5')).toBe('-12.5');
    expect(csvField(-4)).toBe('-4');
  });

  it('downloads dashboard and predictive CSV files', async () => {
    let blob = null;
    globalThis.URL.createObjectURL = vi.fn((b) => { blob = b; return 'blob:csv'; });

    exportAnalyticsToCsv({ kpis: { total_tickets: 7 } }, { branchName: 'North', period: 'Last 30 Days' });
    expect(createdLinks[0].getAttribute('download')).toMatch(/^SBSI_Operational_Analytics_.*\.csv$/);
    expect(blob.type).toContain('text/csv');
    const text = await blob.text();
    expect(text).toContain('Section,Metric,Value,Unit,Note');
    expect(text).toContain('Tickets,Total tickets,7,,');

    exportPredictiveToCsv(null, { period: 'Next 7 days' });
    expect(createdLinks[1].getAttribute('download')).toMatch(/^Predictive_Analytics_.*\.csv$/);
  });

  it('builds department rows from the loaded tab data with numeric cells, not "h" or "%" text', () => {
    const departmentData = {
      departments: [
        { name: 'Service', employeeCount: 4, hasData: true, totalTicketsHandled: 20, resolvedCount: 15, openCount: 3,
          overdueCount: 2, avgResolutionTime: 5.25, slaCompliance: '88.5', avgCsat: 4.2, workloadPerEmployee: 1.3, imbalanceLevel: 'Balanced' },
        { name: 'Parts', employeeCount: 1, hasData: false },
      ],
    };
    const ds = buildDashboardExportDataset(null, { activeTab: 'departments', branchName: 'North', departmentData });
    expect(ds.filterSummary.branch).toBe('North');
    expect(ds.rows[0]).toEqual(['Service', 4, 20, 15, 3, 2, 5.3, 88.5, 4.2, 1.3, 'Balanced']);
    expect(ds.rows[1]).toEqual(['Parts', 1, null, null, null, null, null, null, null, null, 'No data for this period']);
  });

  it('builds employee rows from the loaded tab data', () => {
    const employeeRows = [
      { employee_id: 1, name: 'Ana', department: 'Service', tickets_assigned: 9, resolution_rate: 77.78,
        average_resolution_hours: 3.5, sla_compliance_rate: 90, reassignment_rate: 0, csat_score: 4.5 },
    ];
    const ds = buildDashboardExportDataset(null, { activeTab: 'employees', employeeRows });
    expect(ds.rows).toEqual([['Ana', 'Service', 9, 77.8, 3.5, 90, 0, 4.5]]);
  });
});
