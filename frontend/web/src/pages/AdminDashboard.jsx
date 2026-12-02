import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useLocation, useNavigate, useSearchParams, useInRouterContext } from 'react-router-dom';
import {
  ChevronDown,
  FileSpreadsheet,
  ShieldCheck,
  Users,
  Smile,
  Inbox,
  Clock,
  FileText,
  Download,
  Calendar,
} from 'lucide-react';
import {
  exportAnalyticsToExcel,
  exportAnalyticsToCsv,
  exportPredictiveToExcel,
  exportPredictiveToCsv,
  exportAdminDashboardPdf,
  PDF_EXPORT_ERROR,
} from '@/utils/reportExportUtils';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import PredictiveAnalytics from './PredictiveAnalytics';
import DepartmentPerformanceView from '@/components/admin/DepartmentPerformanceView';
import EmployeePerformanceView from '@/components/admin/EmployeePerformanceView';
import OperationalChartsGrid from '@/components/admin/OperationalChartsGrid';
import PredictiveAnalyticsDisabledState from '@/components/admin/PredictiveAnalyticsDisabledState';
import usePredictiveAnalyticsEnabled from '@/hooks/usePredictiveAnalyticsEnabled';
import { useBranch } from '@/context/BranchContext';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import BranchSelector from '@/components/BranchSelector';
import { PageHeader } from '@/components/ui/page-header';
import { MetricCard } from '@/components/ui/metric-card';
import OpenEscalationsCard from '@/components/admin/OpenEscalationsCard';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  DATE_RANGE_ERROR_MESSAGE,
  isDateRangeValid,
  resolveStartDateUpdate,
  resolveEndDateUpdate,
} from '@/utils/dateUtils';
import {
  getAdminDashboard,
  getAdminEmployeePerformance,
  getAdminDepartmentPerformance,
  getAdminPredictiveInsights,
} from '@/services/ticketService';


// ─── Filter Options ──────────────────────────────────────────────────────────
const FILTER_OPTIONS = ['Today', 'Last 7 Days', 'Last 30 Days', 'Last 90 Days', 'Custom Range'];

const DASHBOARD_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'predictive', label: 'Predictive Analytics' },
  { id: 'departments', label: 'Departments' },
  { id: 'employees', label: 'Employees' },
];


class AnalyticsErrorBoundary extends React.Component {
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
          <Button
            variant="default"
            size="sm"
            onClick={() => this.setState({ hasError: false })}
          >
            Retry Analytics View
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function RouterTabResolver({ initialTab, onResolved, urlSyncRef }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const tabFromQuery = searchParams.get('tab');
    const tabFromPath = location.pathname.includes('/departments')
      ? 'departments'
      : location.pathname.includes('/employees')
      ? 'employees'
      : location.pathname.includes('/predictive')
      ? 'predictive'
      : location.pathname.endsWith('/dashboard')
      ? initialTab
      : null;

    const resolved = location.state?.tab || tabFromQuery || tabFromPath;
    if (resolved) {
      onResolved(resolved);
    }
  }, [location, searchParams, initialTab, onResolved]);

  useEffect(() => {
    urlSyncRef.current = (nextTab) => {
      if (!location.pathname.startsWith('/admin')) return;
      const target = nextTab === 'overview' ? '/admin/dashboard' : `/admin/dashboard?tab=${nextTab}`;
      navigate(target, { replace: true });
    };
    return () => {
      urlSyncRef.current = null;
    };
  }, [location.pathname, navigate, urlSyncRef]);

  return null;
}

