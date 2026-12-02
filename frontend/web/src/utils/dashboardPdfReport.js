import { jsPDF } from 'jspdf';
import sbsiLogoUrl from '@/assets/SBSI1.png';
import { describeRange, previousPeriodLabel } from './dashboardRange';

export const PDF_EXPORT_ERROR = "Couldn't create the PDF. Try again or use Excel.";

// Ink on white: color is reserved for the title rule and for figures that miss their target.
const COLOR = {
  primary: [37, 37, 120],
  text: [30, 41, 59],
  muted: [100, 116, 139],
  rule: [226, 232, 240],
  danger: [190, 18, 60],
};

const SLA_TARGET = 90;
const LOGO_ASPECT = 540 / 235;

const A4_LANDSCAPE = { width: 297, height: 210, margin: 14 };

const isPresent = (v) =>
  v !== null && v !== undefined && v !== '' && !(typeof v === 'number' && Number.isNaN(v));

const formatDate = (date) =>
  date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const formatTimestamp = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${formatDate(date)}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const formatIsoDate = (iso) => {
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(iso) : formatDate(date);
};

const todayStamp = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const slugifyFilenamePart = (value, fallback = 'All_Branches') => {
  const cleaned = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
};

const resolveActorName = (user) => {
  if (!user) return '';
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return user.name || fullName || user.email || '';
};

const formatSyncNote = (syncStatus) => {
  if (!syncStatus) return '';
  if (syncStatus.state === 'error') return 'Last data sync reported an error';
  const syncedAt = syncStatus.last_synced_at ? new Date(syncStatus.last_synced_at) : null;
  return syncedAt && !Number.isNaN(syncedAt.getTime()) ? `Data synced ${formatTimestamp(syncedAt)}` : '';
};

/**
 * Loads the brand logo into a PNG data URL when running in a real browser.
 * Returns null in headless/test environments without failing the report export.
 */
