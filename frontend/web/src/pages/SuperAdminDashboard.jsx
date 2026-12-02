import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Inbox,
  Layers,
  ShieldCheck,
  Clock,
  Smile,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Search,
  RefreshCw,
  Building2,
  FileText,
  Download,
  ChevronDown,
  FileSpreadsheet,
  RotateCcw,
} from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import useEtlSyncStatus from '@/hooks/useEtlSyncStatus';
import usePredictiveAnalyticsEnabled from '@/hooks/usePredictiveAnalyticsEnabled';
import { MetricCard } from '@/components/ui/metric-card';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { InfoTooltip } from '@/components/ui/tooltip';
import DataSyncStatus from '@/components/superadmin/DataSyncStatus';
import BranchScopeSelect from '@/components/superadmin/BranchScopeSelect';
import DateRangeSegmented from '@/components/superadmin/DateRangeSegmented';
import { useAuth } from '@/context/AuthContext';
import {
  exportSuperAdminDashboardPdf,
  exportAdminDashboardPdf,
  exportAnalyticsToExcel,
  exportAnalyticsToCsv,
  exportPredictiveToExcel,
  exportPredictiveToCsv,
  PDF_EXPORT_ERROR,
} from '@/utils/reportExportUtils';
import { useToast } from '@/context/ToastContext';
import {
  adaptSystemDashboard,
  METRIC_DEFINITIONS,
} from '@/services/dashboardAnalyticsService';
import {
  getSystemDashboard,
  getBranches,
  getAdminDashboard,
  getAdminPredictiveInsights,
} from '@/services/ticketService';
import OperationalChartsGrid from '@/components/admin/OperationalChartsGrid';
import PredictiveAnalyticsDisabledState from '@/components/admin/PredictiveAnalyticsDisabledState';
import PredictiveAnalytics from './PredictiveAnalytics';
import { Skeleton } from '@/components/ui/skeleton';
import {
  readDashboardParams,
  writeDashboardParams,
  toDashboardApiParams,
  describeRange,
  previousPeriodLabel,
  getRangeOption,
} from '@/utils/dashboardRange';
import {
  compareBranchesByHealth,
  branchHealthBadgeVariant,
  branchHealthTextClass,
  HEALTH_RULE_DESCRIPTION,
  SLA_TARGET_PERCENT,
} from '@/utils/branchHealth';
import { cn } from '@/lib/utils';

const REFRESH_INTERVAL_MS = 60000;
const UNAVAILABLE_MESSAGE = 'Data unavailable. This section could not be loaded.';

// The organization level charts. Employee Performance and Workload are left out: across every branch they
// become long technician lists, and both have their own pages under /superadmin/employees and /departments.
const SUPERADMIN_CHART_SECTIONS = ['trends', 'sla', 'csat', 'recurring'];

const DEFAULT_SORT = Object.freeze({ field: 'health', direction: 'asc' });

const BRANCH_COLUMNS = [
  { field: 'name', label: 'Branch Name' },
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

class PredictiveErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error, errorInfo) {
    console.error('PredictiveAnalytics error caught by ErrorBoundary:', error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-card rounded-xl border border-destructive/20 p-6 text-center space-y-3">
          <p className="text-sm font-semibold text-destructive">Unable to load Predictive Analytics view.</p>
          <Button variant="default" size="sm" onClick={() => this.setState({ hasError: false })}>
            Retry Analytics View
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function SuperAdminDashboard({ initialTab = 'overview' }) {
  const { user } = useAuth() || {};
  const canChangeScope = isSuperAdminRole(user?.role);

  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const activeTab =
    tabParam === 'predictive'
      ? 'predictive'
      : tabParam === 'overview'
      ? 'overview'
      : initialTab === 'predictive'
      ? 'predictive'
      : 'overview';
  const range = useMemo(() => readDashboardParams(searchParams), [searchParams]);
  const { rangeId, from, to } = range;
  const selectedBranches = useMemo(() => (canChangeScope ? range.branches : []), [canChangeScope, range.branches]);
  const branchKey = selectedBranches.join(',');
  const horizonDays = rangeId === '30d' || rangeId === '90d' ? 30 : 7;

  const [branchOptions, setBranchOptions] = useState([]);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchSearch, setBranchSearch] = useState('');
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const toast = useToast();

  const { status: syncStatus, error: syncError, reload: reloadSyncStatus } = useEtlSyncStatus({ refreshMs: REFRESH_INTERVAL_MS });
  const { enabled: predictiveEnabled, loading: predictiveConfigLoading } = usePredictiveAnalyticsEnabled();

  // Write the resolved defaults into the URL once, so the address bar always shows a shareable view.
  useEffect(() => {
    if (!searchParams.get('range') || !searchParams.get('branch')) {
      setSearchParams(writeDashboardParams(searchParams, range), { replace: true });
    }
  }, [searchParams, range, setSearchParams]);

  const updateView = useCallback((patch) => {
    setSearchParams((current) => writeDashboardParams(current, { ...readDashboardParams(current), ...patch }));
  }, [setSearchParams]);

  const setActiveTab = useCallback((nextTab) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (nextTab === 'predictive') {
        next.set('tab', 'predictive');
      } else {
        next.delete('tab');
      }
      return next;
    });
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