// ─── Main Dashboard ──────────────────────────────────────────────────────────
export default function AdminDashboard({ initialTab = 'overview' }) {
  const inRouter = useInRouterContext();
  const [activeTab, setActiveTab] = useState(initialTab);
  const urlSyncRef = useRef(null);

  const handleSelectTab = useCallback((nextTab) => {
    setActiveTab(nextTab);
    urlSyncRef.current?.(nextTab);
  }, []);

  const { selectedBranch, selectedBranchId, selectBranch, isSuperAdmin } = useBranch();
  const { user: authUser } = useAuth() || {};
  const { enabled: predictiveEnabled, loading: predictiveConfigLoading } = usePredictiveAnalyticsEnabled();
  const visibleTabs = useMemo(
    () => (predictiveEnabled ? DASHBOARD_TABS : DASHBOARD_TABS.filter((tab) => tab.id !== 'predictive')),
    [predictiveEnabled]
  );
  const [branchSortBy, setBranchSortBy] = useState('total_tickets');
  const [branchSortDir, setBranchSortDir] = useState('desc');

  // Global Date Range State
  const todayStr = useMemo(() => new Date().toISOString().split('T')[0], []);
  const default7DaysAgo = useMemo(() => {
    const d = new Date(); d.setDate(d.getDate() - 7); return d.toISOString().split('T')[0];
  }, []);

  const [selectedPreset, setSelectedPreset] = useState('Last 7 Days');
  const [customStartDate, setCustomStartDate] = useState(default7DaysAgo);
  const [customEndDate, setCustomEndDate] = useState(todayStr);
  const [dateRangeError, setDateRangeError] = useState('');

  const globalDateFrom = useMemo(() => {
    if (selectedPreset === 'Custom Range') return customStartDate;
    const now = new Date();
    if (selectedPreset === 'Today') return now.toISOString().split('T')[0];
    if (selectedPreset === 'Last 7 Days') {
      const d = new Date(now); d.setDate(d.getDate() - 7); return d.toISOString().split('T')[0];
    }
    if (selectedPreset === 'Last 30 Days') {
      const d = new Date(now); d.setDate(d.getDate() - 30); return d.toISOString().split('T')[0];
    }
    if (selectedPreset === 'Last 90 Days') {
      const d = new Date(now); d.setDate(d.getDate() - 90); return d.toISOString().split('T')[0];
    }
    return '';
  }, [selectedPreset, customStartDate]);

  const globalDateTo = useMemo(() => {
    if (selectedPreset === 'Custom Range') return customEndDate;
    return new Date().toISOString().split('T')[0];
  }, [selectedPreset, customEndDate]);

  // Live Analytics Data State (AC-4, AC-5)
  const [dashboardData, setDashboardData] = useState(null);
  const [analyticsData, setAnalyticsData] = useState({
    dashboard: null,
    performance: { active_employees_count: 0, employees: [] },
    departments: { departments: [] },
    predictive: null,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [deptExportData, setDeptExportData] = useState(null);
  const [empExportRows, setEmpExportRows] = useState(null);
  const toast = useToast();

  // Each fetch takes a sequence number; a response is applied only if no newer fetch started since (spec 0031 AC-15).
  const analyticsRequestSeq = useRef(0);

  // Fetch live operational and performance records in a single unified request
  const fetchAnalytics = async (fromDate = globalDateFrom, toDate = globalDateTo) => {
    if (selectedPreset === 'Custom Range' && !isDateRangeValid(fromDate, toDate)) {
      setDateRangeError(DATE_RANGE_ERROR_MESSAGE);
      return;
    }
    const seq = ++analyticsRequestSeq.current;
    setIsLoading(true);
    try {
      const params = {};
      if (fromDate) params.date_from = fromDate;
      if (toDate) params.date_to = toDate;
      if (selectedPreset && selectedPreset !== 'Custom Range') params.preset = selectedPreset;
      // A superadmin always names the scope ('all' when no branch is picked); otherwise the server falls
      // back to the superadmin's own branch and "All Branches" shows a single branch.
      if (isSuperAdmin) {
        params.branch_id = selectedBranchId ?? 'all';
      }

      const dashRes = await getAdminDashboard(params).catch((err) => {
        console.warn('Admin dashboard live fetch error:', err);
        return null;
      });

      // A newer range was selected while this request was in flight: drop the stale response.
      if (seq !== analyticsRequestSeq.current) return;

      const unifiedEmployees = dashRes?.employee_performance?.employees
        || dashRes?.employee_performance?.list
        || (Array.isArray(dashRes?.employee_performance) ? dashRes.employee_performance : []);
      const unifiedDepartments = Array.isArray(dashRes?.departments)
        ? dashRes.departments
        : (dashRes?.departments?.departments || []);

      setDashboardData(dashRes || null);
      setAnalyticsData((prev) => ({
        ...prev,
        dashboard: dashRes || null,
        performance: {
          active_employees_count: dashRes?.kpis?.active_employees_count ?? unifiedEmployees.length,
          employees: unifiedEmployees,
        },
        departments: {
          departments: unifiedDepartments,
        },
      }));
    } catch (err) {
      console.warn('Operational data fetch failed:', err);
    } finally {
      if (seq === analyticsRequestSeq.current) {
        setIsLoading(false);
      }
    }
  };

  // Decoupled predictive insights fetch (only re-runs on branch scope changes)
  const fetchPredictiveInsights = async () => {
    if (predictiveConfigLoading || !predictiveEnabled) return;
    try {
      const predRes = await getAdminPredictiveInsights(
        isSuperAdmin ? { branch_id: selectedBranchId || 'all' } : {}
      ).catch((err) => {
        console.warn('Admin predictive insights live fetch error:', err);
        return null;
      });
      setAnalyticsData((prev) => ({
        ...prev,
        predictive: predRes || null,
      }));
    } catch (err) {
      console.warn('Predictive insights fetch failed:', err);
    }
  };

  const effectiveBranchKey = isSuperAdmin ? String(selectedBranchId || 'all') : 'locked';

  useEffect(() => {
    fetchAnalytics(globalDateFrom, globalDateTo);
  }, [globalDateFrom, globalDateTo, effectiveBranchKey, selectedPreset]);

  useEffect(() => {
    if (predictiveConfigLoading || !predictiveEnabled) return;
    fetchPredictiveInsights();
  }, [effectiveBranchKey, isSuperAdmin, predictiveEnabled, predictiveConfigLoading]);

  const handleExportPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      await exportAdminDashboardPdf({
        activeTab,
        dashboardData,
        analyticsData,
        departmentData: deptExportData,
        employeeRows: empExportRows,
        branchName: selectedBranch?.name || 'Main Branch',
        period: selectedPreset,
        dateFrom: globalDateFrom,
        dateTo: globalDateTo,
        user: authUser,
        containerId: activeTab === 'predictive' ? 'predictive-analytics-report' : 'admin-analytics-report',
      });
    } catch {
      toast.error(PDF_EXPORT_ERROR, 'Export failed');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  // Excel and CSV share one dataset builder, so both files hold the same rows for the active tab.
  const runTabularExport = (format) => {
    const branchName = selectedBranch?.name || (isSuperAdmin ? 'All Branches' : 'Main Branch');
    if (activeTab === 'predictive') {
      const exportPredictive = format === 'csv' ? exportPredictiveToCsv : exportPredictiveToExcel;
      exportPredictive(analyticsData?.predictive, { period: selectedPreset, branchName });
      return;
    }
    const exportAnalytics = format === 'csv' ? exportAnalyticsToCsv : exportAnalyticsToExcel;
    exportAnalytics(dashboardData || analyticsData, {
      activeTab,
      period: selectedPreset,
      dateFrom: globalDateFrom,
      dateTo: globalDateTo,
      branchName,
      analyticsData,
      departmentData: deptExportData,
      employeeRows: empExportRows,
    });
  };
  const handleExportExcel = () => runTabularExport('xlsx');
  const handleExportCsv = () => runTabularExport('csv');


  // KPI cards
  const kpis = useMemo(() => {
    const k = dashboardData?.kpis || {};
    return [
      { label: 'Total Tickets', value: k.total_tickets ?? 0, icon: Inbox },
      { label: 'SLA Compliance', value: k.sla_compliance_rate == null ? 'No data' : `${k.sla_compliance_rate}%`, icon: ShieldCheck },
      { label: 'Active Employees', value: k.active_employees_count ?? analyticsData.performance?.active_employees_count ?? 0, icon: Users },
      { label: 'CSAT Score', value: k.csat_available === false ? 'Unavailable' : (k.csat_score != null ? Number(k.csat_score).toFixed(1) : 'No data'), icon: Smile },
      { label: 'Avg Resolution', value: k.avg_resolution_hours == null ? 'No data' : `${k.avg_resolution_hours}h`, icon: Clock },
    ];
  }, [dashboardData, analyticsData.performance]);

  const sortedBranchComparisons = useMemo(() => {
    const list = Array.isArray(dashboardData?.branch_comparisons) ? [...dashboardData.branch_comparisons] : [];
    list.sort((a, b) => {
      const valA = a[branchSortBy] ?? 0;
      const valB = b[branchSortBy] ?? 0;
      if (valA === valB) return 0;
      if (branchSortDir === 'asc') return valA > valB ? 1 : -1;
      return valA < valB ? 1 : -1;
    });
    return list;
  }, [dashboardData?.branch_comparisons, branchSortBy, branchSortDir]);

  const handleBranchSort = (column) => {
    if (branchSortBy === column) {
      setBranchSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setBranchSortBy(column);
      setBranchSortDir('desc');
    }
  };

  return (
    <div id="admin-analytics-report" className="space-y-6">
      {inRouter && (
        <RouterTabResolver
          initialTab={initialTab}
          onResolved={setActiveTab}
          urlSyncRef={urlSyncRef}
        />
      )}
      {/* Print-Only Professional Executive Report Header */}
      <div className="hidden print:block mb-6 pb-4 border-b-2 border-slate-300">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-[#252578]">SBSI Operational Analytics & Intelligence Report</h1>
            <p className="text-xs text-slate-600 mt-1">
              {`Branch Scope: [ ${selectedBranch?.name || 'All Branches'} ] • Report View: [ ${activeTab} ] • Range: [ ${selectedPreset === 'custom' ? `${globalDateFrom} to ${globalDateTo}` : selectedPreset} ]`}
            </p>
          </div>
          <div className="text-right text-xs text-slate-500">
            <p className="font-semibold text-slate-800">Enterprise Service Desk</p>
            <p>{`Report Date: ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}`}</p>
          </div>
        </div>
      </div>

      {/* Page Header (Pattern A) */}
      <PageHeader
        pattern="A"
        className="print:hidden"
        title={isSuperAdmin ? "Admin Dashboard" : "Branch Admin Dashboard"}
        subtitle={
          isSuperAdmin
            ? "Operational analytics, SLA performance, and recurring issue insights"
            : `Operational analytics, SLA performance, and recurring issue insights • ${selectedBranch?.name || 'Local Facility'}`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {/* Export Dropdown Button (PDF, Excel, CSV, Print) */}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  disabled={isGeneratingPdf || (activeTab === 'predictive' && !predictiveEnabled)}
                  className="text-xs gap-1.5 font-medium cursor-pointer bg-[#252578] hover:bg-[#1d1d60] text-white shadow-xs"
                >
                  <Download className="w-3.5 h-3.5 text-white" />
                  <span>{isGeneratingPdf ? 'Exporting...' : 'Export'}</span>
                  <ChevronDown className="w-3 h-3 text-white/80 ml-0.5" />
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

      {/* Top Navigation & Toolbar Bar: Separated Tab bar and Filter bar to prevent wrapping collisions */}
      <div className="space-y-4 mb-5 print:hidden">
        {/* Tab Switcher */}
        <div className="border-b border-slate-200">
          <div className="flex items-center gap-2 sm:gap-8 overflow-x-auto no-scrollbar -mb-px">
            {visibleTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectTab(tab.id)}
                className={cn(
                  "px-3 py-2 sm:px-1 sm:pb-3 sm:pt-1 text-xs sm:text-sm transition-all relative cursor-pointer border-b-2 font-medium shrink-0 whitespace-nowrap",
                  activeTab === tab.id
                    ? "border-[#252578] text-[#252578] font-semibold"
                    : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Filter Controls Bar: Branch Selector + Presets + Custom Date Range */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-2.5 rounded-xl border border-slate-200/80 shadow-2xs">
          {/* Branch Selector Pill */}
          <div className="shrink-0">
            <BranchSelector variant="inline" />
          </div>

          {/* Date Range Filter Buttons and Custom Range Inputs */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => {
                    setSelectedPreset(opt);
                    setDateRangeError('');
                  }}
                  className={cn(
                    "text-xs px-2.5 sm:px-3 py-1.5 rounded-lg font-medium transition-all cursor-pointer shrink-0 whitespace-nowrap border",
                    selectedPreset === opt
                      ? "bg-[#252578] text-white border-[#252578] font-semibold shadow-xs"
                      : "bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300"
                  )}
                >
                  {opt}
                </button>
              ))}
            </div>

            {/* Custom Date Range Popover / Pickers if Custom Range is selected */}
            {selectedPreset === 'Custom Range' && (
              <div className="flex flex-col gap-1 shrink-0">
                <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs shrink-0 whitespace-nowrap flex-nowrap shadow-2xs">
                  <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0" />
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
                    className="bg-transparent text-xs text-slate-800 focus:outline-none w-[115px] cursor-pointer"
                  />
                  <span className="text-slate-400 font-medium">to</span>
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
                    className="bg-transparent text-xs text-slate-800 focus:outline-none w-[115px] cursor-pointer"
                  />
                </div>
                {dateRangeError && (
                  <p role="alert" className="text-[11px] text-red-600 font-medium">
                    {dateRangeError}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'overview' ? (
        <div className="space-y-6">
          {/* The branch admin's open escalations (the last escalation level); superadmins are not in the chain. */}
          {!isSuperAdmin && <OpenEscalationsCard />}

          {/* KPI Cards Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
            {kpis.map((k) => {
              const Icon = k.icon;
              return (
                <MetricCard
                  key={k.label}
                  title={k.label}
                  value={k.value}
                  showTooltip={false}
                  icon={<Icon className="w-5 h-5" />}
                  iconBg="bg-primary/10 text-primary"
                />
              );
            })}
          </div>

          {/* 2-Column Grid */}
          <OperationalChartsGrid dashboardData={dashboardData}>
            {/* Section 7: Cross-Branch Performance Comparison (SuperAdmin Global View) */}
            {isSuperAdmin && sortedBranchComparisons.length > 0 && (
              <div className="lg:col-span-2">
                <div className="p-4 bg-white border border-gray-200 rounded-xl shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div>
                      <h3 className="text-sm font-semibold text-gray-800">Cross-Branch Performance Comparison</h3>
                      <p className="text-xs text-gray-500">
                        Organization-wide comparison across all active facilities. Click any column header to sort or select a branch to inspect.
                      </p>
                    </div>
                    <span className="text-xs font-medium text-[#252578] bg-[#252578]/10 px-2.5 py-1 rounded-md">
                      {sortedBranchComparisons.length} Active Branches
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-gray-200 bg-[#F8F9FA]">
                          {[
                            { key: 'branch_name', label: 'Branch' },
                            { key: 'total_tickets', label: 'Total Tickets' },
                            { key: 'active_tickets', label: 'Active' },
                            { key: 'escalated_tickets', label: 'Escalated' },
                            { key: 'sla_breaches', label: 'SLA Breaches' },
                            { key: 'sla_compliance_rate', label: 'SLA Compliance' },
                            { key: 'avg_resolution_hours', label: 'Avg Resolution' },
                            { key: 'csat_score', label: 'CSAT Score' },
                          ].map((col) => (
                            <th
                              key={col.key}
                              onClick={() => handleBranchSort(col.key)}
                              className="px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cursor-pointer hover:text-[#1E293B] select-none"
                            >
                              {col.label}
                              {branchSortBy === col.key ? (branchSortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {sortedBranchComparisons.map((b) => (
                          <tr
                            key={b.branch_id}
                            onClick={() => selectBranch && selectBranch(b.branch_id)}
                            className="hover:bg-slate-50 transition-colors cursor-pointer"
                          >
                            <td className="px-3 py-2.5 text-xs font-semibold text-[#1E293B]">
                              {b.branch_name}
                              {b.branch_code && (
                                <span className="ml-1.5 text-[10px] font-medium text-[#8D8B8F]">({b.branch_code})</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-xs font-medium text-[#1E293B]">{b.total_tickets ?? 0}</td>
                            <td className="px-3 py-2.5 text-xs text-[#8D8B8F]">{b.active_tickets ?? 0}</td>
                            <td className="px-3 py-2.5 text-xs text-[#8D8B8F]">{b.escalated_tickets ?? 0}</td>
                            <td className="px-3 py-2.5 text-xs font-medium text-rose-600">{b.sla_breaches ?? 0}</td>
                            <td className="px-3 py-2.5 text-xs font-semibold text-emerald-700">{b.sla_compliance_rate == null ? '—' : `${b.sla_compliance_rate}%`}</td>
                            <td className="px-3 py-2.5 text-xs text-[#8D8B8F]">{b.avg_resolution_hours == null ? '—' : `${b.avg_resolution_hours}h`}</td>
                            <td className="px-3 py-2.5 text-xs font-medium text-[#1E293B]">{b.csat_score != null ? `${b.csat_score} / 5.0` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </OperationalChartsGrid>
        </div>
      ) : activeTab === 'employees' ? (
        <EmployeePerformanceView
          selectedPeriod={selectedPreset}
          dateFrom={globalDateFrom}
          dateTo={globalDateTo}
          onDataLoaded={setEmpExportRows}
        />
      ) : activeTab === 'departments' ? (
        <DepartmentPerformanceView
          branchName={selectedBranch?.name || 'your branch'}
          selectedPeriod={selectedPreset}
          dateFrom={globalDateFrom}
          dateTo={globalDateTo}
          onSelectEmployee={() => handleSelectTab('employees')}
          onDataLoaded={setDeptExportData}
        />
      ) : predictiveConfigLoading ? (
        <div className="bg-card rounded-xl border border-border p-6 text-xs text-slate-muted">
          Loading predictive analytics settings...
        </div>
      ) : !predictiveEnabled ? (
        <PredictiveAnalyticsDisabledState
          isSuperAdmin={isSuperAdmin}
          onBackToOverview={() => handleSelectTab('overview')}
        />
      ) : (
        <AnalyticsErrorBoundary>
          <PredictiveAnalytics
            selectedPreset={selectedPreset}
            analyticsData={analyticsData}
            branch={selectedBranch}
            onRetry={() => fetchAnalytics(globalDateFrom, globalDateTo)}
          />
        </AnalyticsErrorBoundary>
      )}
    </div>
  );
}
