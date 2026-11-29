import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  FileText,
  Download,
  ChevronDown,
  Eye,
  RefreshCw,
  AlertCircle,
  FileSpreadsheet,
  FileCode,
  Search,
} from 'lucide-react';
import { exportAdminReport, getAdminReports, getDepartments } from '@/services/ticketService';
import { useBranch } from '@/context/BranchContext';
import BranchSelector from '@/components/BranchSelector';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton } from '@/components/ui/data-table';
import {
  DATE_RANGE_ERROR_MESSAGE,
  isDateRangeValid,
  resolveStartDateUpdate,
  resolveEndDateUpdate,
} from '@/utils/dateUtils';

// ─── Available Report Types ──────────────────────────────────────────────────
const REPORT_TYPES = [
  {
    id: 'ticket_volume',
    name: 'Ticket Volume & Status Summary',
    description: 'Breakdown of incoming, active, resolved, and closed tickets.',
    headers: ['Ticket ID', 'Subject', 'Category', 'Equipment', 'Branch', 'Department', 'Assigned Technician', 'Priority', 'Status', 'Created Date'],
  },
  {
    id: 'branch_performance',
    name: 'Branch Performance & Comparison',
    description: 'Side-by-side comparison of ticket volume, backlog, SLA compliance, resolution speed, and CSAT across branches.',
    headers: ['Branch', 'Total Tickets', 'Open', 'Unassigned', 'Resolved', 'Breached', 'SLA Compliance (%)', 'Avg Resolution (hrs)', 'CSAT Score'],
  },
  {
    id: 'sla_compliance',
    name: 'SLA Compliance & Breach Analysis',
    description: 'Detailed analysis of first response times, resolution deadlines, and SLA breaches.',
    headers: ['Ticket ID', 'Subject', 'Branch', 'Department', 'Assigned Technician', 'Priority', 'Response Time (mins)', 'Resolution Time (hrs)', 'SLA Status', 'Created Date'],
  },
  {
    id: 'department_performance',
    name: 'Department Workload & Performance',
    description: 'Staff resolution rates, active backlog, and workload capacity across departments.',
    headers: ['Department', 'Staff Count', 'Total Tickets', 'Resolved Tickets', 'Open Tickets', 'Overdue Tickets', 'Avg Resolution (hrs)', 'SLA Compliance (%)', 'CSAT Score'],
  },
  {
    id: 'equipment_maintenance',
    name: 'Equipment Maintenance & MTBF Log',
    description: 'Hospital equipment breakdown frequencies, repair history, and failure probability.',
    headers: ['Equipment / Model', 'Serial Number', 'Category', 'Incident Count', 'Active Issues', 'Avg Resolution (hrs)', 'Last Incident Date', 'Reliability Status'],
  },
  {
    id: 'csat_satisfaction',
    name: 'Customer Satisfaction (CSAT) Report',
    description: 'Client survey scores, feedback comments, and service rating breakdown.',
    headers: ['Ticket ID', 'Subject', 'Customer', 'Assigned Technician', 'Department', 'CSAT Rating', 'Status', 'Resolved Date'],
  },
  {
    id: 'predictive_risk',
    name: 'Predictive Risk & Forecasting Model',
    description: 'Projected volume trajectories, recurring pattern flags, and escalation risk estimates.',
    headers: ['Target Scope', 'Metric Type', 'Forecast Date / Period', 'Predicted Value', 'Confidence / Risk Level', 'Alert Triggered', 'Recommended Action'],
  },
];

const ALL_DEPARTMENTS = 'All Departments';

// Used only until the managed department list loads, or if it cannot be fetched.
const FALLBACK_DEPARTMENTS = ['IT', 'Customer Service', 'Service'];

// Waits for rapid filter changes (e.g. clicking through a date picker) to settle before querying.
const AUTO_PREVIEW_DEBOUNCE_MS = 300;

// YYYY-MM-DD in the viewer's local time zone; toISOString() would give the UTC date,
// which is still "yesterday" for the first hours of the day east of UTC.
function toLocalDateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const BRANCH_BREAKDOWN_HEADERS = [
  'Branch',
  'Total Tickets',
  'Open',
  'Unassigned',
  'Resolved',
  'Breached',
  'SLA Compliance (%)',
];

