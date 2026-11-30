// html2canvas-pro parses the oklch() colors Tailwind v4 emits; html2canvas 1.x throws on them.
import html2canvas from 'html2canvas-pro';
import { jsPDF } from 'jspdf';
import { buildXlsx, XLSX_MIME } from './xlsx';
export { exportSuperAdminDashboardPdf, exportAdminDashboardPdf } from './dashboardPdfReport';

export const PDF_EXPORT_ERROR = "Couldn't create the PDF. Try again or use Excel.";

/**
 * Direct PDF Download helper: captures the DOM element (KPIs and charts as shown) with
 * html2canvas-pro and saves it with jsPDF. Throws an Error with PDF_EXPORT_ERROR when the
 * element is missing or the capture fails, so the caller can show a toast instead of a
 * silently downloaded placeholder document.
 */
export async function downloadPdfFromElement(elementId, filename = 'Report.pdf') {
  const element = document.getElementById(elementId);
  if (!element) {
    console.error(`Element #${elementId} not found for PDF export.`);
    throw new Error(PDF_EXPORT_ERROR);
  }

  try {
    const canvas = await html2canvas(element, {
      scale: 1.5,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      windowWidth: document.documentElement.offsetWidth,
      windowHeight: document.documentElement.offsetHeight,
    });

    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4',
    });

    const imgWidth = 297; // A4 landscape width in mm
    const pageHeight = 210; // A4 landscape height in mm
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    let heightLeft = imgHeight;
    let position = 0;

    pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
    heightLeft -= pageHeight;

    while (heightLeft >= 0) {
      position = heightLeft - imgHeight;
      pdf.addPage();
      pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
    }

    pdf.save(filename);
  } catch (err) {
    console.error('Dashboard PDF capture failed:', err);
    throw new Error(PDF_EXPORT_ERROR, { cause: err });
  }
}

// ─── Shared helpers for analytics exports ───────────────────────────────────
// Exports only ever contain figures the server returned. A value that is missing is written as
// "Unavailable" so a shared report can never present an invented number as fact.

const UNAVAILABLE = 'Unavailable';
const EXPORT_HEADERS = ['Section', 'Metric', 'Value', 'Unit', 'Note'];

const isPresent = (v) => v !== null && v !== undefined && v !== '' && !(typeof v === 'number' && Number.isNaN(v));
const val = (v) => (isPresent(v) ? v : UNAVAILABLE);

/** Branch dashboard payload: `{ kpis, status_distribution, sla, csat, workload, departments, employee_performance, recurring_issues }`. */
function branchAnalyticsRows(data) {
  const k = data.kpis || {};
  const rows = [];
  const add = (section, metric, value, unit = '', note = '') => rows.push([section, metric, val(value), unit, note]);

  add('Tickets', 'Total tickets', k.total_tickets);
  add('Tickets', 'Resolved tickets', k.resolved_tickets, '', 'Resolved plus closed');
  add('Tickets', 'Open tickets', k.open_tickets);
  add('Tickets', 'In progress tickets', k.in_progress_tickets);
  add('Tickets', 'On hold tickets', k.on_hold_tickets);
  add('Tickets', 'Closed tickets', k.closed_tickets);
  add('Resolution', 'Average resolution time', k.avg_resolution_hours, 'hours');
  add('SLA', 'SLA compliance rate', k.sla_compliance_rate, '%');
  add('SLA', 'Within SLA', k.sla_met_count, 'tickets');
  add('SLA', 'Breached', k.sla_breached_count, 'tickets');
  add('Customer satisfaction', 'Average CSAT', k.csat_score, 'out of 5',
    isPresent(k.csat_score) ? '' : 'Customer feedback service did not return a score');
  add('Customer satisfaction', 'Feedback reviews', k.total_csat_reviews, 'reviews');
  add('Staffing', 'Active employees', k.active_employees_count);

  (data.recurring_issues?.top_categories || []).forEach((c) =>
    add('Recurring issues: categories', c.name, c.count, 'tickets', isPresent(c.percentage) ? `${c.percentage}% of period tickets` : ''));
  (data.recurring_issues?.top_equipment || []).forEach((m) =>
    add('Recurring issues: equipment', m.name, m.count, 'tickets', isPresent(m.percentage) ? `${m.percentage}% of period tickets` : ''));

  const byEmployee = data.workload?.by_employee;
  (byEmployee?.labels || []).forEach((label, i) =>
    add('Employee workload', label, byEmployee.data?.[i], 'open tickets'));

  (data.departments?.departments || data.departments || []).forEach((d) => {
    if (!d || !d.department) return;
    add(`Department: ${d.department}`, 'Tickets handled', d.has_data === false ? 'No data for this period' : d.total_tickets);
    add(`Department: ${d.department}`, 'SLA compliance', d.sla_compliance_rate, '%');
    add(`Department: ${d.department}`, 'Open (within SLA)', d.open_tickets_count, 'tickets');
    add(`Department: ${d.department}`, 'Overdue (breached)', d.overdue_tickets_count, 'tickets');
  });

  return rows;
}