  // Section-level failure state
  const [sectionErrors, setSectionErrors] = useState({
    kpis: null,
    branchComparison: null,
  });

  const [dashboardData, setDashboardData] = useState(() => adaptSystemDashboard(null, describeRange(range)));
  const [isLoaded, setIsLoaded] = useState(false);

  // Operational charts (ticket trends, SLA, CSAT, recurring issues) come from the
  // same endpoint the Branch Admin dashboard uses, so both roles see identical formulas; here they are
  // combined across all branches or narrowed to the picked one. Loaded separately so a failure there
  // never blanks the KPI strip or branch comparison above.
  const [operationalData, setOperationalData] = useState(null);
  const [operationalError, setOperationalError] = useState(null);
  const operationalSeq = useRef(0);

  const [predictiveData, setPredictiveData] = useState(null);
  const [predictiveError, setPredictiveError] = useState(false);
  const [predictiveLoading, setPredictiveLoading] = useState(false);
  const predictiveSeq = useRef(0);

  const loadPredictive = useCallback(async ({ forceRefresh = false } = {}) => {
    if (predictiveConfigLoading || !predictiveEnabled) return;
    const seq = ++predictiveSeq.current;
    setPredictiveLoading(true);
    try {
      const params = { horizon_days: horizonDays };
      if (canChangeScope) {
        params.branch_id = branchKey ? branchKey.split(',')[0] : 'all';
      }
      if (forceRefresh) params.force_refresh = true;
      const data = await getAdminPredictiveInsights(params);
      if (seq !== predictiveSeq.current) return;
      setPredictiveData(data || null);
      setPredictiveError(false);
    } catch (err) {
      if (seq !== predictiveSeq.current) return;
      console.error('Failed to load predictive insights', err);
      setPredictiveError(true);
    } finally {
      if (seq === predictiveSeq.current) {
        setPredictiveLoading(false);
      }
    }
  }, [canChangeScope, branchKey, horizonDays, predictiveEnabled, predictiveConfigLoading]);

  // Loads real figures from the ticket service for the selected range and branch. A failed request marks
  // every section unavailable but keeps the last good data on screen.
  // Pass { forceRefresh: true } to bypass the server cache. Also used as a click handler, so the argument
  // may be a click event; only an explicit forceRefresh: true counts.
  const loadOperational = useCallback(async (params) => {
    const seq = ++operationalSeq.current;
    try {
      const data = await getAdminDashboard(params);
      // A newer range or branch was picked while this was in flight: keep the newer answer.
      if (seq !== operationalSeq.current) return;
      setOperationalData(data || null);
      setOperationalError(null);
    } catch (err) {
      if (seq !== operationalSeq.current) return;
      console.error('Failed to load operational charts', err);
      setOperationalError(UNAVAILABLE_MESSAGE);
    }
  }, []);