async function loadLogoDataUrl(src = sbsiLogoUrl) {
  if (typeof window === 'undefined' || typeof Image === 'undefined' || !src) return null;
  // jsdom does not decode PNGs into canvas pixels cleanly; skip quickly if canvas 2D is absent.
  try {
    const probe = document.createElement('canvas');
    if (typeof probe.getContext !== 'function' || !probe.getContext('2d')) return null;
  } catch {
    return null;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    const timer = setTimeout(() => finish(null), 600);
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width || 120;
          canvas.height = img.naturalHeight || img.height || 120;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          finish(canvas.toDataURL('image/png'));
        } catch {
          finish(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      img.src = src;
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/**
 * Extracts high-resolution PNG snapshots of live Chart.js canvases tagged with
 * `data-pdf-chart` inside the given container, composited onto a solid white background.
 */
export function extractChartSnapshots(containerId, orderedKeys = null) {
  if (typeof document === 'undefined' || !containerId) return [];
  const root = document.getElementById(containerId);
  if (!root) return [];

  const nodes = Array.from(root.querySelectorAll('[data-pdf-chart]'));
  const byKey = new Map();

  nodes.forEach((node) => {
    const key = node.getAttribute('data-pdf-chart');
    if (!key) return;
    const canvas = node.querySelector('canvas');
    if (!canvas || !canvas.width || !canvas.height) return;

    let imageDataUrl = null;
    try {
      // Composite transparent Chart.js canvas over white so JPEG/PNG edges never look dark.
      const offscreen = document.createElement('canvas');
      offscreen.width = canvas.width;
      offscreen.height = canvas.height;
      const ctx = offscreen.getContext && offscreen.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, offscreen.width, offscreen.height);
        ctx.drawImage(canvas, 0, 0);
        imageDataUrl = offscreen.toDataURL('image/png', 1.0);
      } else if (typeof canvas.toDataURL === 'function') {
        imageDataUrl = canvas.toDataURL('image/png', 1.0);
      }
    } catch {
      imageDataUrl = null;
    }

    if (!imageDataUrl || !imageDataUrl.startsWith('data:image/')) return;

    byKey.set(key, {
      key,
      title: node.getAttribute('data-pdf-chart-title') || key,
      imageDataUrl,
      aspectRatio: canvas.width / canvas.height,
    });
  });

  if (Array.isArray(orderedKeys) && orderedKeys.length > 0) {
    return orderedKeys.map((k) => byKey.get(k)).filter(Boolean);
  }
  return Array.from(byKey.values());
}

function wrapText(doc, text, maxWidthMm, fallbackCharsPerLine = 24) {
  const str = String(text ?? '');
  if (!str) return [''];
  if (typeof doc.splitTextToSize === 'function') {
    const lines = doc.splitTextToSize(str, Math.max(8, maxWidthMm));
    return Array.isArray(lines) && lines.length > 0 ? lines : [str];
  }
  const chunks = [];
  for (let i = 0; i < str.length; i += fallbackCharsPerLine) {
    chunks.push(str.slice(i, i + fallbackCharsPerLine));
  }
  return chunks.length > 0 ? chunks : [str];
}

/**
 * A4 landscape report builder: a letterhead, a row of headline figures, ruled tables and charts,
 * with automatic pagination and table headers repeated across pages.
 */
class PdfReportBuilder {
  constructor({ title, scopeLabel, periodLabel }) {
    this.doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    this.pageWidth = A4_LANDSCAPE.width;
    this.pageHeight = A4_LANDSCAPE.height;
    this.margin = A4_LANDSCAPE.margin;
    this.contentWidth = this.pageWidth - this.margin * 2;
    this.bottomLimit = this.pageHeight - 15;
    this.y = this.margin;
    this.title = title;
    this.scopeLabel = scopeLabel;
    this.periodLabel = periodLabel;
  }

  write(text, x, y, { size = 8, bold = false, color = COLOR.text, align = 'left' } = {}) {
    this.doc.setFont('helvetica', bold ? 'bold' : 'normal');
    this.doc.setFontSize(size);
    this.doc.setTextColor(...color);
    this.doc.text(text, x, y, { align });
  }

  /** Line breaks depend on the font in use, so it is set before measuring. */
  wrap(text, maxWidthMm, { size = 8, bold = false } = {}) {
    this.doc.setFont('helvetica', bold ? 'bold' : 'normal');
    this.doc.setFontSize(size);
    return wrapText(this.doc, text, maxWidthMm, Math.max(8, Math.floor(maxWidthMm / 1.5)));
  }

  line(x1, y1, x2, y2, color = COLOR.rule, weight = 0.2) {
    this.doc.setDrawColor(...color);
    this.doc.setLineWidth(weight);
    this.doc.line(x1, y1, x2, y2);
  }

  ensureSpace(neededMm, onPageBreak) {
    if (this.y + neededMm <= this.bottomLimit) return false;
    this.doc.addPage();
    this.drawRunningHeader();
    if (typeof onPageBreak === 'function') onPageBreak();
    return true;
  }

  drawRunningHeader() {
    const right = this.pageWidth - this.margin;
    this.write(this.title, this.margin, 11, { bold: true });
    this.write(`${this.scopeLabel}, ${this.periodLabel}`, right, 11, { color: COLOR.muted, align: 'right' });
    this.line(this.margin, 13.5, right, 13.5);
    this.y = 19;
  }

  drawLetterhead({ details = [], logoDataUrl = null }) {
    const right = this.pageWidth - this.margin;
    const logoHeight = 11;
    const drawWordmark = () => this.write('SBSI', this.margin, 18, { size: 16, bold: true, color: COLOR.primary });

    if (logoDataUrl) {
      try {
        this.doc.addImage(logoDataUrl, 'PNG', this.margin, 10, logoHeight * LOGO_ASPECT, logoHeight);
      } catch {
        drawWordmark();
      }
    } else {
      drawWordmark();
    }

    details.filter(Boolean).forEach((detail, idx) => {
      this.write(detail, right, 13 + idx * 4.2, { color: COLOR.muted, align: 'right' });
    });

    this.write(this.title, this.margin, 31, { size: 17, bold: true });
    this.write(`${this.scopeLabel}, ${this.periodLabel}`, this.margin, 37, { size: 9.5, color: COLOR.muted });
    this.line(this.margin, 41, right, 41, COLOR.primary, 0.6);
    this.y = 48;
  }

  /** `minContentMm` keeps a heading on the same page as the start of what it introduces. */
  drawSectionHeader(title, minContentMm = 16) {
    this.ensureSpace(8 + minContentMm);
    this.write(title, this.margin, this.y + 3.5, { size: 11, bold: true });
    this.y += 8;
  }

  /** Headline figures set side by side, separated by hairlines. */
  drawFigures(figures) {
    if (!Array.isArray(figures) || figures.length === 0) return;
    const height = 19;
    this.ensureSpace(height + 4);

    const columnWidth = this.contentWidth / figures.length;
    figures.forEach((figure, idx) => {
      const x = this.margin + idx * columnWidth;
      const textX = idx === 0 ? x : x + 4;
      const maxWidth = columnWidth - 6;

      if (idx > 0) this.line(x, this.y, x, this.y + height - 2);

      this.write(String(figure.label), textX, this.y + 3, { color: COLOR.muted });
      const value = String(figure.value ?? 'Unavailable');
      const size = value.length > 14 ? 11 : 15;
      this.write(this.wrap(value, maxWidth, { size, bold: true })[0], textX, this.y + 10.5, {
        size,
        bold: true,
        color: figure.alert ? COLOR.danger : COLOR.text,
      });
      if (figure.note) {
        this.wrap(String(figure.note), maxWidth, { size: 7 })
          .slice(0, 2)
          .forEach((noteLine, lineIdx) => {
            this.write(noteLine, textX, this.y + 15.2 + lineIdx * 3.2, { size: 7, color: COLOR.muted });
          });
      }
    });

    this.y += height + 7;
  }

  /** Ruled data table. Pass boxX/boxWidth to place it in one half of the page. */
  drawTable({
    title = '',
    columns = [],
    rows = [],
    summaryRow = null,
    emptyMessage = 'No records for this period.',
    boxX = null,
    boxWidth = null,
  }) {
    const startX = boxX ?? this.margin;
    const totalW = boxWidth ?? this.contentWidth;

    if (title) this.drawSectionHeader(title);

    const totalConfigured = columns.reduce((sum, c) => sum + (c.width || 1), 0) || 1;
    const colWidths = columns.map((c) => ((c.width || 1) / totalConfigured) * totalW);

    // Outer columns sit flush with the table edges so their text lines up with the headings above.
    const textX = (idx, x) => {
      if (columns[idx].align === 'right') return x + colWidths[idx] - (idx === columns.length - 1 ? 0 : 2.5);
      return x + (idx === 0 ? 0 : 2.5);
    };

    const drawHeaderRow = () => {
      let cx = startX;
      columns.forEach((col, idx) => {
        this.write(String(col.label), textX(idx, cx), this.y + 3.8, {
          size: 7.8,
          bold: true,
          color: COLOR.muted,
          align: col.align || 'left',
        });
        cx += colWidths[idx];
      });
      this.y += 6;
      this.line(startX, this.y, startX + totalW, this.y, COLOR.text, 0.3);
    };

    this.ensureSpace(14);
    drawHeaderRow();

    if (!rows || rows.length === 0) {
      this.write(emptyMessage, startX, this.y + 5, { color: COLOR.muted });
      this.y += 14;
      return;
    }

    const renderRow = (row, isSummary = false) => {
      const cells = columns.map((col, idx) => {
        const raw = Array.isArray(row) ? row[idx] : row?.[col.key];
        const text = isPresent(raw) ? String(raw) : '—';
        const maxW = Math.max(8, colWidths[idx] - 4);
        return this.wrap(text, maxW, { bold: isSummary }).slice(0, 2);
      });

      const maxLines = Math.max(1, ...cells.map((lines) => lines.length));
      const rowHeight = 6.4 + (maxLines - 1) * 3.4;

      this.ensureSpace(rowHeight + 1, drawHeaderRow);
      if (isSummary) this.line(startX, this.y, startX + totalW, this.y, COLOR.text, 0.3);

      let cx = startX;
      cells.forEach((lines, idx) => {
        const col = columns[idx];
        const color = (!isSummary && col.colorFn?.(row)) || COLOR.text;
        lines.forEach((cellLine, lineIdx) => {
          this.write(cellLine, textX(idx, cx), this.y + 4.3 + lineIdx * 3.4, {
            bold: isSummary,
            color,
            align: col.align || 'left',
          });
        });
        cx += colWidths[idx];
      });

      this.y += rowHeight;
      if (!isSummary) this.line(startX, this.y, startX + totalW, this.y);
    };

    rows.forEach((row) => renderRow(row));
    if (summaryRow) renderRow(summaryRow, true);

    this.y += 8;
  }

  /**
   * Pairs two compact tables side-by-side when both fit in a single page slice;
   * falls back to sequential stacking if either table is long.
   */
  drawSideBySideTables(leftConfig, rightConfig) {
    const maxRows = Math.max(leftConfig.rows?.length || 0, rightConfig.rows?.length || 0);
    if (maxRows > 8) {
      this.drawTable(leftConfig);
      this.drawTable(rightConfig);
      return;
    }

    // Heading, column row, data rows and a total row, assuming a few rows wrap onto a second line.
    this.ensureSpace(24 + (maxRows + 1) * 8);

    const gap = 10;
    const halfW = (this.contentWidth - gap) / 2;
    const startY = this.y;

    const drawHalf = (config, x) => {
      this.y = startY;
      this.write(config.title, x, this.y + 3.5, { size: 11, bold: true });
      this.y += 8;
      this.drawTable({ ...config, title: '', boxX: x, boxWidth: halfW });
      return this.y;
    };

    const leftEndY = drawHalf(leftConfig, this.margin);
    const rightEndY = drawHalf(rightConfig, this.margin + halfW + gap);
    this.y = Math.max(leftEndY, rightEndY);
  }

  drawChartGrid(chartSnapshots, sectionTitle = 'Charts') {
    if (!Array.isArray(chartSnapshots) || chartSnapshots.length === 0) return;

    const gap = 10;
    const cellW = (this.contentWidth - gap) / 2;
    const cellH = 66;

    this.drawSectionHeader(sectionTitle, cellH);

    for (let i = 0; i < chartSnapshots.length; i += 2) {
      this.ensureSpace(cellH);
      const rowY = this.y;

      chartSnapshots.slice(i, i + 2).forEach((chart, idx) => {
        const x = this.margin + idx * (cellW + gap);
        this.write(chart.title, x, rowY + 3.5, { size: 8.5, bold: true });

        const plotY = rowY + 7;
        const plotMaxH = cellH - 12;
        const ratio = chart.aspectRatio > 0 ? chart.aspectRatio : 2.1;
        let drawW = cellW;
        let drawH = drawW / ratio;
        if (drawH > plotMaxH) {
          drawH = plotMaxH;
          drawW = drawH * ratio;
        }

        try {
          this.doc.addImage(chart.imageDataUrl, 'PNG', x + (cellW - drawW) / 2, plotY, drawW, drawH);
        } catch {
          this.write('Chart could not be included.', x, plotY + 5, { color: COLOR.muted });
        }
      });

      this.y += cellH;
    }
    this.y += 3;
  }

  finalizeAndSave(filename) {
    const totalPages = this.doc.internal.getNumberOfPages();
    const right = this.pageWidth - this.margin;

    for (let page = 1; page <= totalPages; page++) {
      this.doc.setPage(page);
      this.write('SBSI IT Service Desk', this.margin, this.pageHeight - 7, { size: 7.5, color: COLOR.muted });
      this.write(`Page ${page} of ${totalPages}`, right, this.pageHeight - 7, { size: 7.5, color: COLOR.muted, align: 'right' });
    }

    this.doc.save(filename);
  }
}

const isBelowTarget = (rate) => isPresent(rate) && Number(rate) < SLA_TARGET;

const slaColor = (row) => (isBelowTarget(row.rawSla) ? COLOR.danger : null);

/**
 * Generates the PDF report for the SuperAdmin Organization Overview.
 */
export async function exportSuperAdminDashboardPdf({
  dashboardData,
  operationalData = null,
  sortedBranches = null,
  range,
  branchName = 'All Branches',
  syncStatus = null,
  user = null,
  containerId = 'superadmin-system-dashboard',
} = {}) {
  try {
    const generatedAt = formatTimestamp();
    const periodLabel = range ? describeRange(range) : (dashboardData?.period || 'Active Period');
    const logoDataUrl = await loadLogoDataUrl();
    const actor = resolveActorName(user);

    const builder = new PdfReportBuilder({
      title: 'Organization Overview',
      scopeLabel: branchName,
      periodLabel,
    });

    builder.drawLetterhead({
      logoDataUrl,
      details: [
        `Generated ${generatedAt}`,
        actor && `Prepared by ${actor}`,
        formatSyncNote(syncStatus),
      ],
    });

    // Headline figures
    const kpis = dashboardData?.systemKpis || {};
    const prev = dashboardData?.previousTotalTickets;
    let deltaText = `${dashboardData?.ticketsCreatedToday ?? 0} created today`;
    if (prev != null && prev > 0 && dashboardData?.totalTickets != null) {
      const pct = Math.round(((dashboardData.totalTickets - prev) / prev) * 100);
      deltaText = `${pct >= 0 ? '+' : ''}${pct}% vs ${previousPeriodLabel(range || { rangeId: '7d' })}`;
    }

    const csatVal = !kpis.csatAvailable
      ? 'Unavailable'
      : kpis.overallAvgCsat != null
      ? `${kpis.overallAvgCsat} / 5.0`
      : 'No ratings';
    const csatNote = !kpis.csatAvailable
      ? 'Feedback service unavailable'
      : kpis.csatResponses
      ? `${kpis.csatResponses} surveys${kpis.csatResponseRate != null ? ` (${Math.round(kpis.csatResponseRate)}% response)` : ''}`
      : 'No surveys in period';

    builder.drawFigures([
      {
        label: 'Total tickets',
        value: isPresent(dashboardData?.totalTickets) ? dashboardData.totalTickets : 'Unavailable',
        note: deltaText,
      },
      {
        label: 'Open backlog',
        value: isPresent(dashboardData?.activeEscalated) ? dashboardData.activeEscalated : 'Unavailable',
        note: `${dashboardData?.escalatedTickets ?? 0} escalated${dashboardData?.unassignedTickets != null ? `, ${dashboardData.unassignedTickets} unassigned` : ''}`,
      },
      {
        label: 'SLA compliance',
        value: kpis.overallSlaCompliance != null ? `${kpis.overallSlaCompliance}%` : 'Unavailable',
        note: `${dashboardData?.slaBreaches ?? 0} breaches, target ${SLA_TARGET}%`,
        alert: isBelowTarget(kpis.overallSlaCompliance),
      },
      {
        label: 'Average resolution time',
        value: kpis.overallResolutionTime != null ? `${kpis.overallResolutionTime} hrs` : 'Unavailable',
        note: kpis.avgFirstResponseTime != null ? `First response ${kpis.avgFirstResponseTime} hrs` : 'No first responses recorded',
      },
      { label: 'Average CSAT', value: csatVal, note: csatNote },
    ]);

    // Branch performance
    const branches = Array.isArray(sortedBranches)
      ? sortedBranches
      : (dashboardData?.branchComparison || []);

    const branchRows = branches.map((b) => ({
      name: b.code ? `${b.name} (${b.code})` : b.name,
      totalTickets: b.totalTickets ?? 0,
      activeTickets: b.activeTickets ?? 0,
      resolvedTickets: b.resolvedTickets ?? 0,
      slaBreaches: b.slaBreaches ?? 0,
      slaCompliance: b.totalTickets === 0 || b.slaCompliance == null ? '—' : `${b.slaCompliance}%`,
      rawSla: b.totalTickets === 0 ? null : b.slaCompliance,
      avgResolutionTime: b.avgResolutionTime != null ? `${b.avgResolutionTime} hrs` : '—',
      avgCsat: b.avgCsat != null ? `${b.avgCsat} / 5.0` : '—',
      healthStatus: b.healthStatus || 'No Data',
    }));

    const branchSummaryRow = branches.length > 0
      ? {
          name: 'All listed branches',
          totalTickets: branches.reduce((s, b) => s + Number(b.totalTickets || 0), 0),
          activeTickets: branches.reduce((s, b) => s + Number(b.activeTickets || 0), 0),
          resolvedTickets: branches.reduce((s, b) => s + Number(b.resolvedTickets || 0), 0),
          slaBreaches: branches.reduce((s, b) => s + Number(b.slaBreaches || 0), 0),
          slaCompliance: kpis.overallSlaCompliance != null ? `${kpis.overallSlaCompliance}%` : '—',
          avgResolutionTime: kpis.overallResolutionTime != null ? `${kpis.overallResolutionTime} hrs` : '—',
          avgCsat: kpis.overallAvgCsat != null ? `${kpis.overallAvgCsat} / 5.0` : '—',
          healthStatus: ' ',
        }
      : null;

    builder.drawTable({
      title: 'Branch performance',
      columns: [
        { key: 'name', label: 'Branch', width: 62 },
        { key: 'totalTickets', label: 'Total', width: 22, align: 'right' },
        { key: 'activeTickets', label: 'Open', width: 22, align: 'right' },
        { key: 'resolvedTickets', label: 'Resolved', width: 24, align: 'right' },
        { key: 'slaBreaches', label: 'Breaches', width: 24, align: 'right' },
        { key: 'slaCompliance', label: 'SLA', width: 24, align: 'right', colorFn: slaColor },
        { key: 'avgResolutionTime', label: 'Avg resolution', width: 30, align: 'right' },
        { key: 'avgCsat', label: 'CSAT', width: 26, align: 'right' },
        { key: 'healthStatus', label: 'Health', width: 35 },
      ],
      rows: branchRows,
      summaryRow: branchSummaryRow,
      emptyMessage: 'No branch records for this scope.',
    });

    // Accounts and ticket status
    const users = dashboardData?.totalUsers || {};
    const statusDist = operationalData?.status_distribution || {};
    const userRows = [
      { role: 'Customers', count: users.customer ?? 0 },
      { role: 'Employees', count: users.employee ?? 0 },
      { role: 'Customer service', count: users.cs ?? 0 },
      { role: 'Admins', count: users.admin ?? 0 },
      { role: 'Super admins', count: users.superAdmin ?? 0 },
    ];
    const statusRows = [
      { status: 'Open', count: statusDist.open ?? 0 },
      { status: 'In Progress', count: statusDist.inProgress ?? 0 },
      { status: 'Resolved', count: statusDist.resolved ?? 0 },
      { status: 'Closed', count: statusDist.closed ?? 0 },
    ];

    builder.drawSideBySideTables(
      {
        title: 'Accounts by role',
        columns: [
          { key: 'role', label: 'Role', width: 70 },
          { key: 'count', label: 'Accounts', width: 30, align: 'right' },
        ],
        rows: userRows,
        summaryRow: { role: 'Total', count: users.total ?? 0 },
      },
      {
        title: 'Tickets by status',
        columns: [
          { key: 'status', label: 'Status', width: 70 },
          { key: 'count', label: 'Tickets', width: 30, align: 'right' },
        ],
        rows: statusRows,
        summaryRow: {
          status: 'Total',
          count: operationalData?.kpis?.total_tickets ?? dashboardData?.totalTickets ?? 0,
        },
      }
    );

    // Charts, captured from the live canvases without their on-screen controls
    builder.drawChartGrid(extractChartSnapshots(containerId, ['trends', 'sla', 'csat', 'recurring']));

    // Recurring issues
    const recurring = operationalData?.recurring_issues || {};
    const topCats = (recurring.top_categories || []).slice(0, 8).map((c, idx) => ({
      rank: idx + 1,
      name: c.label || c.name || 'Unspecified',
      count: c.count ?? 0,
      share: isPresent(c.percentage) ? `${c.percentage}%` : '—',
    }));
    const topEquip = (recurring.top_equipment || []).slice(0, 8).map((m, idx) => ({
      rank: idx + 1,
      name: m.label || m.name || 'Unspecified',
      count: m.count ?? 0,
      share: isPresent(m.percentage) ? `${m.percentage}%` : '—',
    }));

    if (topCats.length > 0 || topEquip.length > 0) {
      builder.drawSideBySideTables(
        {
          title: 'Most frequent categories',
          columns: [
            { key: 'rank', label: '#', width: 7 },
            { key: 'name', label: 'Category', width: 56 },
            { key: 'count', label: 'Tickets', width: 16, align: 'right' },
            { key: 'share', label: 'Share', width: 16, align: 'right' },
          ],
          rows: topCats,
          emptyMessage: 'No recurring categories in this period.',
        },
        {
          title: 'Most affected equipment',
          columns: [
            { key: 'rank', label: '#', width: 7 },
            { key: 'name', label: 'Equipment', width: 56 },
            { key: 'count', label: 'Tickets', width: 16, align: 'right' },
            { key: 'share', label: 'Share', width: 16, align: 'right' },
          ],
          rows: topEquip,
          emptyMessage: 'No recurring equipment in this period.',
        }
      );
    }

    const filename = `SBSI_Organization_Overview_${slugifyFilenamePart(branchName)}_${todayStamp()}.pdf`;
    builder.finalizeAndSave(filename);
  } catch (err) {
    console.error('SuperAdmin PDF export failed:', err);
    throw new Error(PDF_EXPORT_ERROR, { cause: err });
  }
}

const TAB_TITLES = {
  overview: 'Branch Overview',
  departments: 'Department Performance',
  employees: 'Employee Performance',
  predictive: 'Predictive Analytics',
};

/**
 * Generates the PDF report for the Branch Admin (or SuperAdmin-scoped) dashboard.
 */
export async function exportAdminDashboardPdf({
  activeTab = 'overview',
  dashboardData = null,
  analyticsData = null,
  departmentData = null,
  employeeRows = null,
  branchName = 'Main Branch',
  period = 'Last 7 Days',
  dateFrom = '',
  dateTo = '',
  user = null,
  containerId = null,
} = {}) {
  try {
    const generatedAt = formatTimestamp();
    const dates = dateFrom && dateTo ? `${formatIsoDate(dateFrom)} to ${formatIsoDate(dateTo)}` : '';
    let periodLabel = period;
    if (dates) periodLabel = period === 'Custom Range' ? dates : `${period} (${dates})`;
    // The forecast looks forward, so the dashboard's date filter does not describe it.
    if (activeTab === 'predictive') periodLabel = 'Forecast';
    const logoDataUrl = await loadLogoDataUrl();
    const actor = resolveActorName(user);
    const targetContainerId = containerId || (activeTab === 'predictive' ? 'predictive-analytics-report' : 'admin-analytics-report');

    const builder = new PdfReportBuilder({
      title: TAB_TITLES[activeTab] || TAB_TITLES.overview,
      scopeLabel: branchName,
      periodLabel,
    });

    builder.drawLetterhead({
      logoDataUrl,
      details: [`Generated ${generatedAt}`, actor && `Prepared by ${actor}`],
    });

    if (activeTab === 'departments') {
      renderDepartmentsPdf(builder, departmentData, dashboardData, targetContainerId);
    } else if (activeTab === 'employees') {
      renderEmployeesPdf(builder, employeeRows, dashboardData);
    } else if (activeTab === 'predictive') {
      renderPredictivePdf(builder, analyticsData, targetContainerId);
    } else {
      renderOverviewPdf(builder, dashboardData, analyticsData, targetContainerId);
    }

    const tabSlug = slugifyFilenamePart(activeTab, 'Overview');
    const branchSlug = slugifyFilenamePart(branchName, 'Branch');
    const filename = `SBSI_Branch_${tabSlug}_${branchSlug}_${todayStamp()}.pdf`;
    builder.finalizeAndSave(filename);
  } catch (err) {
    console.error('Admin dashboard PDF export failed:', err);
    throw new Error(PDF_EXPORT_ERROR, { cause: err });
  }
}

function renderOverviewPdf(builder, dashboardData, analyticsData, containerId) {
  const k = dashboardData?.kpis || {};
  const activeEmps = k.active_employees_count ?? analyticsData?.performance?.active_employees_count ?? 0;
  const csatText = k.csat_available === false
    ? 'Unavailable'
    : k.csat_score != null
    ? `${Number(k.csat_score).toFixed(1)} / 5.0`
    : 'No data';

  builder.drawFigures([
    { label: 'Total tickets', value: isPresent(k.total_tickets) ? k.total_tickets : 'No data', note: `${k.resolved_tickets ?? 0} resolved, ${k.open_tickets ?? 0} open` },
    { label: 'SLA compliance', value: k.sla_compliance_rate != null ? `${k.sla_compliance_rate}%` : 'No data', note: `${k.sla_met_count ?? 0} met, ${k.sla_breached_count ?? 0} breached`, alert: isBelowTarget(k.sla_compliance_rate) },
    { label: 'Active employees', value: activeEmps },
    { label: 'CSAT score', value: csatText, note: k.total_csat_reviews ? `${k.total_csat_reviews} customer reviews` : '' },
    { label: 'Average resolution time', value: k.avg_resolution_hours != null ? `${k.avg_resolution_hours} hrs` : 'No data' },
  ]);

  // Ticket status and department SLA
  const st = dashboardData?.status_distribution || {};
  const statusRows = [
    { status: 'Open', count: st.open ?? k.open_tickets ?? 0 },
    { status: 'In Progress', count: st.inProgress ?? k.in_progress_tickets ?? 0 },
    { status: 'On Hold', count: k.on_hold_tickets ?? 0 },
    { status: 'Resolved', count: st.resolved ?? k.resolved_tickets ?? 0 },
    { status: 'Closed', count: st.closed ?? k.closed_tickets ?? 0 },
  ];

  const deptSlaRaw = Array.isArray(dashboardData?.sla?.by_department) ? dashboardData.sla.by_department : [];
  const deptSlaRows = deptSlaRaw.slice(0, 8).map((d) => {
    const rate = d.compliance_rate ?? d.compliance_percentage ?? null;
    return {
      department: d.name || d.department || 'General',
      total: d.total ?? d.total_tickets ?? '—',
      breached: d.breached ?? d.overdue_tickets_count ?? '—',
      rawSla: rate,
      rate: rate != null ? `${rate}%` : 'No data',
    };
  });

  builder.drawSideBySideTables(
    {
      title: 'Tickets by status',
      columns: [
        { key: 'status', label: 'Status', width: 65 },
        { key: 'count', label: 'Tickets', width: 35, align: 'right' },
      ],
      rows: statusRows,
      summaryRow: { status: 'Total', count: k.total_tickets ?? 0 },
    },
    {
      title: 'SLA by department',
      columns: [
        { key: 'department', label: 'Department', width: 45 },
        { key: 'total', label: 'Total', width: 18, align: 'right' },
        { key: 'breached', label: 'Breached', width: 18, align: 'right' },
        { key: 'rate', label: 'SLA', width: 19, align: 'right', colorFn: slaColor },
      ],
      rows: deptSlaRows,
      emptyMessage: 'No department SLA results for this period.',
    }
  );

  // Cross-Branch Comparison (when SuperAdmin views AdminDashboard)
  const branchComps = Array.isArray(dashboardData?.branch_comparisons) ? dashboardData.branch_comparisons : [];
  if (branchComps.length > 0) {
    builder.drawTable({
      title: 'Branch comparison',
      columns: [
        { key: 'name', label: 'Branch', width: 65 },
        { key: 'total', label: 'Total', width: 25, align: 'right' },
        { key: 'active', label: 'Active', width: 25, align: 'right' },
        { key: 'escalated', label: 'Escalated', width: 28, align: 'right' },
        { key: 'breaches', label: 'SLA breaches', width: 32, align: 'right' },
        { key: 'sla', label: 'SLA', width: 30, align: 'right', colorFn: slaColor },
        { key: 'avgRes', label: 'Avg resolution', width: 32, align: 'right' },
        { key: 'csat', label: 'CSAT', width: 32, align: 'right' },
      ],
      rows: branchComps.map((b) => ({
        name: b.branch_code ? `${b.branch_name} (${b.branch_code})` : b.branch_name,
        total: b.total_tickets ?? 0,
        active: b.active_tickets ?? 0,
        escalated: b.escalated_tickets ?? 0,
        breaches: b.sla_breaches ?? 0,
        rawSla: b.sla_compliance_rate,
        sla: b.sla_compliance_rate != null ? `${b.sla_compliance_rate}%` : '—',
        avgRes: b.avg_resolution_hours != null ? `${b.avg_resolution_hours} hrs` : '—',
        csat: b.csat_score != null ? `${b.csat_score} / 5.0` : '—',
      })),
    });
  }

  builder.drawChartGrid(
    extractChartSnapshots(containerId, ['sla', 'employees', 'trends', 'csat', 'workload', 'recurring'])
  );

  // Recurring Categories & Equipment
  const recurring = dashboardData?.recurring_issues || {};
  const cats = (recurring.top_categories || []).slice(0, 8).map((c, i) => ({
    rank: i + 1,
    name: c.label || c.name || 'Unspecified',
    count: c.count ?? 0,
    share: isPresent(c.percentage) ? `${c.percentage}%` : '—',
  }));
  const equip = (recurring.top_equipment || []).slice(0, 8).map((m, i) => ({
    rank: i + 1,
    name: m.label || m.name || 'Unspecified',
    count: m.count ?? 0,
    share: isPresent(m.percentage) ? `${m.percentage}%` : '—',
  }));

  if (cats.length > 0 || equip.length > 0) {
    builder.drawSideBySideTables(
      {
        title: 'Most frequent categories',
        columns: [
          { key: 'rank', label: '#', width: 7 },
          { key: 'name', label: 'Category', width: 56 },
          { key: 'count', label: 'Tickets', width: 16, align: 'right' },
          { key: 'share', label: 'Share', width: 16, align: 'right' },
        ],
        rows: cats,
        emptyMessage: 'No recurring categories in this period.',
      },
      {
        title: 'Most affected equipment',
        columns: [
          { key: 'rank', label: '#', width: 7 },
          { key: 'name', label: 'Equipment', width: 56 },
          { key: 'count', label: 'Tickets', width: 16, align: 'right' },
          { key: 'share', label: 'Share', width: 16, align: 'right' },
        ],
        rows: equip,
        emptyMessage: 'No recurring equipment in this period.',
      }
    );
  }
}

function renderDepartmentsPdf(builder, departmentData, dashboardData, containerId) {
  const departments = Array.isArray(departmentData?.departments)
    ? departmentData.departments
    : (Array.isArray(dashboardData?.departments) ? dashboardData.departments : (dashboardData?.departments?.departments || []));

  const summary = departmentData?.summary || {};
  const activeDepts = departments.filter((d) => d.hasData !== false);
  const totalHandled = summary.totalHandled ?? activeDepts.reduce((s, d) => s + Number(d.totalTicketsHandled ?? d.total_tickets ?? 0), 0);
  const totalOverdue = summary.totalOverdue ?? activeDepts.reduce((s, d) => s + Number(d.overdueCount ?? d.overdue_tickets_count ?? 0), 0);
  const highImbalance = summary.highImbalanceCount ?? activeDepts.filter((d) => d.imbalanceLevel === 'High Imbalance').length;
  const avgSla = summary.avgSla ?? dashboardData?.kpis?.sla_compliance_rate ?? null;

  builder.drawFigures([
    { label: 'Tickets handled', value: totalHandled, note: `Across ${departments.length} departments` },
    { label: 'SLA compliance', value: avgSla != null ? `${avgSla}%` : 'No data', note: `Target ${SLA_TARGET}%`, alert: isBelowTarget(avgSla) },
    { label: 'Overdue tickets', value: totalOverdue, note: 'Past their SLA target', alert: Number(totalOverdue) > 0 },
    { label: 'Imbalanced departments', value: highImbalance, note: 'At least twice the average load' },
  ]);

  const rows = departments.map((d) => {
    const hasData = d.hasData !== false && d.has_data !== false;
    const sla = d.slaCompliance ?? d.sla_compliance_rate ?? null;
    const avgRes = d.avgResolutionTime ?? d.avg_resolution_hours ?? null;
    const csat = d.avgCsat ?? d.csat_score ?? null;
    const perPerson = d.workloadPerEmployee ?? null;
    return {
      name: d.name || d.department || 'Unassigned',
      staff: d.employeeCount ?? d.staff_count ?? 0,
      handled: hasData ? (d.totalTicketsHandled ?? d.total_tickets ?? 0) : 'No data',
      openOverdue: hasData ? `${d.openCount ?? d.open_tickets_count ?? 0} / ${d.overdueCount ?? d.overdue_tickets_count ?? 0}` : '—',
      avgRes: hasData && avgRes != null ? `${avgRes} hrs` : '—',
      rawSla: hasData ? sla : null,
      sla: hasData && sla != null ? `${sla}%` : '—',
      csat: hasData && csat != null ? `${csat} / 5.0` : '—',
      imbalance: hasData
        ? `${perPerson != null ? `${perPerson} per person, ` : ''}${d.imbalanceLevel || 'Balanced'}`
        : 'No data',
    };
  });

  builder.drawTable({
    title: 'Departments',
    columns: [
      { key: 'name', label: 'Department', width: 55 },
      { key: 'staff', label: 'Staff', width: 18, align: 'right' },
      { key: 'handled', label: 'Handled', width: 24, align: 'right' },
      { key: 'openOverdue', label: 'Open / overdue', width: 34, align: 'right' },
      { key: 'avgRes', label: 'Avg resolution', width: 30, align: 'right' },
      { key: 'sla', label: 'SLA', width: 24, align: 'right', colorFn: slaColor },
      { key: 'csat', label: 'CSAT', width: 26, align: 'right' },
      { key: 'imbalance', label: 'Workload', width: 58 },
    ],
    rows,
    emptyMessage: 'No department records for this period.',
  });

  builder.drawChartGrid(extractChartSnapshots(containerId, ['dept-workload']));
}

function renderEmployeesPdf(builder, employeeRows, dashboardData) {
  const list = Array.isArray(employeeRows)
    ? employeeRows
    : (dashboardData?.employee_performance?.employees || dashboardData?.employee_performance?.list || []);

  const withData = list.filter((e) => e.has_data !== false);
  const totalAssigned = list.reduce((s, e) => s + Number(e.tickets_assigned ?? e.active_tickets ?? 0), 0);
  const avg = (getter) => {
    const vals = withData.map(getter).filter((v) => v != null && !Number.isNaN(Number(v))).map(Number);
    if (vals.length === 0) return null;
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  };
  const avgResRate = avg((e) => e.resolution_rate);
  const avgSla = avg((e) => e.sla_compliance_rate ?? e.sla_compliance);
  const avgCsat = avg((e) => e.csat_score);

  builder.drawFigures([
    { label: 'Employees', value: list.length, note: `${withData.length} with activity in period` },
    { label: 'Tickets assigned', value: totalAssigned },
    { label: 'Average resolution rate', value: avgResRate != null ? `${avgResRate}%` : 'No data' },
    { label: 'Average SLA compliance', value: avgSla != null ? `${avgSla}%` : 'No data', note: `Target ${SLA_TARGET}%`, alert: isBelowTarget(avgSla) },
    { label: 'Average CSAT', value: avgCsat != null ? `${avgCsat} / 5.0` : 'No data' },
  ]);

  const rows = list.map((e) => {
    const active = e.has_data !== false;
    const sla = e.sla_compliance_rate ?? e.sla_compliance ?? null;
    return {
      name: e.department ? `${e.name} (${e.department})` : (e.name || 'Employee'),
      assigned: e.tickets_assigned ?? e.active_tickets ?? 0,
      resRate: active && e.resolution_rate != null ? `${e.resolution_rate}%` : (active ? '—' : 'No data'),
      avgRes: active && e.average_resolution_hours != null ? `${e.average_resolution_hours} hrs` : (active && e.avg_resolution_hours != null ? `${e.avg_resolution_hours} hrs` : '—'),
      rawSla: active ? sla : null,
      sla: active && sla != null ? `${sla}%` : '—',
      reassign: active && e.reassignment_rate != null ? `${e.reassignment_rate}%` : '—',
      csat: active && e.csat_score != null ? `${e.csat_score} / 5.0` : '—',
    };
  });

  builder.drawTable({
    title: 'Employees',
    columns: [
      { key: 'name', label: 'Employee (department)', width: 79 },
      { key: 'assigned', label: 'Assigned', width: 26, align: 'right' },
      { key: 'resRate', label: 'Resolution rate', width: 34, align: 'right' },
      { key: 'avgRes', label: 'Avg resolution', width: 34, align: 'right' },
      { key: 'sla', label: 'SLA', width: 34, align: 'right', colorFn: slaColor },
      { key: 'reassign', label: 'Reassigned', width: 32, align: 'right' },
      { key: 'csat', label: 'CSAT', width: 30, align: 'right' },
    ],
    rows,
    summaryRow: list.length > 0
      ? {
          name: 'Total / average',
          assigned: totalAssigned,
          resRate: avgResRate != null ? `${avgResRate}%` : '—',
          avgRes: '—',
          sla: avgSla != null ? `${avgSla}%` : '—',
          reassign: '—',
          csat: avgCsat != null ? `${avgCsat} / 5.0` : '—',
        }
      : null,
    emptyMessage: 'No employees found for this branch.',
  });
}

function renderPredictivePdf(builder, analyticsData, containerId) {
  const pred = analyticsData?.predictive || {};
  const basis = pred.historical_basis || {};
  const insufficient = pred.status === 'insufficient_data' || pred.insufficient_data === true;

  let status = 'Unavailable';
  if (insufficient) status = 'Insufficient data';
  else if (pred.volume_forecast) status = 'Forecast ready';

  builder.drawFigures([
    { label: 'Model', value: basis.model || 'Unavailable' },
    { label: 'History used', value: isPresent(basis.days_used) ? `${basis.days_used} days` : 'Unavailable', note: `At least ${basis.minimum_days_required ?? 14} days needed` },
    { label: 'Status', value: status, note: pred.message || 'A forecast is an estimate, not a guarantee' },
  ]);

  const forecastRows = (pred.volume_forecast || []).map((d) => ({
    date: d.date || '—',
    day: d.day_of_week || '—',
    predicted: isPresent(d.predicted_volume) ? d.predicted_volume : '—',
    range: isPresent(d.lower_bound) || isPresent(d.upper_bound)
      ? `${d.lower_bound ?? '?'} – ${d.upper_bound ?? '?'} tickets`
      : '—',
  }));

  if (forecastRows.length > 0) {
    builder.drawTable({
      title: 'Projected ticket volume',
      columns: [
        { key: 'date', label: 'Date', width: 70 },
        { key: 'day', label: 'Day', width: 60 },
        { key: 'predicted', label: 'Predicted tickets', width: 60, align: 'right' },
        { key: 'range', label: 'Expected range', width: 79, align: 'right' },
      ],
      rows: forecastRows,
    });
  }

  const risingCats = (pred.recurring_issues?.categories || []).map((c) => ({
    name: c.item_name || c.name || 'Category',
    freq: c.recent_frequency ?? c.count ?? 0,
    baseline: isPresent(c.baseline_frequency) ? c.baseline_frequency : '—',
    change: isPresent(c.change_percentage)
      ? `${Number(c.change_percentage) >= 0 ? '+' : ''}${Number(c.change_percentage).toFixed(1)}%`
      : '—',
  }));

  const risingEquip = (pred.recurring_issues?.machines || []).map((m) => ({
    name: m.item_name || m.name || 'Equipment',
    freq: m.recent_frequency ?? m.count ?? 0,
    baseline: isPresent(m.baseline_frequency) ? m.baseline_frequency : '—',
    change: isPresent(m.change_percentage)
      ? `${Number(m.change_percentage) >= 0 ? '+' : ''}${Number(m.change_percentage).toFixed(1)}%`
      : '—',
  }));

  if (risingCats.length > 0 || risingEquip.length > 0) {
    builder.drawSideBySideTables(
      {
        title: 'Rising categories',
        columns: [
          { key: 'name', label: 'Category', width: 48 },
          { key: 'freq', label: 'Recent', width: 16, align: 'right' },
          { key: 'baseline', label: 'Baseline', width: 18, align: 'right' },
          { key: 'change', label: 'Change', width: 18, align: 'right' },
        ],
        rows: risingCats,
        emptyMessage: 'No rising categories.',
      },
      {
        title: 'Rising equipment',
        columns: [
          { key: 'name', label: 'Equipment', width: 48 },
          { key: 'freq', label: 'Recent', width: 16, align: 'right' },
          { key: 'baseline', label: 'Baseline', width: 18, align: 'right' },
          { key: 'change', label: 'Change', width: 18, align: 'right' },
        ],
        rows: risingEquip,
        emptyMessage: 'No rising equipment.',
      }
    );
  }

  builder.drawChartGrid(
    extractChartSnapshots(containerId, [
      'predictive-volume',
      'predictive-recurring',
      'predictive-equipment',
      'predictive-escalation',
    ])
  );
}