/** Super Admin system dashboard payload after adaptSystemDashboard(). */
function systemAnalyticsRows(data) {
  const rows = [];
  const add = (section, metric, value, unit = '', note = '') => rows.push([section, metric, val(value), unit, note]);
  const u = data.totalUsers || {};
  const kp = data.systemKpis || {};

  add('Users', 'Total users', u.total);
  add('Users', 'Customers', u.customer);
  add('Users', 'Employees', u.employee);
  add('Users', 'Customer service', u.cs);
  add('Users', 'Admins', u.admin);
  add('Users', 'Super admins', u.superAdmin);
  add('Tickets', 'Total tickets', data.totalTickets);
  if (data.previousTotalTickets !== undefined) add('Tickets', 'Total tickets, previous period', data.previousTotalTickets);
  add('Tickets', 'Open backlog', data.activeEscalated, '', 'Raised in the period and still open');
  add('Tickets', 'Escalated tickets', data.escalatedTickets);
  if (data.unassignedTickets !== undefined) add('Tickets', 'Unassigned open tickets', data.unassignedTickets);
  add('Tickets', 'SLA breaches', data.slaBreaches);
  add('Tickets', 'Created today', data.ticketsCreatedToday, '', 'Always today, not filtered by period');
  add('System KPIs', 'Overall SLA compliance', kp.overallSlaCompliance, '%');
  add('System KPIs', 'Overall average CSAT', kp.overallAvgCsat, 'out of 5',
    isPresent(kp.overallAvgCsat) ? '' : 'Customer feedback service did not return a score');
  if (kp.csatResponses !== undefined) add('System KPIs', 'CSAT survey responses', kp.csatResponses);
  if (kp.csatResponseRate !== undefined) add('System KPIs', 'CSAT response rate', kp.csatResponseRate, '%', 'Ratings per resolved ticket');
  add('System KPIs', 'Overall resolution time', kp.overallResolutionTime, 'hours');
  if (kp.avgFirstResponseTime !== undefined) add('System KPIs', 'Average first response time', kp.avgFirstResponseTime, 'hours');

  (data.branchComparison || []).forEach((b) => {
    add(`Branch: ${b.name}`, 'Total tickets', b.totalTickets);
    add(`Branch: ${b.name}`, 'Resolved tickets', b.resolvedTickets);
    add(`Branch: ${b.name}`, 'SLA compliance', b.totalTickets === 0 ? 'No data for this period' : b.slaCompliance, '%');
    add(`Branch: ${b.name}`, 'Average resolution time', b.avgResolutionTime, 'hours');
    add(`Branch: ${b.name}`, 'Average CSAT', b.avgCsat, 'out of 5');
    if (b.healthStatus) add(`Branch: ${b.name}`, 'Health status', b.healthStatus);
  });

  return rows;
}

/** One entry point for both dashboards. Returns Section / Metric / Value / Unit / Note rows. */
export function buildAnalyticsExportRows(data) {
  if (data?.kpis) return branchAnalyticsRows(data);
  if (data?.systemKpis) return systemAnalyticsRows(data);
  return [['Report', 'Dashboard data', UNAVAILABLE, '', 'No dashboard data was loaded when the export was requested']];
}