  const loadData = useCallback(async (options) => {
    const forceRefresh = options?.forceRefresh === true;
    const view = { rangeId, from, to, branches: branchKey ? branchKey.split(',') : [] };
    setIsRefreshing(true);
    try {
      const params = toDashboardApiParams(view);
      // force_refresh is the only spelling SuperAdminDashboardController reads.
      if (forceRefresh) params.force_refresh = true;
      loadOperational({ ...params });
      const api = await getSystemDashboard(params);
      setDashboardData(adaptSystemDashboard(api, describeRange(view)));
      setSectionErrors({ kpis: null, branchComparison: null });
      setIsLoaded(true);
    } catch (err) {
      console.error('Failed to load system dashboard data', err);
      setSectionErrors({
        kpis: UNAVAILABLE_MESSAGE,
        branchComparison: UNAVAILABLE_MESSAGE,
      });
    } finally {
      setIsRefreshing(false);
    }
  }, [rangeId, from, to, branchKey, loadOperational]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Keep figures near real time without a manual refresh.
  useEffect(() => {
    const timer = setInterval(loadData, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [loadData]);

  useEffect(() => {
    if (predictiveConfigLoading || !predictiveEnabled || activeTab !== 'predictive') return;
    loadPredictive();
  }, [activeTab, predictiveEnabled, predictiveConfigLoading, loadPredictive]);

  const handleRefresh = () => {
    loadData();
    reloadSyncStatus();
    if (!predictiveConfigLoading && predictiveEnabled && activeTab === 'predictive') {
      loadPredictive();
    }
  };

  const handleSort = (field) => {
    setSort((prev) =>
      prev.field === field
        ? { field, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { field, direction: field === 'name' || field === 'health' ? 'asc' : 'desc' }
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
          b.code.toLowerCase().includes(query)
      );
    }
    return sortBranches(list, sort);
  }, [branchRows, branchSearch, sort]);

  const isHighlighted = (b) => selectedBranches.length > 0 && selectedBranches.includes(String(b.slug));

  const handleExportPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      if (activeTab === 'predictive') {
        await exportAdminDashboardPdf({
          activeTab: 'predictive',
          analyticsData: { predictive: predictiveData, dashboard: operationalData },
          branchName: selectedBranchName,
          period: getRangeOption(rangeId).longLabel,
          dateFrom: from,
          dateTo: to,
          user,
          containerId: 'predictive-analytics-report',
        });
      } else {
        await exportSuperAdminDashboardPdf({
          dashboardData,
          operationalData,
          sortedBranches,
          range,
          branchName: selectedBranchName,
          syncStatus,
          user,
          containerId: 'superadmin-system-dashboard',
        });
      }
    } catch {
      toast.error(PDF_EXPORT_ERROR, 'Export failed');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  // Excel and CSV share one dataset builder, so both files hold the same rows; the branch and range
  // go in as separate fields so the file header names the real scope instead of a default branch.
  const runTabularExport = (format) => {
    const scope = { branchName: selectedBranchName, period: describeRange(range) };
    if (activeTab === 'predictive') {
      (format === 'csv' ? exportPredictiveToCsv : exportPredictiveToExcel)(predictiveData, scope);
      return;
    }
    (format === 'csv' ? exportAnalyticsToCsv : exportAnalyticsToExcel)(dashboardData, { ...scope, activeTab: 'overview' });
  };
  const handleExportExcel = () => runTabularExport('xlsx');
  const handleExportCsv = () => runTabularExport('csv');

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
              <DataSyncStatus status={syncStatus} error={syncError} predictiveEnabled={predictiveEnabled} className="mr-2" />

              <Button
                variant="outline"
                size="sm"
                onClick={handleRefresh}
                disabled={isRefreshing || (activeTab === 'predictive' && predictiveLoading)}
                className="text-xs"
              >
                <RefreshCw
                  className={cn(
                    'w-3.5 h-3.5 mr-1.5 text-accent',
                    (isRefreshing || (activeTab === 'predictive' && predictiveLoading)) && 'animate-spin'
                  )}
                />
                Refresh
              </Button>

              {/* Export Dropdown Button (PDF, Excel, CSV, Print) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isGeneratingPdf || (activeTab === 'predictive' && !predictiveEnabled)}
                    className="text-xs gap-1.5 font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-accent" />
                    <span>{isGeneratingPdf ? 'Exporting...' : 'Export'}</span>
                    <ChevronDown className="w-3 h-3 text-muted-foreground ml-0.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1">
                  <DropdownMenuItem onClick={handleExportPdf} className="cursor-pointer gap-2 py-2">
                    <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                    <span className="text-xs text-foreground">Export as PDF</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportExcel} className="cursor-pointer gap-2 py-2">
                    <FileSpreadsheet className="w-4 h-4 text-muted-foreground shrink-0" />
                    <span className="text-xs text-foreground">Export as Excel (.xlsx)</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportCsv} className="cursor-pointer gap-2 py-2">
                    <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                    <span className="text-xs text-foreground">Export as CSV (.csv)</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          }
        />

        {/* Tab Switcher */}
        <div className="pt-2 border-b border-slate-200 print:hidden">
          <div role="tablist" aria-label="Dashboard views" className="flex items-center gap-2 sm:gap-8 overflow-x-auto no-scrollbar -mb-px">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'overview'}
              onClick={() => setActiveTab('overview')}
              className={cn(
                'px-3 py-2 sm:px-1 sm:pb-3 sm:pt-1 text-xs sm:text-sm transition-all relative cursor-pointer border-b-2 font-medium shrink-0 whitespace-nowrap',
                activeTab === 'overview'
                  ? 'border-[#252578] text-[#252578] font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
              )}
            >
              Overview
            </button>
            {predictiveEnabled && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'predictive'}
                onClick={() => setActiveTab('predictive')}
                className={cn(
                  'px-3 py-2 sm:px-1 sm:pb-3 sm:pt-1 text-xs sm:text-sm transition-all relative cursor-pointer border-b-2 font-medium shrink-0 whitespace-nowrap',
                  activeTab === 'predictive'
                    ? 'border-[#252578] text-[#252578] font-semibold'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
                )}
              >
                Predictive Analytics
              </button>
            )}
          </div>
        </div>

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

      {activeTab === 'predictive' ? (
        predictiveConfigLoading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Skeleton className="h-[300px] w-full rounded-xl" />
            <Skeleton className="h-[300px] w-full rounded-xl" />
          </div>
        ) : !predictiveEnabled ? (
          <PredictiveAnalyticsDisabledState
            isSuperAdmin={canChangeScope}
            onBackToOverview={() => setActiveTab('overview')}
          />
        ) : (
        <PredictiveErrorBoundary>
          <PredictiveAnalytics
            selectedPreset={getRangeOption(rangeId).longLabel}
            analyticsData={{
              predictive: predictiveData,
              predictive_error: predictiveError,
              predictive_loading: predictiveLoading,
              dashboard: operationalData,
            }}
            branch={{ id: selectedBranches[0] || 'all', name: selectedBranchName }}
            onRetry={() => loadPredictive()}
          />
        </PredictiveErrorBoundary>
        )
      ) : (
        <>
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

      {/* Operational analytics shared with the Branch Admin dashboard */}
      <section aria-labelledby="operational-analytics-heading" className="space-y-4">
        <div>
          <h2 id="operational-analytics-heading" className="text-base font-bold text-slate-dark">Operational Analytics</h2>
          <p className="text-xs text-slate-muted">
            Ticket trends, SLA, customer satisfaction, and recurring issues for the selected range and branch.
          </p>
        </div>
        {operationalError && !operationalData ? (
          <div role="alert" className="bg-card rounded-xl border border-border p-6 text-center text-sm text-slate-muted">
            {operationalError}
          </div>
        ) : !operationalData ? (
          <div data-testid="operational-charts-skeleton" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {SUPERADMIN_CHART_SECTIONS.map((key) => (
              <Skeleton key={key} className="h-[300px] w-full rounded-xl" />
            ))}
          </div>
        ) : (
          <OperationalChartsGrid dashboardData={operationalData} sections={SUPERADMIN_CHART_SECTIONS} />
        )}
      </section>
        </>
      )}

    </div>
  );
}
