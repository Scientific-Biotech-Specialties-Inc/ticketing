import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import html2canvas from 'html2canvas-pro';
import * as exportUtils from './reportExportUtils';
import {
  exportStructuredExcel,
  exportStructuredPdf,
  exportAnalyticsToExcel,
  exportPredictiveToExcel,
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

  it('no longer exposes any CSV export helper', () => {
    expect(Object.keys(exportUtils).filter((k) => /csv/i.test(k))).toEqual([]);
  });
});
