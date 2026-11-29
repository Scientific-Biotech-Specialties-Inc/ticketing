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

const ensureXlsx = (filename) => filename.replace(/\.(xlsx|csv|pdf)$/i, '') + '.xlsx';

/**
 * Structured Excel export (spec 0029 AC-16): a genuine .xlsx workbook with a title, filter summary,
 * a frozen filterable header row and real numeric cells.
 */
export function exportStructuredExcel(filename, reportTitle, headers, rows, filterSummary = {}) {
  const generated = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const matrix = rows.map((r) => {
    if (Array.isArray(r)) return r;
    return headers.map((h) => (r[h] !== undefined ? r[h] : (r[h.toLowerCase().replace(/\s+/g, '_')] ?? '')));
  });

  const meta = [
    ['Generated At:', generated],
    ['Branch Scope:', filterSummary.branch || 'All Branches'],
    ['Date Range:', filterSummary.dateRange || 'Standard Period'],
    ['Department:', filterSummary.department || 'All Departments'],
  ];
  if (filterSummary.priority && filterSummary.priority !== 'All') {
    meta.push(['Priority:', filterSummary.priority]);
  }
  meta.push(['Total Records:', String(matrix.length)]);

  const bytes = buildXlsx({
    sheetName: 'Report',
    title: reportTitle,
    meta,
    headers,
    rows: matrix,
  });
  downloadBytes(ensureXlsx(filename), bytes, XLSX_MIME);
}

/** Excel for the operational dashboards (Branch and System) - Dynamic & Filter-Aware. */
export function exportAnalyticsToExcel(data, periodOrOptions = 'Active Period', options = {}) {
  const opts = typeof periodOrOptions === 'object' && periodOrOptions !== null
    ? periodOrOptions
    : { period: periodOrOptions, ...options };

  const activeTab = opts.activeTab || 'overview';
  const periodText = formatPeriodString(opts.period, opts.dateFrom, opts.dateTo);
  const branchName = opts.branchName || 'Main Branch';

  if (activeTab === 'departments') {
    const headers = ['Department', 'Staff Count', 'Total Tickets', 'Resolved Tickets', 'Open Tickets', 'Overdue Tickets', 'Avg Resolution (hrs)', 'SLA Compliance (%)'];
    const depts = data?.departments?.departments || data?.departments || opts.analyticsData?.departments?.departments || [];
    const matrix = depts.map((d) => [
      d.department || d.name || 'Unassigned',
      Number(d.staff_count ?? d.staffCount ?? 0),
      Number(d.total_tickets ?? d.totalTickets ?? 0),
      Number(d.resolved_tickets ?? d.resolvedTickets ?? 0),
      Number(d.open_tickets_count ?? d.openCount ?? 0),
      Number(d.overdue_tickets_count ?? d.overdueCount ?? 0),
      isPresent(d.avg_resolution_hours) ? `${Number(d.avg_resolution_hours).toFixed(1)}h` : (d.avgResolutionTime ? `${d.avgResolutionTime}h` : '—'),
      isPresent(d.sla_compliance_rate) ? `${Number(d.sla_compliance_rate).toFixed(1)}%` : (d.slaCompliance != null ? `${d.slaCompliance}%` : '—'),
    ]);
    exportStructuredExcel(`SBSI_Department_Performance_${todayStamp()}.xlsx`, 'Department Performance & Workload Report', headers, matrix, {
      branch: branchName,
      dateRange: periodText,
      department: 'All Departments',
    });
    return;
  }

  if (activeTab === 'employees') {
    const headers = ['Technician Name', 'Department', 'Role', 'Active Tickets', 'Resolved Tickets', 'Total Handled', 'SLA Compliance (%)', 'Avg Resolution (hrs)'];
    const emps = data?.employee_performance?.employees || data?.employee_performance?.list || (Array.isArray(data?.employee_performance) ? data.employee_performance : []) || opts.analyticsData?.performance?.employees || [];
    const matrix = emps.map((emp) => [
      emp.name || `Employee #${emp.id || emp.emp_id}`,
      emp.department || 'Service',
      emp.role || emp.technical_role || 'Technician',
      Number(emp.active_tickets ?? emp.activeTickets ?? emp.open_tickets ?? 0),
      Number(emp.resolved_tickets ?? emp.resolvedTickets ?? 0),
      Number(emp.active_tickets ?? emp.activeTickets ?? emp.open_tickets ?? 0) + Number(emp.resolved_tickets ?? emp.resolvedTickets ?? 0),
      isPresent(emp.sla_compliance_rate) ? `${Number(emp.sla_compliance_rate).toFixed(1)}%` : (isPresent(emp.compliance_rate) ? `${Number(emp.compliance_rate).toFixed(1)}%` : '—'),
      isPresent(emp.avg_resolution_hours) ? `${Number(emp.avg_resolution_hours).toFixed(1)}h` : (isPresent(emp.avg_resolution_time) ? `${emp.avg_resolution_time}h` : '—'),
    ]);
    exportStructuredExcel(`SBSI_Technician_Performance_${todayStamp()}.xlsx`, 'Technician Workload & Performance Report', headers, matrix, {
      branch: branchName,
      dateRange: periodText,
      department: 'All Departments',
    });
    return;
  }

  // Default Overview
  const rows = buildAnalyticsExportRows(data).map(([section, metric, value, unit, note]) => ({
    Section: section, Metric: metric, Value: value, Unit: unit, Note: note,
  }));
  exportStructuredExcel(`SBSI_Operational_Analytics_${todayStamp()}.xlsx`, 'Operational Analytics Executive Report', EXPORT_HEADERS, rows, {
    branch: branchName,
    dateRange: periodText,
    department: 'All Departments',
  });
}

/** Excel for the predictive forecast. */
export function exportPredictiveToExcel(data, period = '') {
  const rows = buildPredictiveExportRows(data).map(([section, metric, value, unit, note]) => ({
    Section: section, Metric: metric, Value: value, Unit: unit, Note: note,
  }));
  exportStructuredExcel(`Predictive_Analytics_${todayStamp()}.xlsx`, 'Predictive Analytics Report', EXPORT_HEADERS, rows, {
    dateRange: period || 'Next 7 and 30 days',
    department: 'Branch forecast',
  });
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