const PAGE_SIZE = 25;

function buildSummaryKpis(reportType, summary) {
  if (!summary || typeof summary !== 'object') return [];
  const items = [];
  const add = (label, value, tone = 'default') => {
    if (value !== undefined && value !== null && value !== '') {
      items.push({ label, value, tone });
    }
  };

  if (reportType === 'branch_performance') {
    add('Branches', summary.total_branches);
    add('Total Tickets', summary.total_tickets);
    add('Open', summary.open_tickets);
    add('Unassigned', summary.unassigned_tickets, Number(summary.unassigned_tickets) > 0 ? 'warn' : 'default');
    if (summary.compliance_rate !== undefined && summary.compliance_rate !== null) {
      add('SLA Compliance', `${summary.compliance_rate}%`, Number(summary.compliance_rate) < 85 ? 'danger' : 'success');
    }
    return items;
  }

  if (reportType === 'sla_compliance') {
    add('Evaluated', summary.total_tickets);
    add('SLA Met', summary.sla_met, 'success');
    add('SLA Breached', summary.sla_breached, Number(summary.sla_breached) > 0 ? 'danger' : 'default');
    if (summary.compliance_rate !== undefined && summary.compliance_rate !== null) {
      add('Compliance Rate', `${summary.compliance_rate}%`, Number(summary.compliance_rate) < 85 ? 'danger' : 'success');
    }
    return items;
  }

  if (reportType === 'department_performance') {
    add('Departments', summary.total_departments);
    add('Total Tickets', summary.total_tickets);
    add('Resolved', summary.resolved_tickets, 'success');
    return items;
  }

  if (reportType === 'employee_performance') {
    add('Employees', summary.total_employees);
    add('Pending', summary.pending_count);
    add('Assigned', summary.tickets_assigned);
    add('Resolved', summary.tickets_resolved, 'success');
    return items;
  }

  if (reportType === 'csat_satisfaction') {
    add('Total Tickets', summary.total_tickets);
    add('Rated Tickets', summary.rated_tickets, 'success');
    return items;
  }

  // ticket_volume & fallback
  add('Total Tickets', summary.total_tickets);
  add('Open', summary.open_tickets);
  add('Unassigned', summary.unassigned_tickets, Number(summary.unassigned_tickets) > 0 ? 'warn' : 'default');
  add('Resolved', summary.resolved_tickets, 'success');
  if (summary.compliance_rate !== undefined && summary.compliance_rate !== null) {
    add('SLA Compliance', `${summary.compliance_rate}%`, Number(summary.compliance_rate) < 85 ? 'danger' : 'success');
  } else {
    add('SLA Breached', summary.sla_breached, Number(summary.sla_breached) > 0 ? 'danger' : 'default');
  }
  return items;
}