/** Predictive payload from analytics-service `GET /insights/predictive` (spec 0050; same JSON as before). */
export function buildPredictiveExportRows(data) {
  const rows = [];
  const add = (section, metric, value, unit = '', note = '') => rows.push([section, metric, val(value), unit, note]);

  if (!data || (!data.volume_forecast && !data.recurring_issues && !data.status)) {
    return [['Forecast', 'Predictive data', UNAVAILABLE, '', 'The forecast was not available when the export was requested']];
  }

  const basis = data.historical_basis || {};
  add('Basis', 'Model', basis.model);
  add('Basis', 'Days of history used', basis.days_used, 'days', 'A forecast is an estimate, not a guarantee');
  if (data.status === 'insufficient_data') {
    add('Basis', 'Status', data.message || 'Not enough history for a reliable forecast', '', `At least ${basis.minimum_days_required ?? 14} days are needed`);
  }

  (data.volume_forecast || []).forEach((d) =>
    add('Projected ticket volume', d.date, d.predicted_volume, 'tickets', `Range ${d.lower_bound ?? '?'} to ${d.upper_bound ?? '?'} (${d.day_of_week || ''})`.trim()));

  const trendNote = (t) => {
    const change = isPresent(t.change_percentage) ? `${Number(t.change_percentage) > 0 ? '+' : ''}${Number(t.change_percentage).toFixed(1)}% vs baseline` : '';
    return [change, isPresent(t.baseline_frequency) ? `baseline ${t.baseline_frequency}` : ''].filter(Boolean).join(', ');
  };
  (data.recurring_issues?.categories || []).forEach((t) =>
    add('Rising categories', t.item_name, t.recent_frequency, 'tickets (recent)', trendNote(t)));
  (data.recurring_issues?.machines || []).forEach((t) =>
    add('Rising equipment', t.item_name, t.recent_frequency, 'tickets (recent)', trendNote(t)));

  return rows;
}

const todayStamp = () => new Date().toISOString().split('T')[0];

const formatPeriodString = (period, dateFrom, dateTo) => {
  if (period === 'Custom Range' && dateFrom && dateTo) {
    return `Custom Range (${dateFrom} to ${dateTo})`;
  }
  if (dateFrom && dateTo && period) {
    return `${period} (${dateFrom} to ${dateTo})`;
  }
  return period || 'All Time';
};

