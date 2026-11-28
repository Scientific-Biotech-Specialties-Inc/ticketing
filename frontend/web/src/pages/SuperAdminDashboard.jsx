import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import { Bar } from 'react-chartjs-2';
import {
  Inbox,
  Layers,
  ShieldCheck,
  Clock,
  Smile,
  Activity,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Search,
  RefreshCw,
  Building2,
  TrendingUp,
  FileText,
  Printer,
  Download,
  ChevronDown,
  FileSpreadsheet,
  FileCode,
  SlidersHorizontal,
  RotateCcw,
} from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import useEtlSyncStatus from '@/hooks/useEtlSyncStatus';
import { MetricCard } from '@/components/ui/metric-card';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { InfoTooltip } from '@/components/ui/tooltip';
import DataSyncStatus from '@/components/superadmin/DataSyncStatus';
import BranchScopeSelect from '@/components/superadmin/BranchScopeSelect';
import DateRangeSegmented from '@/components/superadmin/DateRangeSegmented';
import { useAuth } from '@/context/AuthContext';
import { triggerPdfPrint, downloadPdfFromElement, exportAnalyticsToCsv, exportAnalyticsToExcel } from '@/utils/reportExportUtils';
import {
  adaptSystemDashboard,
  METRIC_DEFINITIONS,
} from '@/services/dashboardAnalyticsService';
import { getSystemDashboard, getBranches } from '@/services/ticketService';
import { formatRelativeTime, formatDisplayDate } from '@/utils/dateUtils';
import {
  readDashboardParams,
  writeDashboardParams,
  toDashboardApiParams,
  describeRange,
  previousPeriodLabel,
} from '@/utils/dashboardRange';
import {
  compareBranchesByHealth,
  branchHealthBadgeVariant,
  branchHealthTextClass,
  HEALTH_RULE_DESCRIPTION,
  SLA_TARGET_PERCENT,
} from '@/utils/branchHealth';
import { cn } from '@/lib/utils';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler
);

const REFRESH_INTERVAL_MS = 60000;
const UNAVAILABLE_MESSAGE = 'Data unavailable. This section could not be loaded.';

const DEFAULT_SORT = Object.freeze({ field: 'health', direction: 'asc' });

const BRANCH_COLUMNS = [
  { field: 'name', label: 'Branch Name' },
  { field: 'region', label: 'Region' },
  { field: 'totalTickets', label: 'Total Tickets' },
  { field: 'activeTickets', label: 'Open' },
  { field: 'resolvedTickets', label: 'Resolved' },
  { field: 'slaCompliance', label: 'SLA Compliance' },
  { field: 'avgResolutionTime', label: 'Avg Resolution' },
  { field: 'avgCsat', label: 'Avg CSAT' },
  { field: 'health', label: 'Health Status', info: HEALTH_RULE_DESCRIPTION },
];

const SUPERADMIN_ROLES = ['superadmin', 'systemadmin', 'systemadministrator', 'itadmin'];
const isSuperAdminRole = (role) => SUPERADMIN_ROLES.includes(String(role || '').toLowerCase().replace(/[\s_-]/g, ''));