export default function AdminReports() {
  const { selectedBranch, selectedBranchId, isSuperAdmin, branches = [], setSelectedBranchId } = useBranch();
  const branchName = selectedBranch?.name || (isSuperAdmin ? 'All Branches' : 'Main Branch');

  // ─── Filter Configuration State (TS061 Criteria) ──────────────────────────
  const [selectedReportType, setSelectedReportType] = useState(REPORT_TYPES[0].id);
  const [datePreset, setDatePreset] = useState('Last 30 Days');
  const [customStartDate, setCustomStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return toLocalDateString(d);
  });
  const [customEndDate, setCustomEndDate] = useState(() => toLocalDateString(new Date()));
  const [selectedDepartment, setSelectedDepartment] = useState(ALL_DEPARTMENTS);
  const [departmentOptions, setDepartmentOptions] = useState(FALLBACK_DEPARTMENTS);
  const [priorityFilter, setPriorityFilter] = useState('All');
  const [dateRangeError, setDateRangeError] = useState('');

  // ─── Preview Display State ────────────────────────────────────────────────
  const [previewData, setPreviewData] = useState([]);
  const [previewHeaders, setPreviewHeaders] = useState(REPORT_TYPES[0].headers);
  const [previewSummary, setPreviewSummary] = useState(null);
  const [branchBreakdown, setBranchBreakdown] = useState([]);
  const [viewMode, setViewMode] = useState('details');
  const [currentPage, setCurrentPage] = useState(1);
  const [appliedFilters, setAppliedFilters] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationNotice, setGenerationNotice] = useState('');
  const [generationError, setGenerationError] = useState(null);

  // Incremented per preview request so a slow, outdated response cannot overwrite a newer one.
  const previewRequestSeq = useRef(0);

  // Department options come from the superadmin managed departments table.
  useEffect(() => {
    let cancelled = false;
    getDepartments()
      .then((list) => {
        if (cancelled) return;
        const names = (Array.isArray(list) ? list : [])
          .map((d) => String(d?.name ?? d ?? '').trim())
          .filter(Boolean);
        if (names.length > 0) setDepartmentOptions(names);
      })
      .catch(() => {
        // Keep the fallback list; the report itself still works with "All Departments".
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Active report definition
  const currentReportDef = useMemo(() => {
    return REPORT_TYPES.find((r) => r.id === selectedReportType) || REPORT_TYPES[0];
  }, [selectedReportType]);

  const activeHeaders = useMemo(() => {
    return Array.isArray(previewHeaders) && previewHeaders.length > 0
      ? previewHeaders
      : currentReportDef.headers;
  }, [previewHeaders, currentReportDef]);

  // Compute effective date range string
  const effectiveDateRange = useMemo(() => {
    if (datePreset === 'Custom Range') {
      return `${customStartDate} to ${customEndDate}`;
    }
    return datePreset;
  }, [datePreset, customStartDate, customEndDate]);

  // Filters shared by the preview and the server side export so both read the same snapshot.
  const buildFilterParams = useCallback(() => {
    const params = { preset: datePreset, force_refresh: true };

    if (datePreset === 'Custom Range') {
      params.date_from = customStartDate;
      params.date_to = customEndDate;
    }

    if (selectedDepartment && selectedDepartment !== ALL_DEPARTMENTS) {
      params.department = selectedDepartment;
    }

    if (priorityFilter && priorityFilter !== 'All') {
      params.priority = priorityFilter === 'Critical Only' ? 'Critical' : priorityFilter;
    }

    // 'all' when no branch is picked, so the server does not fall back to the superadmin's own branch.
    if (isSuperAdmin) {
      params.branch_id = selectedBranchId || 'all';
    }

    return params;
  }, [datePreset, customStartDate, customEndDate, selectedDepartment, priorityFilter, isSuperAdmin, selectedBranchId]);

  const resolveBranchMatch = useCallback((name) => {
    if (!isSuperAdmin || !name || !Array.isArray(branches)) return null;
    const target = String(name).trim().toLowerCase();
    return branches.find((b) => String(b?.name || '').trim().toLowerCase() === target) || null;
  }, [isSuperAdmin, branches]);

  const handleBranchDrillDown = useCallback((branchRowName) => {
    const match = resolveBranchMatch(branchRowName);
    if (!match || typeof setSelectedBranchId !== 'function') return;
    setSelectedBranchId(match.id ?? match.slug);
    if (selectedReportType === 'branch_performance') {
      setSelectedReportType('ticket_volume');
    } else {
      setViewMode('details');
    }
    setCurrentPage(1);
  }, [resolveBranchMatch, setSelectedBranchId, selectedReportType]);

  // ─── Generate Live Preview Action ─────────────────────────────────────────
  const handleGeneratePreview = useCallback(async () => {
    if (datePreset === 'Custom Range' && !isDateRangeValid(customStartDate, customEndDate)) {
      setDateRangeError(DATE_RANGE_ERROR_MESSAGE);
      setGenerationError(DATE_RANGE_ERROR_MESSAGE);
      return;
    }
    const requestId = ++previewRequestSeq.current;
    const isStale = () => requestId !== previewRequestSeq.current;
    setIsGenerating(true);
    setGenerationError(null);
    setGenerationNotice(`Querying live "${currentReportDef.name}" records across ${branchName}...`);

    try {
      const params = { report_type: selectedReportType, ...buildFilterParams() };

      const res = await getAdminReports(params);
      if (isStale()) return;
      const rows = Array.isArray(res?.rows) ? res.rows : [];
      const headers = Array.isArray(res?.headers) && res.headers.length > 0
        ? res.headers
        : currentReportDef.headers;
      const breakdown = Array.isArray(res?.branch_breakdown) ? res.branch_breakdown : [];

      setPreviewHeaders(headers);
      setPreviewData(rows);
      setPreviewSummary(res?.summary || null);
      setBranchBreakdown(breakdown);
      setViewMode(isSuperAdmin && !selectedBranchId && breakdown.length > 1 ? 'summary' : 'details');
      setCurrentPage(1);
      setAppliedFilters({
        reportType: currentReportDef.name,
        branch: res?.branch?.name || branchName,
        dateRange: effectiveDateRange,
        department: selectedDepartment,
        priority: priorityFilter,
        generationTime: new Date().toLocaleTimeString(),
      });
    } catch (err) {
      if (isStale()) return;
      setGenerationError(
        err?.response?.data?.message ||
          'Failed to retrieve and compile live report data. Please check your connection or try again.'
      );
      setPreviewData([]);
      setPreviewSummary(null);
      setBranchBreakdown([]);
    } finally {
      if (!isStale()) {
        setIsGenerating(false);
        setGenerationNotice('');
      }
    }
  }, [
    currentReportDef,
    branchName,
    selectedReportType,
    buildFilterParams,
    datePreset,
    customStartDate,
    customEndDate,
    selectedDepartment,
    priorityFilter,
    effectiveDateRange,
    isSuperAdmin,
    selectedBranchId,
  ]);

  // Initial preview runs immediately on load; later filter changes are debounced so a burst of
  // changes sends one query.
  const hasLoadedInitialPreview = useRef(false);
  useEffect(() => {
    if (!hasLoadedInitialPreview.current) {
      hasLoadedInitialPreview.current = true;
      handleGeneratePreview();
      return undefined;
    }
    const timer = setTimeout(handleGeneratePreview, AUTO_PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [handleGeneratePreview]);

  // ─── Format Export Handlers (TS061 Criteria: PDF, Excel, CSV) ─────────────
  const handleExport = async (format) => {
    if (!previewData || previewData.length === 0) return;
    if (datePreset === 'Custom Range' && !isDateRangeValid(customStartDate, customEndDate)) {
      setDateRangeError(DATE_RANGE_ERROR_MESSAGE);
      setGenerationError(DATE_RANGE_ERROR_MESSAGE);
      return;
    }

    const apiFormat = format === 'excel' ? 'xlsx' : format;
    const resolvedBranch = (appliedFilters?.branch || branchName).replace(/\s+/g, '_');
    const fallbackName = `${currentReportDef.id}_${resolvedBranch}_${new Date().toISOString().split('T')[0]}.${apiFormat}`;
    try {
      // Every format is rendered by the server from the same query as the preview, so the file
      // always matches the previewed snapshot and large reports never get built in the browser.
      const response = await exportAdminReport({
        reportType: selectedReportType,
        format: apiFormat,
        filters: buildFilterParams(),
      });

      const disposition = response?.headers?.['content-disposition'] || '';
      const match = /filename="?([^";]+)"?/i.exec(disposition);
      const url = window.URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = match ? match[1] : fallbackName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      const status = err?.response?.status;
      if (status === 403) {
        setGenerationError('You do not have access to export this report.');
        return;
      }
      // Error bodies arrive as a Blob because the request asks for a file; read the server's message
      // (e.g. "too many rows for a PDF export") so the user knows how to fix it.
      let serverMessage = '';
      const body = err?.response?.data;
      if (status === 422 && body && typeof body.text === 'function') {
        try {
          serverMessage = JSON.parse(await body.text())?.message || '';
        } catch {
          serverMessage = '';
        }
      }
      setGenerationError(serverMessage || 'The export could not be generated. Please try again.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        pattern="B"
        title="Report Generator & Document Exporter"
        subtitle="Configure filters, preview live data tables, and export executive documents in PDF, Excel (.xlsx), or CSV."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <BranchSelector variant="inline" />
            <Button
              variant="default"
              size="sm"
              onClick={handleGeneratePreview}
              disabled={isGenerating}
              className="gap-1.5 text-xs bg-[#252578] hover:bg-[#1d1d60] text-white shadow-xs font-semibold cursor-pointer"
            >
              {isGenerating ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
              <span>{isGenerating ? 'Generating Preview...' : 'Generate & Preview Report'}</span>
            </Button>
          </div>
        }
      />

      {/* ─── Filter Toolbar (Matches dropdown styling across other roles) ──── */}
      <div className="w-full space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 w-full">
          {/* 1. Report Type Selector */}
          <div>
            <label
              htmlFor="report-type-select"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1"
            >
              Report Type
            </label>
            <select
              id="report-type-select"
              aria-label="Report Type"
              title="Report Type"
              value={selectedReportType}
              onChange={(e) => setSelectedReportType(e.target.value)}
              className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors cursor-pointer"
            >
              {REPORT_TYPES.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>

          {/* 2. Date Range Presets */}
          <div>
            <label
              htmlFor="report-date-range-select"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1"
            >
              Date Range
            </label>
            <select
              id="report-date-range-select"
              aria-label="Date Range"
              title="Date Range"
              value={datePreset}
              onChange={(e) => {
                setDatePreset(e.target.value);
                setDateRangeError('');
              }}
              className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors cursor-pointer"
            >
              {['Today', 'Last 7 Days', 'Last 30 Days', 'Last 90 Days', 'Custom Range'].map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>

          {/* 3. Department Scope */}
          <div>
            <label
              htmlFor="report-department-select"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1"
            >
              Technician Department
            </label>
            <select
              id="report-department-select"
              aria-label="Technician Department"
              title="Filters by the assigned technician's department. Unassigned tickets are only included under All Departments."
              value={selectedDepartment}
              onChange={(e) => setSelectedDepartment(e.target.value)}
              className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors cursor-pointer"
            >
              {[ALL_DEPARTMENTS, ...departmentOptions].map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>

          {/* 4. Priority Filter */}
          <div>
            <label
              htmlFor="report-priority-select"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1"
            >
              Severity / Priority
            </label>
            <select
              id="report-priority-select"
              aria-label="Severity / Priority"
              title="Severity / Priority"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-colors cursor-pointer"
            >
              <option value="All">All Severity Levels</option>
              <option value="Critical Only">Critical Only</option>
              <option value="High">High Only</option>
              <option value="Medium">Medium Only</option>
              <option value="Low">Low Only</option>
            </select>
          </div>
        </div>

        {datePreset === 'Custom Range' && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Start date"
                value={customStartDate}
                onChange={(e) => {
                  const next = resolveStartDateUpdate(e.target.value, customEndDate);
                  setCustomStartDate(next.startDate);
                  setCustomEndDate(next.endDate);
                  setDateRangeError(next.error);
                }}
                className="h-9 px-3 text-xs border border-border rounded-lg bg-card text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent"
              />
              <span className="text-xs text-muted-foreground">to</span>
              <input
                type="date"
                aria-label="End date"
                min={customStartDate || undefined}
                value={customEndDate}
                onChange={(e) => {
                  const next = resolveEndDateUpdate(customStartDate, e.target.value);
                  if (!next.valid) {
                    setDateRangeError(next.error);
                    return;
                  }
                  setCustomEndDate(next.endDate);
                  setDateRangeError('');
                }}
                className="h-9 px-3 text-xs border border-border rounded-lg bg-card text-foreground outline-none focus:border-accent focus:ring-1 focus:ring-accent"
              />
            </div>
            {dateRangeError && (
              <p role="alert" className="text-xs text-destructive font-medium">
                {dateRangeError}
              </p>
            )}
          </div>
        )}

        {isGenerating && generationNotice && (
          <p className="text-xs text-primary font-medium flex items-center gap-1.5">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            {generationNotice}
          </p>
        )}
      </div>

      {/* ─── ERROR STATE ───────────────────────────────────────────────────── */}
      {generationError && (
        <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-destructive shrink-0" />
            <span>{generationError}</span>
          </div>
          <Button variant="outline" size="sm" onClick={handleGeneratePreview} className="h-7 text-xs">
            Retry
          </Button>
        </div>
      )}

      {/* ─── STEP 3: PREVIEW DISPLAY & FILTER SUMMARY (TS061 Criteria) ─────── */}
      <div className="rounded-xl border border-border bg-card p-6 shadow-xs space-y-4">
        {/* Report Title & Export Action */}
        {appliedFilters && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="font-bold text-foreground">Report:</span>
                <span className="text-primary font-semibold">{appliedFilters.reportType}</span>
              </div>
              <p className="text-muted-foreground text-xs" data-testid="applied-filter-summary">
                Branch: <strong className="text-foreground">{appliedFilters.branch}</strong>
                {' · '}Period: <strong className="text-foreground">{appliedFilters.dateRange}</strong>
                {' · '}Department: <strong className="text-foreground">{appliedFilters.department}</strong>
                {' · '}Priority: <strong className="text-foreground">{appliedFilters.priority === 'All' ? 'All Severity Levels' : appliedFilters.priority}</strong>
              </p>
              {appliedFilters.generationTime && (
                <p className="text-muted-foreground text-xs">
                  Generated: <strong className="text-foreground">{appliedFilters.generationTime}</strong>
                </p>
              )}
            </div>

            {/* Export Format Dropdown (PDF, Excel, CSV) */}
            <div className="flex items-center gap-2 shrink-0">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={!previewData || previewData.length === 0}
                    className="h-8 text-xs gap-1.5 font-medium shadow-xs cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-white" />
                    <span>Export</span>
                    <ChevronDown className="w-3 h-3 text-white/80 ml-0.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1">
                  <DropdownMenuItem
                    onClick={() => handleExport('pdf')}
                    className="cursor-pointer gap-2 py-2"
                  >
                    <FileText className="w-4 h-4 text-rose-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Export as PDF</span>
                      <span className="text-[10px] text-muted-foreground">Multi-page formatted document (.pdf)</span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => handleExport('excel')}
                    className="cursor-pointer gap-2 py-2"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Export as Excel (.xlsx)</span>
                      <span className="text-[10px] text-muted-foreground">Standard spreadsheet workbook (.xlsx)</span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => handleExport('csv')}
                    className="cursor-pointer gap-2 py-2"
                  >
                    <FileCode className="w-4 h-4 text-sky-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Export as CSV</span>
                      <span className="text-[10px] text-muted-foreground">Raw comma-separated table (.csv)</span>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}

        {/* KPI Summary Strip & View Mode Toggle */}
        {!isGenerating && previewData && previewData.length > 0 && (() => {
          const kpiCards = buildSummaryKpis(selectedReportType, previewSummary);
          const hasBreakdown = branchBreakdown.length > 0;
          if (kpiCards.length === 0 && !hasBreakdown) return null;
          const toneClass = {
            default: 'text-foreground',
            success: 'text-emerald-700',
            warn: 'text-amber-700',
            danger: 'text-rose-700',
          };
          return (
            <div className="space-y-3">
              {kpiCards.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5" data-testid="report-kpi-strip">
                  {kpiCards.map((item) => (
                    <div
                      key={item.label}
                      className="rounded-lg border border-border/80 bg-muted/20 px-3.5 py-2.5"
                    >
                      <p className="text-[11px] font-medium text-muted-foreground">{item.label}</p>
                      <p className={`text-lg font-bold tracking-tight mt-0.5 ${toneClass[item.tone] || 'text-foreground'}`}>
                        {item.value}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {hasBreakdown && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="inline-flex rounded-lg border border-border bg-muted/30 p-0.5" role="tablist" aria-label="Report preview view">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === 'summary'}
                      onClick={() => {
                        setViewMode('summary');
                        setCurrentPage(1);
                      }}
                      className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                        viewMode === 'summary'
                          ? 'bg-card text-primary shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Summary by Branch ({branchBreakdown.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === 'details'}
                      onClick={() => {
                        setViewMode('details');
                        setCurrentPage(1);
                      }}
                      className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                        viewMode === 'details'
                          ? 'bg-card text-primary shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Detailed Records ({previewData.length})
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* Data Table Preview */}
        {isGenerating ? (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader className="bg-primary/5">
                <TableRow>
                  {activeHeaders.map((h) => (
                    <TableHead key={h} className="text-xs font-semibold text-foreground whitespace-nowrap">
                      {h}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                <DataTableSkeleton columns={activeHeaders.length} rows={5} />
              </TableBody>
            </Table>
          </div>
        ) : !previewData || previewData.length === 0 ? (
          /* Clear "No Data Found" state */
          <div className="py-12 text-center space-y-2 border border-border/60 rounded-xl bg-muted/10">
            <Search className="w-8 h-8 text-muted-foreground mx-auto" />
            <h4 className="text-sm font-semibold text-foreground">No data found for the selected filters</h4>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              No matching ticket records were found for {branchName} under &ldquo;{selectedDepartment}&rdquo; within the {effectiveDateRange} range. Try selecting &ldquo;All Departments&rdquo; or expanding the date range.
            </p>
          </div>
        ) : (() => {
          const showingBranchSummary = viewMode === 'summary' && branchBreakdown.length > 0;
          const displayHeaders = showingBranchSummary ? BRANCH_BREAKDOWN_HEADERS : activeHeaders;
          const allDisplayRows = showingBranchSummary ? branchBreakdown : previewData;
          const totalRows = allDisplayRows.length;
          const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
          const safePage = Math.min(currentPage, totalPages);
          const startIdx = (safePage - 1) * PAGE_SIZE;
          const endIdx = Math.min(startIdx + PAGE_SIZE, totalRows);
          const visibleRows = allDisplayRows.slice(startIdx, endIdx);

          return (
            <>
              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader className="bg-primary/5">
                    <TableRow>
                      {displayHeaders.map((h) => (
                        <TableHead key={h} className="text-xs font-semibold text-foreground whitespace-nowrap">
                          {h}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleRows.map((row, idx) => {
                      const isBranchSummaryTable = showingBranchSummary || selectedReportType === 'branch_performance';
                      const drillTarget = isBranchSummaryTable ? resolveBranchMatch(row.Branch) : null;
                      return (
                        <TableRow
                          key={startIdx + idx}
                          onClick={drillTarget ? () => handleBranchDrillDown(row.Branch) : undefined}
                          title={drillTarget ? `Click to drill down into ${row.Branch}` : undefined}
                          className={`transition-colors ${
                            drillTarget ? 'cursor-pointer hover:bg-primary/5' : 'hover:bg-muted/40'
                          }`}
                        >
                          {displayHeaders.map((h) => {
                            const val = row[h] ?? '—';
                            const isStatus = h === 'Status' || h === 'SLA Status' || h === 'Reliability Status';
                            const isPriority = h === 'Priority' || h === 'Confidence / Risk Level';
                            const isDrillBranchCell = drillTarget && h === 'Branch';
                            return (
                              <TableCell key={h} className="text-xs py-2.5">
                                {isStatus ? (
                                  <Badge variant={getStatusBadgeVariant(val)}>{val}</Badge>
                                ) : isPriority ? (
                                  <Badge variant={String(val).includes('Critical') || String(val).includes('High') ? 'destructive' : 'secondary'}>
                                    {val}
                                  </Badge>
                                ) : isDrillBranchCell ? (
                                  <span className="text-primary font-semibold hover:underline">{val}</span>
                                ) : (
                                  <span className="text-foreground font-medium">{val}</span>
                                )}
                              </TableCell>
                            );
                          })}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Preview Footer summary & pagination */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-muted-foreground pt-2">
                <span>
                  {totalRows <= PAGE_SIZE
                    ? `Showing ${totalRows} records ready for export`
                    : `Previewing ${startIdx + 1}–${endIdx} of ${totalRows} records (full dataset included in export)`}
                </span>
                <div className="flex items-center gap-3">
                  {totalPages > 1 && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={safePage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        className="h-7 px-2.5 text-xs"
                      >
                        Previous
                      </Button>
                      <span className="text-[11px] font-medium text-foreground">
                        Page {safePage} of {totalPages}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={safePage >= totalPages}
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        className="h-7 px-2.5 text-xs"
                      >
                        Next
                      </Button>
                    </div>
                  )}
                  <span className="italic">Preview accurately reflects the data scope that will be downloaded.</span>
                </div>
              </div>
            </>
          );
        })()}
      </div>
    </div>
  );
}