function downloadBytes(filename, bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const withExtension = (filename, ext) => filename.replace(/\.(xlsx|csv|pdf)$/i, '') + `.${ext}`;

/**
 * A metric as a real number rounded to one decimal, or null when the server sent nothing.
 * Units live in the column header, so cells never carry "h" or "%" text and stay numeric in Excel.
 */
const metric = (...candidates) => {
  for (const v of candidates) {
    if (!isPresent(v)) continue;
    const n = Number(v);
    if (Number.isFinite(n)) return Math.round(n * 10) / 10;
  }
  return null;
};

/** Turn row objects keyed by header into arrays in header order; array rows pass through. */
const toMatrix = (headers, rows) => rows.map((r) => {
  if (Array.isArray(r)) return r;
  return headers.map((h) => (r[h] !== undefined ? r[h] : (r[h.toLowerCase().replace(/\s+/g, '_')] ?? '')));
});

function buildMeta(filterSummary, recordCount) {
  const generated = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const meta = [
    ['Generated At:', generated],
    ['Branch Scope:', filterSummary.branch || 'All Branches'],
    ['Date Range:', filterSummary.dateRange || 'Standard Period'],
    ['Department:', filterSummary.department || 'All Departments'],
  ];
  if (filterSummary.priority && filterSummary.priority !== 'All') {
    meta.push(['Priority:', filterSummary.priority]);
  }
  meta.push(['Total Records:', String(recordCount)]);
  return meta;
}

/**
 * Structured Excel export: a genuine .xlsx workbook with a title, filter summary,
 * a frozen filterable header row and real numeric cells.
 */
export function exportStructuredExcel(filename, reportTitle, headers, rows, filterSummary = {}) {
  const matrix = toMatrix(headers, rows);
  const bytes = buildXlsx({
    sheetName: 'Report',
    title: reportTitle,
    meta: buildMeta(filterSummary, matrix.length),
    headers,
    rows: matrix,
  });
  downloadBytes(withExtension(filename, 'xlsx'), bytes, XLSX_MIME);
}

export const CSV_MIME = 'text/csv;charset=utf-8';

/**
 * One CSV field. Text that a spreadsheet would run as a formula (leading = + - @, tab or CR) gets a
 * leading apostrophe; real numbers, including negatives, are written as is.
 */
export function csvField(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Plain CSV (header row plus data rows, CRLF line ends) with a UTF-8 BOM so Excel reads accents correctly. */
export function buildCsv(headers, rows) {
  const lines = [headers, ...toMatrix(headers, rows)].map((r) => headers.map((_, i) => csvField(r[i])).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Structured CSV export: plain delimited data with a header row. */
export function exportStructuredCsv(filename, headers, rows) {
  downloadBytes(withExtension(filename, 'csv'), buildCsv(headers, rows), CSV_MIME);
}

const normalizeDashboardOptions = (periodOrOptions, options) => (
  typeof periodOrOptions === 'object' && periodOrOptions !== null
    ? periodOrOptions
    : { period: periodOrOptions, ...options }
);

function departmentDataset(data, opts) {
  // Prefer the rows the Departments tab loaded (same order and search as on screen), then the dashboard payload.
  const fromView = opts.departmentData?.departments;
  const depts = Array.isArray(fromView) && fromView.length
    ? fromView
    : (data?.departments?.departments || (Array.isArray(data?.departments) ? data.departments : null)
      || opts.analyticsData?.departments?.departments || []);

  const headers = ['Department', 'Staff Count', 'Total Tickets', 'Resolved Tickets', 'Open Tickets', 'Overdue Tickets',
    'Avg Resolution (hrs)', 'SLA Compliance (%)', 'CSAT (out of 5)', 'Tickets per Employee', 'Workload Balance'];
  const rows = depts.filter((d) => d && (d.name || d.department)).map((d) => {
    const hasData = d.hasData !== false && d.has_data !== false;
    return [
      d.name || d.department,
      metric(d.employeeCount, d.staff_count, d.staffCount) ?? 0,
      hasData ? (metric(d.totalTicketsHandled, d.total_tickets, d.totalTickets) ?? 0) : null,
      hasData ? metric(d.resolvedCount, d.resolved_tickets, d.resolvedTickets) : null,
      hasData ? (metric(d.openCount, d.open_tickets_count) ?? 0) : null,
      hasData ? (metric(d.overdueCount, d.overdue_tickets_count) ?? 0) : null,
      hasData ? metric(d.avgResolutionTime, d.avg_resolution_hours) : null,
      hasData ? metric(d.slaCompliance, d.sla_compliance_rate) : null,
      hasData ? metric(d.avgCsat, d.csat_score) : null,
      hasData ? metric(d.workloadPerEmployee) : null,
      hasData ? (d.imbalanceLevel || '') : 'No data for this period',
    ];
  });

  return {
    filenameBase: 'SBSI_Department_Performance',
    title: 'Department Performance & Workload Report',
    headers,
    rows,
  };
}

function employeeDataset(data, opts) {
  const fromView = opts.employeeRows;
  const emps = Array.isArray(fromView) && fromView.length
    ? fromView
    : (data?.employee_performance?.employees || data?.employee_performance?.list
      || (Array.isArray(data?.employee_performance) ? data.employee_performance : null)
      || opts.analyticsData?.performance?.employees || []);

  const headers = ['Employee', 'Department', 'Tickets Assigned', 'Resolution Rate (%)', 'Avg Resolution (hrs)',
    'SLA Compliance (%)', 'Reassignment Rate (%)', 'CSAT (out of 5)'];
  const rows = emps.map((e) => {
    const active = e.has_data !== false;
    return [
      e.name || `Employee #${e.employee_id ?? e.id ?? e.emp_id ?? ''}`.trim(),
      e.department || '',
      metric(e.tickets_assigned, e.active_tickets, e.activeTickets, e.open_tickets) ?? 0,
      active ? metric(e.resolution_rate) : null,
      active ? metric(e.average_resolution_hours, e.avg_resolution_hours) : null,
      active ? metric(e.sla_compliance_rate, e.sla_compliance, e.compliance_rate) : null,
      active ? metric(e.reassignment_rate) : null,
      active ? metric(e.csat_score) : null,
    ];
  });

  return {
    filenameBase: 'SBSI_Technician_Performance',
    title: 'Technician Workload & Performance Report',
    headers,
    rows,
  };
}

/**
 * The table both dashboard exports (Excel and CSV) write for the active tab, so the two formats always
 * hold the same rows. Accepts the legacy (data, periodString) call as well as (data, options).
 */
export function buildDashboardExportDataset(data, periodOrOptions = 'Active Period', options = {}) {
  const opts = normalizeDashboardOptions(periodOrOptions, options);
  const activeTab = opts.activeTab || 'overview';
  const filterSummary = {
    branch: opts.branchName || 'All Branches',
    dateRange: formatPeriodString(opts.period, opts.dateFrom, opts.dateTo),
    department: 'All Departments',
  };

  let dataset;
  if (activeTab === 'departments') {
    dataset = departmentDataset(data, opts);
  } else if (activeTab === 'employees') {
    dataset = employeeDataset(data, opts);
  } else {
    dataset = {
      filenameBase: 'SBSI_Operational_Analytics',
      title: 'Operational Analytics Executive Report',
      headers: EXPORT_HEADERS,
      rows: buildAnalyticsExportRows(data),
    };
  }
  return { ...dataset, filterSummary };
}

/** The predictive forecast table shared by the Excel and CSV exports. */
export function buildPredictiveExportDataset(data, periodOrOptions = '') {
  const opts = typeof periodOrOptions === 'object' && periodOrOptions !== null ? periodOrOptions : { period: periodOrOptions };
  return {
    filenameBase: 'Predictive_Analytics',
    title: 'Predictive Analytics Report',
    headers: EXPORT_HEADERS,
    rows: buildPredictiveExportRows(data),
    filterSummary: {
      branch: opts.branchName || 'All Branches',
      dateRange: opts.period || 'Next 7 and 30 days',
      department: 'Branch forecast',
    },
  };
}

const saveExcel = (d) => exportStructuredExcel(`${d.filenameBase}_${todayStamp()}.xlsx`, d.title, d.headers, d.rows, d.filterSummary);
const saveCsv = (d) => exportStructuredCsv(`${d.filenameBase}_${todayStamp()}.csv`, d.headers, d.rows);

/** Excel for the operational dashboards (Branch and System), following the active tab and filters. */
export function exportAnalyticsToExcel(data, periodOrOptions = 'Active Period', options = {}) {
  saveExcel(buildDashboardExportDataset(data, periodOrOptions, options));
}

/** CSV for the operational dashboards (Branch and System): the same rows as the Excel export. */
export function exportAnalyticsToCsv(data, periodOrOptions = 'Active Period', options = {}) {
  saveCsv(buildDashboardExportDataset(data, periodOrOptions, options));
}

/** Excel for the predictive forecast. */
export function exportPredictiveToExcel(data, periodOrOptions = '') {
  saveExcel(buildPredictiveExportDataset(data, periodOrOptions));
}

/** CSV for the predictive forecast. */
export function exportPredictiveToCsv(data, periodOrOptions = '') {
  saveCsv(buildPredictiveExportDataset(data, periodOrOptions));
}

/**
 * Structured PDF Export using jsPDF with proper page layout & headers (TS061)
 */
export function exportStructuredPdf(filename, reportTitle, headers, rows, filterSummary = {}) {
  const cleanFilename = filename.replace(/\.(pdf|csv|xlsx)$/i, '') + '.pdf';
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const dateStr = new Date().toISOString().replace('T', ' ').substring(0, 19);

  const pageWidth = 297;
  const pageHeight = 210;
  const margin = 14;
  let currentY = 18;

  // Header Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(37, 37, 120); // Brand primary
  doc.text(reportTitle, margin, currentY);

  currentY += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generated on: ${dateStr} | Enterprise IT Service Desk`, margin, currentY);

  // Filter Summary Box
  currentY += 5;
  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, currentY, pageWidth - margin * 2, 12, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(30, 41, 59);
  const filterText = `Filters: Branch Scope: [${filterSummary.branch || 'All'}] | Range: [${filterSummary.dateRange || 'All'}] | Dept: [${filterSummary.department || 'All'}]`;
  doc.text(filterText, margin + 4, currentY + 7);

  // Table Setup
  currentY += 18;
  const colWidth = (pageWidth - margin * 2) / headers.length;

  // Draw Table Headers
  doc.setFillColor(37, 37, 120);
  doc.rect(margin, currentY, pageWidth - margin * 2, 8, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(255, 255, 255);

  headers.forEach((h, idx) => {
    doc.text(String(h), margin + idx * colWidth + 2, currentY + 5.5);
  });

  currentY += 8;

  // Draw Rows
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(30, 41, 59);

  let pageNum = 1;

  rows.forEach((r, rowIdx) => {
    if (currentY + 7 > pageHeight - 15) {
      // Add page break
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(148, 163, 184);
      doc.text(`Page ${pageNum}`, pageWidth - margin - 15, pageHeight - 8);

      doc.addPage();
      pageNum++;
      currentY = 16;

      // Repeat Table Header
      doc.setFillColor(37, 37, 120);
      doc.rect(margin, currentY, pageWidth - margin * 2, 8, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      headers.forEach((h, idx) => {
        doc.text(String(h), margin + idx * colWidth + 2, currentY + 5.5);
      });
      currentY += 8;
    }

    // Row alternating background
    if (rowIdx % 2 === 0) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, currentY, pageWidth - margin * 2, 7, 'F');
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(30, 41, 59);

    headers.forEach((h, colIdx) => {
      const val = r[h] !== undefined ? r[h] : (r[h.toLowerCase().replace(/\s+/g, '_')] ?? '');
      const text = String(val).substring(0, 32);
      doc.text(text, margin + colIdx * colWidth + 2, currentY + 4.8);
    });

    currentY += 7;
  });

  // Footer page number
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text(`Page ${pageNum}`, pageWidth - margin - 15, pageHeight - 8);

  doc.save(cleanFilename);
}