const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`;

/** Sorts branch rows; empty values (no tickets, no ratings) always sort last whatever the direction. */
function sortBranches(list, { field, direction }) {
  const dir = direction === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    if (field === 'health') return compareBranchesByHealth(a, b) * dir;
    const valA = field === 'slaCompliance' && !a.totalTickets ? null : a[field];
    const valB = field === 'slaCompliance' && !b.totalTickets ? null : b[field];
    const emptyA = valA == null || valA === '';
    const emptyB = valB == null || valB === '';
    if (emptyA || emptyB) return Number(emptyA) - Number(emptyB);
    if (typeof valA === 'string') return valA.localeCompare(valB) * dir;
    return (valA - valB) * dir;
  });
}

function TotalTicketsSubtitle({ data, range }) {
  const parts = [];
  if (range.rangeId !== 'today') {
    parts.push(<span key="today">+{data.ticketsCreatedToday} today</span>);
  }
  const prev = data.previousTotalTickets;
  const label = previousPeriodLabel(range);
  if (prev != null && prev > 0) {
    const pct = Math.round(((data.totalTickets - prev) / prev) * 100);
    const direction = pct > 0 ? 'up' : pct < 0 ? 'down' : 'no change';
    parts.push(
      <span key="delta">
        <span aria-hidden="true">{pct > 0 ? '▲' : pct < 0 ? '▼' : '–'}</span>
        <span className="sr-only">{direction} </span>
        {Math.abs(pct)}% vs {label}
      </span>
    );
  } else if (prev === 0) {
    parts.push(<span key="delta">0 in {label}</span>);
  }
  if (parts.length === 0) return null;
  return parts.reduce((acc, part, i) => (i === 0 ? [part] : [...acc, <span key={`sep-${i}`} aria-hidden="true"> · </span>, part]), []);
}

export default function SuperAdminDashboard() {
  const { user } = useAuth() || {};
  const canChangeScope = isSuperAdminRole(user?.role);

  const [searchParams, setSearchParams] = useSearchParams();
  const range = useMemo(() => readDashboardParams(searchParams), [searchParams]);
  const { rangeId, from, to } = range;
  const selectedBranches = useMemo(() => (canChangeScope ? range.branches : []), [canChangeScope, range.branches]);
  const branchKey = selectedBranches.join(',');

  const [branchOptions, setBranchOptions] = useState([]);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchSearch, setBranchSearch] = useState('');
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const { status: syncStatus, error: syncError, reload: reloadSyncStatus } = useEtlSyncStatus({ refreshMs: REFRESH_INTERVAL_MS });

  useLockBodyScroll(Boolean(selectedTicket));

  // Write the resolved defaults into the URL once, so the address bar always shows a shareable view.
  useEffect(() => {
    if (!searchParams.get('range') || !searchParams.get('branch')) {
      setSearchParams(writeDashboardParams(searchParams, range), { replace: true });
    }
  }, [searchParams, range, setSearchParams]);

  const updateView = useCallback((patch) => {
    setSearchParams((current) => writeDashboardParams(current, { ...readDashboardParams(current), ...patch }));
  }, [setSearchParams]);

  useEffect(() => {
    if (!canChangeScope) return;
    let cancelled = false;
    getBranches()
      .then((list) => {
        if (!cancelled) setBranchOptions(Array.isArray(list) ? list : []);
      })
      .catch((err) => console.error('Failed to load branches', err))
      .finally(() => {
        if (!cancelled) setBranchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canChangeScope]);

  const selectedBranchName = useMemo(() => {
    if (selectedBranches.length === 0) return 'All Branches';
    const match = branchOptions.find((b) => String(b.id) === selectedBranches[0]);
    return match?.name || selectedBranches[0];
  }, [selectedBranches, branchOptions]);

  const exportLabel = `${describeRange(range)} · ${selectedBranchName}`;

  const handleExportPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      await downloadPdfFromElement('superadmin-system-dashboard', 'Organization_Overview.pdf');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleExportExcel = () => {
    exportAnalyticsToExcel(dashboardData, exportLabel);
  };

  const handleExportCsv = () => {
    exportAnalyticsToCsv(dashboardData, exportLabel);
  };

  // Section-level failure state
  const [sectionErrors, setSectionErrors] = useState({
    kpis: null,
    branchComparison: null,
    activity: null,
    charts: null,
  });

  const [dashboardData, setDashboardData] = useState(() => adaptSystemDashboard(null, describeRange(range)));
  const [isLoaded, setIsLoaded] = useState(false);

  // Loads real figures from the ticket service for the selected range and branch. A failed request marks
  // every section unavailable but keeps the last good data on screen.
  // Pass { forceRefresh: true } to bypass the server cache. Also used as a click handler, so the argument
  // may be a click event; only an explicit forceRefresh: true counts.
  const loadData = useCallback(async (options) => {
    const forceRefresh = options?.forceRefresh === true;
    const view = { rangeId, from, to, branches: branchKey ? branchKey.split(',') : [] };
    setIsRefreshing(true);
    try {
      const params = toDashboardApiParams(view);
      // force_refresh is the only spelling SuperAdminDashboardController reads.
      if (forceRefresh) params.force_refresh = true;
      const api = await getSystemDashboard(params);
      setDashboardData(adaptSystemDashboard(api, describeRange(view)));
      setSectionErrors({ kpis: null, branchComparison: null, activity: null, charts: null });
      setIsLoaded(true);
    } catch (err) {
      console.error('Failed to load system dashboard data', err);
      setSectionErrors({
        kpis: UNAVAILABLE_MESSAGE,
        branchComparison: UNAVAILABLE_MESSAGE,
        activity: UNAVAILABLE_MESSAGE,
        charts: UNAVAILABLE_MESSAGE,
      });
    } finally {
      setIsRefreshing(false);
    }
  }, [rangeId, from, to, branchKey]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Keep figures near real time without a manual refresh.
  useEffect(() => {
    const timer = setInterval(loadData, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [loadData]);

  const handleRefresh = () => {
    loadData();
    reloadSyncStatus();
  };

  const handleSort = (field) => {
    setSort((prev) =>
      prev.field === field
        ? { field, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { field, direction: field === 'name' || field === 'region' || field === 'health' ? 'asc' : 'desc' }
    );
  };

  const isDefaultSort = sort.field === DEFAULT_SORT.field && sort.direction === DEFAULT_SORT.direction;
  const activeSortLabel = BRANCH_COLUMNS.find((c) => c.field === sort.field)?.label ?? sort.field;
  const branchRows = dashboardData?.branchComparison || [];

  const sortedBranches = useMemo(() => {
    let list = branchRows;
    if (branchSearch.trim()) {
      const query = branchSearch.toLowerCase();
      list = list.filter(
        (b) =>
          b.name.toLowerCase().includes(query) ||
          b.code.toLowerCase().includes(query) ||
          (b.region || '').toLowerCase().includes(query)
      );
    }
    return sortBranches(list, sort);
  }, [branchRows, branchSearch, sort]);

  const isHighlighted = (b) => selectedBranches.length > 0 && selectedBranches.includes(String(b.slug));

  // Branch tickets & SLA comparison chart data
  const branchChartData = useMemo(() => {
    if (!dashboardData?.branchComparison) return null;
    const labels = dashboardData.branchComparison.map((b) => b.code);
    return {
      labels,
      datasets: [
        {
          type: 'bar',
          label: 'Total Tickets',
          data: dashboardData.branchComparison.map((b) => b.totalTickets),
          backgroundColor: 'rgba(37, 37, 120, 0.85)',
          borderRadius: 6,
          yAxisID: 'y',
        },
        {
          type: 'bar',
          label: 'Resolved Tickets',
          data: dashboardData.branchComparison.map((b) => b.resolvedTickets),
          backgroundColor: 'rgba(16, 185, 129, 0.85)',
          borderRadius: 6,
          yAxisID: 'y',
        },
        {
          type: 'line',
          label: 'SLA Compliance (%)',
          data: dashboardData.branchComparison.map((b) => b.slaCompliance),
          borderColor: 'rgba(245, 158, 11, 1)',
          backgroundColor: 'rgba(245, 158, 11, 0.1)',
          borderWidth: 2,
          pointRadius: 4,
          yAxisID: 'y1',
        },
      ],
    };
  }, [dashboardData]);

  const kpis = dashboardData.systemKpis;
  const csatValue = !kpis.csatAvailable
    ? 'Unavailable'
    : kpis.overallAvgCsat != null
    ? `${kpis.overallAvgCsat} / 5.0`
    : 'No ratings';
  const csatSubtitle = !kpis.csatAvailable
    ? 'Customer feedback service unavailable'
    : kpis.csatResponses
    ? `from ${plural(kpis.csatResponses, 'survey')}${kpis.csatResponseRate != null ? ` (${Math.round(kpis.csatResponseRate)}%)` : ''}`
    : 'No surveys returned in this period';

  const backlogParts = [plural(dashboardData.escalatedTickets, 'escalated', 'escalated')];
  if (dashboardData.unassignedTickets != null) backlogParts.push(`${dashboardData.unassignedTickets} unassigned`);

  return (
    <div id="superadmin-system-dashboard" className="space-y-6">
      <div className="space-y-4">
        <PageHeader
          title="Organization Overview"
          subtitle="Organization-wide monitoring across all branches"
          showClock={false}
          className="mb-0"
          actions={
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <DataSyncStatus status={syncStatus} error={syncError} className="mr-2" />

              <Button
                variant="outline"
                size="sm"
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="text-xs"
              >
                <RefreshCw className={cn('w-3.5 h-3.5 mr-1.5 text-accent', isRefreshing && 'animate-spin')} />
                Refresh
              </Button>

              {/* Export Dropdown Button (PDF, Excel, CSV, Print) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isGeneratingPdf}
                    className="text-xs gap-1.5 font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-accent" />
                    <span>{isGeneratingPdf ? 'Exporting...' : 'Export'}</span>
                    <ChevronDown className="w-3 h-3 text-muted-foreground ml-0.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1">
                  <DropdownMenuItem onClick={handleExportPdf} className="cursor-pointer gap-2 py-2">
                    <FileText className="w-4 h-4 text-rose-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Export as PDF</span>
                      <span className="text-[10px] text-muted-foreground">Download visual PDF report</span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportExcel} className="cursor-pointer gap-2 py-2">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Export as Excel (.xlsx)</span>
                      <span className="text-[10px] text-muted-foreground">Download workbook format</span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportCsv} className="cursor-pointer gap-2 py-2">
                    <FileCode className="w-4 h-4 text-sky-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Export as CSV</span>
                      <span className="text-[10px] text-muted-foreground">Download raw table data</span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={triggerPdfPrint} className="cursor-pointer gap-2 py-2">
                    <Printer className="w-4 h-4 text-slate-500 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-semibold text-xs text-foreground">Print View</span>
                      <span className="text-[10px] text-muted-foreground">Direct printer / system print dialog</span>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          }
        />

        {/* Filter bar: branch scope (left) and date range (right) */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 bg-card rounded-xl shadow-xs border border-border p-2 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            {canChangeScope && (
              <BranchScopeSelect
                branches={branchOptions}
                value={selectedBranches}
                loading={branchesLoading}
                onChange={(branches) => updateView({ branches })}
              />
            )}
          </div>
          <div className="flex justify-start sm:justify-end overflow-x-auto">
            <DateRangeSegmented
              rangeId={rangeId}
              from={from}
              to={to}
              onChange={(next) => updateView(next)}
            />
          </div>
        </div>
      </div>

      {/* KPI Summary Cards */}
      {sectionErrors.kpis ? (
        <div className="bg-card rounded-xl border border-destructive/30 p-4 text-center">
          <p className="text-xs font-semibold text-destructive mb-2">Data unavailable. System KPIs could not be loaded.</p>
          <Button size="sm" variant="outline" onClick={loadData}>Retry</Button>
        </div>
      ) : (
        <div
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4"
          aria-busy={!isLoaded}
          aria-label={isLoaded ? undefined : 'Loading system KPIs'}
        >
          <MetricCard
            loading={!isLoaded}
            title="Total Tickets"
            value={dashboardData.totalTickets}
            subtitle={<TotalTicketsSubtitle data={dashboardData} range={range} />}
            wrapSubtitle
            icon={<Inbox className="w-5 h-5 text-accent" />}
            iconBg="bg-blue-50 text-accent"
            showTooltip={false}
          />

          <MetricCard
            loading={!isLoaded}
            title="Open Backlog"
            value={dashboardData.activeEscalated}
            subtitle={backlogParts.join(' · ')}
            wrapSubtitle
            icon={<Layers className="w-5 h-5 text-amber-600" />}
            iconBg="bg-amber-50 text-amber-600"
            showTooltip={false}
          />

          <MetricCard
            loading={!isLoaded}
            title="SLA Compliance"
            value={kpis.overallSlaCompliance != null ? `${kpis.overallSlaCompliance}%` : 'Unavailable'}
            subtitle={`${plural(dashboardData.slaBreaches, 'breach', 'breaches')} · target ≥ ${SLA_TARGET_PERCENT}%`}
            wrapSubtitle
            icon={<ShieldCheck className="w-5 h-5 text-emerald-600" />}
            iconBg="bg-emerald-50 text-emerald-600"
            showTooltip={false}
          />

          <MetricCard
            loading={!isLoaded}
            title="Avg Resolution Time"
            value={kpis.overallResolutionTime != null ? `${kpis.overallResolutionTime} hrs` : 'Unavailable'}
            subtitle={
              kpis.avgFirstResponseTime != null
                ? `First response avg ${kpis.avgFirstResponseTime} hrs`
                : 'No first responses in this period'
            }
            wrapSubtitle
            icon={<Clock className="w-5 h-5 text-accent" />}
            iconBg="bg-blue-50 text-accent"
            showTooltip={false}
          />

          <MetricCard
            loading={!isLoaded}
            title="Avg CSAT"
            value={csatValue}
            subtitle={csatSubtitle}
            wrapSubtitle
            icon={<Smile className="w-5 h-5 text-amber-600" />}
            iconBg="bg-amber-50 text-amber-600"
            showTooltip={false}
          />
        </div>
      )}

      {/* Branch Comparison & Performance Ranking */}
      <div className="bg-card rounded-xl shadow-xs border border-border p-4 transition-all">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h3 className="text-sm font-bold text-slate-dark">Branch Comparison &amp; Performance Ranking</h3>
                <InfoTooltip content={METRIC_DEFINITIONS.branchComparison} />
              </div>
              <p className="text-[11px] text-slate-muted" aria-live="polite">
                {isDefaultSort
                  ? 'Sorted by Health (worst first)'
                  : `Sorted by ${activeSortLabel} (${sort.direction === 'asc' ? 'ascending' : 'descending'})`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            {!isDefaultSort && (
              <Button variant="ghost" size="sm" className="text-xs h-8 gap-1.5 text-accent" onClick={() => setSort(DEFAULT_SORT)}>
                <RotateCcw className="w-3.5 h-3.5" />
                Reset to Health (worst first)
              </Button>
            )}
            <div className="relative w-full sm:w-80">
                <Search className="w-3.5 h-3.5 text-slate-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search branches..."
                  aria-label="Search branches"
                  value={branchSearch}
                  onChange={(e) => setBranchSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-page border border-border rounded-lg text-slate-dark placeholder:text-slate-muted focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
          </div>
        </div>

        {/* Responsive Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-sans">
            <thead className="bg-page border-b border-border text-slate-muted font-semibold">
              <tr>
                {BRANCH_COLUMNS.map((col) => {
                  const active = sort.field === col.field;
                  const SortIcon = !active ? ArrowUpDown : sort.direction === 'asc' ? ArrowUp : ArrowDown;
                  return (
                    <th
                      key={col.field}
                      scope="col"
                      aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
                      className="py-3 px-3"
                    >
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleSort(col.field)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded hover:text-slate-dark transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent whitespace-nowrap',
                            active && 'text-slate-dark'
                          )}
                        >
                          <span>{col.label}</span>
                          <SortIcon className={cn('w-3 h-3', active ? 'text-accent' : 'text-slate-muted')} aria-hidden="true" />
                        </button>
                        {col.info && <InfoTooltip content={col.info} />}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {sectionErrors.branchComparison ? (
                <tr>
                  <td colSpan={BRANCH_COLUMNS.length} className="py-8 text-center">
                    <p className="text-xs font-semibold text-destructive mb-2">{sectionErrors.branchComparison}</p>
                    <Button size="sm" variant="outline" onClick={loadData}>Retry</Button>
                  </td>
                </tr>
              ) : sortedBranches.length === 0 ? (
                <tr>
                  <td colSpan={BRANCH_COLUMNS.length} className="py-8 text-center text-slate-muted">
                    {branchSearch.trim() ? 'No branches matching search criteria.' : 'No branches to compare.'}
                  </td>
                </tr>
              ) : (
                sortedBranches.map((b) => {
                  const highlighted = isHighlighted(b);
                  return (
                    <tr
                      key={b.id}
                      aria-current={highlighted ? 'true' : undefined}
                      data-highlighted={highlighted ? 'true' : undefined}
                      className={cn(
                        'transition-colors',
                        highlighted ? 'bg-blue-50 ring-1 ring-inset ring-accent' : 'hover:bg-slate-50/80'
                      )}
                    >
                      <td className="py-3 px-3 font-semibold text-slate-dark">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span>{b.name}</span>
                          <span className="text-[10px] text-accent font-mono bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                            {b.code}
                          </span>
                          {highlighted && (
                            <Badge variant="medium-info" size="sm">Selected</Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-muted">{b.region || '—'}</td>
                      <td className="py-3 px-3 font-medium text-slate-dark">{b.totalTickets}</td>
                      <td className="py-3 px-3 font-medium text-slate-dark">{b.activeTickets}</td>
                      <td className="py-3 px-3 text-emerald-600 font-medium">{b.resolvedTickets}</td>
                      <td className="py-3 px-3 font-semibold">
                        <span className={branchHealthTextClass(b.healthStatus)}>
                          {b.totalTickets === 0 || b.slaCompliance == null ? '—' : `${b.slaCompliance}%`}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-slate-dark">{b.avgResolutionTime != null ? `${b.avgResolutionTime} hrs` : '—'}</td>
                      <td className="py-3 px-3 text-amber-700 font-medium">{b.avgCsat != null ? `★ ${b.avgCsat}` : '—'}</td>
                      <td className="py-3 px-3">
                        <Badge variant={branchHealthBadgeVariant(b.healthStatus)} size="sm">
                          {b.healthStatus}
                        </Badge>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2-Column Grid: Multi-Branch Chart Comparison & Recent Activity Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Multi-Branch Volume Comparison Chart */}
        <div className="bg-card rounded-xl shadow-xs border border-border p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <TrendingUp className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-dark">Branch Volume vs. SLA Target</h3>
                <p className="text-[11px] text-slate-muted">Direct comparison of branch throughput and compliance.</p>
              </div>
            </div>
          </div>
          {branchChartData && (
            <div className="h-[220px]">
              <Bar
                data={branchChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  plugins: {
                    legend: {
                      position: 'top',
                      labels: { usePointStyle: true, pointStyle: 'circle', font: { family: 'Poppins', size: 10 } },
                    },
                  },
                  scales: {
                    x: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 10 } } },
                    y: {
                      type: 'linear',
                      position: 'left',
                      title: { display: true, text: 'Tickets', font: { size: 10 } },
                      ticks: { font: { size: 10 } },
                    },
                    y1: {
                      type: 'linear',
                      position: 'right',
                      grid: { display: false },
                      min: 70,
                      max: 100,
                      title: { display: true, text: 'SLA %', font: { size: 10 } },
                      ticks: { font: { size: 10 } },
                    },
                  },
                }}
              />
            </div>
          )}
        </div>

        {/* Section 3: Recent Activity Feed (with clickable ticket links) */}
        <div className="bg-card rounded-xl shadow-xs border border-border p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Activity className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-dark">Live Recent Activity Feed</h3>
                  <p className="text-[11px] text-slate-muted">Real-time creations, escalations, and status updates.</p>
                </div>
              </div>
              <Badge variant="medium-info" size="sm" className="text-[10px]">
                Live Stream
              </Badge>
            </div>

            <div className="divide-y divide-border/60">
              {sectionErrors.activity ? (
                <div className="py-6 text-center">
                  <p className="text-xs font-semibold text-destructive mb-2">{sectionErrors.activity}</p>
                  <Button size="sm" variant="outline" onClick={loadData}>Retry</Button>
                </div>
              ) : dashboardData.recentActivity.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-muted">No recent activity recorded.</p>
              ) : dashboardData.recentActivity.map((evt) => (
                <div
                  key={evt.id}
                  className="py-2.5 flex items-start justify-between gap-3 hover:bg-slate-50/50 p-1.5 rounded-lg transition-colors group"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-slate-dark">{evt.eventType}</span>
                      <span className="text-[10px] text-slate-muted">• {evt.branch}</span>
                      {evt.priority && (
                        <Badge
                          variant={
                            evt.priority === 'Critical'
                              ? 'medium-destructive'
                              : evt.priority === 'High'
                              ? 'medium-warning'
                              : 'medium-info'
                          }
                          size="sm"
                          className="text-[9px] py-0 px-1.5"
                        >
                          {evt.priority}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-slate-muted line-clamp-1">
                      <strong className="text-slate-dark font-mono text-[11px] mr-1">{evt.ticketId}:</strong>
                      {evt.ticketSubject || evt.details}
                    </p>
                    <p className="text-[10px] text-slate-muted">
                      By <strong className="text-slate-dark">{evt.actor}</strong> • {formatRelativeTime(evt.timestamp)}
                    </p>
                  </div>

                  {/* Clickable ticket inspection trigger */}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedTicket(evt)}
                    className="shrink-0 h-7 px-2 text-xs text-accent hover:bg-blue-50"
                    title={`Inspect details for ${evt.ticketId}`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 mr-1" />
                    Inspect
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Ticket Inspection Modal */}
      {selectedTicket && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 overscroll-none">
          <div className="bg-card rounded-2xl border border-border shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto overscroll-contain p-6 space-y-4 font-sans animate-in fade-in-0 zoom-in-95">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-accent" />
                <h3 className="text-base font-bold text-slate-dark">Ticket Activity Detail</h3>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedTicket(null)}
                className="h-8 w-8 p-0 rounded-full text-slate-muted"
              >
                ✕
              </Button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between bg-page p-3 rounded-lg border border-border">
                <span className="text-slate-muted font-medium">Ticket Reference</span>
                <span className="font-mono font-bold text-accent">{selectedTicket.ticketId}</span>
              </div>
              <div>
                <p className="text-slate-muted mb-1 font-medium">Subject</p>
                <p className="text-sm font-semibold text-slate-dark">{selectedTicket.ticketSubject}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-page p-2.5 rounded-lg border border-border">
                  <span className="text-slate-muted block text-[10px]">Branch Location</span>
                  <span className="font-semibold text-slate-dark">{selectedTicket.branch}</span>
                </div>
                <div className="bg-page p-2.5 rounded-lg border border-border">
                  <span className="text-slate-muted block text-[10px]">Event Action</span>
                  <span className="font-semibold text-slate-dark">{selectedTicket.eventType}</span>
                </div>
                <div className="bg-page p-2.5 rounded-lg border border-border">
                  <span className="text-slate-muted block text-[10px]">Actor / Trigger</span>
                  <span className="font-semibold text-slate-dark">{selectedTicket.actor}</span>
                </div>
                <div className="bg-page p-2.5 rounded-lg border border-border">
                  <span className="text-slate-muted block text-[10px]">Event Recorded At</span>
                  <span className="font-semibold text-slate-dark">{formatDisplayDate(selectedTicket.timestamp)}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button
                variant="default"
                size="sm"
                onClick={() => setSelectedTicket(null)}
              >
                Close Inspection
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
