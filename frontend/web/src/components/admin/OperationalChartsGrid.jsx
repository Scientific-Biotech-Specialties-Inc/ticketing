import React, { useMemo, useState } from 'react';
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
import { Line, Bar } from 'react-chartjs-2';
import { ChevronDown, TrendingUp, ShieldCheck, Users, Smile, Briefcase, Inbox, Repeat } from 'lucide-react';

/**
 * The six operational charts (SLA, employee performance, ticket trends, CSAT, workload, recurring
 * issues) driven by one GET /admin/dashboard payload. Shared by the Branch Admin and SuperAdmin
 * dashboards so both roles read the same formulas and visuals; the SuperAdmin sees them combined
 * across every branch or narrowed to one. Extra full width content (such as a branch comparison
 * table) can be passed as children and renders at the end of the grid. `sections` picks which charts
 * render and in what order; omitted, all six render.
 */

// Custom plugin to show data labels at bar ends (no external dependency)
const barLabelsPlugin = {
  id: 'barLabels',
  afterDraw(chart) {
    const { ctx, data } = chart;
    if (!data || !data.datasets || chart.options?.indexAxis !== 'y') return;
    ctx.save();
    ctx.font = '600 10px Poppins, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    data.datasets.forEach((dataset, i) => {
      const meta = chart.getDatasetMeta(i);
      meta.data.forEach((bar, j) => {
        const val = dataset.data[j];
        if (val === undefined || val === null) return;
        const x = bar.x + 6;
        const y = bar.y;
        ctx.fillStyle = '#475569';
        ctx.fillText(String(val), x, y);
      });
    });
    ctx.restore();
  },
};

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, Title, Tooltip, Legend, Filler, barLabelsPlugin);

// ─── Chart Color Palette ─────────────────────────────────────────────────────
const COLORS = {
  blue: { bg: 'rgba(37, 37, 120, 0.12)', border: 'rgb(37, 37, 120)' },
  emerald: { bg: 'rgba(16, 185, 129, 0.15)', border: 'rgb(16, 185, 129)' },
  rose: { bg: 'rgba(244, 63, 94, 0.15)', border: 'rgb(244, 63, 94)' },
  amber: { bg: 'rgba(245, 158, 11, 0.15)', border: 'rgb(245, 158, 11)' },
  sky: { bg: 'rgba(14, 165, 233, 0.15)', border: 'rgb(14, 165, 233)' },
  violet: { bg: 'rgba(59, 130, 246, 0.12)', border: 'rgb(59, 130, 246)' },
  teal: { bg: 'rgba(20, 184, 166, 0.15)', border: 'rgb(20, 184, 166)' },
};

const BAR_PALETTE = [
  'rgba(37, 37, 120, 0.75)',
  'rgba(16, 185, 129, 0.75)',
  'rgba(245, 158, 11, 0.75)',
  'rgba(244, 63, 94, 0.75)',
  'rgba(14, 165, 233, 0.75)',
  'rgba(139, 92, 246, 0.75)',
  'rgba(20, 184, 166, 0.75)',
  'rgba(251, 146, 60, 0.75)',
];

// ─── Chart Configuration Defaults ────────────────────────────────────────────
const defaultLineOptions = (title, yLabel = '') => ({
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    tooltip: {
      backgroundColor: 'rgba(30, 30, 60, 0.92)',
      titleFont: { family: 'Poppins', size: 13 },
      bodyFont: { family: 'Poppins', size: 12 },
      padding: 12,
      cornerRadius: 10,
      boxPadding: 6,
    },
  },
  scales: {
    x: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 11 }, color: '#94a3b8' } },
    y: {
      grid: { color: 'rgba(0,0,0,0.04)' },
      ticks: { font: { family: 'Poppins', size: 11 }, color: '#94a3b8' },
      title: yLabel ? { display: true, text: yLabel, font: { family: 'Poppins', size: 11 } } : undefined,
    },
  },
});

const defaultHorizontalBarOptions = (title) => ({
  indexAxis: 'y',
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    tooltip: {
      backgroundColor: 'rgba(30, 30, 60, 0.92)',
      titleFont: { family: 'Poppins', size: 13 },
      bodyFont: { family: 'Poppins', size: 12 },
      padding: 12,
      cornerRadius: 10,
      boxPadding: 6,
    },
  },
  scales: {
    x: { grid: { color: 'rgba(0,0,0,0.04)' }, ticks: { font: { family: 'Poppins', size: 11 }, color: '#94a3b8' } },
    y: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 11 }, color: '#475569' } },
  },
});

const defaultBarOptions = (title) => ({
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    tooltip: {
      backgroundColor: 'rgba(30, 30, 60, 0.92)',
      titleFont: { family: 'Poppins', size: 13 },
      bodyFont: { family: 'Poppins', size: 12 },
      padding: 12,
      cornerRadius: 10,
      boxPadding: 6,
    },
  },
  scales: {
    x: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 11 }, color: '#94a3b8' } },
    y: { grid: { color: 'rgba(0,0,0,0.04)' }, ticks: { font: { family: 'Poppins', size: 11 }, color: '#94a3b8' } },
  },
});

function ChartViewDropdown({ value, onChange, options }) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="appearance-none bg-blue-50 border border-blue-100 rounded-lg px-2.5 py-1.5 pr-7 text-[11px] font-semibold text-blue-700 cursor-pointer hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-200"
      >
        {options.map((opt) => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
      </select>
      <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 text-blue-400 pointer-events-none" />
    </div>
  );
}

function SectionCard({ icon, title, instruction, subInstruction, children, viewOptions, currentView, onViewChange }) {
  return (
    <div className="bg-card rounded-xl shadow-xs border border-border p-3.5 sm:p-5 space-y-3 transition-all duration-200 hover:shadow-card">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border/60 pb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            {icon}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-dark leading-tight truncate">{title}</h3>
            {instruction && (
              <p className="text-[11px] text-slate-muted leading-tight truncate sm:whitespace-normal">{instruction}</p>
            )}
            {subInstruction && (
              <p className="text-[11px] text-slate-muted leading-tight truncate sm:whitespace-normal">{subInstruction}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {viewOptions && (
            <ChartViewDropdown value={currentView} onChange={onViewChange} options={viewOptions} />
          )}
        </div>
      </div>
      {/* Chart Content */}
      <div className="relative overflow-x-auto">{children}</div>
    </div>
  );
}

function EmptyStateCard({
  title = 'No ticket activity recorded for this period',
  description = 'There are no ticket logs matching the selected branch and date window.',
}) {
  return (
    <div className="h-[220px] flex flex-col items-center justify-center text-center p-6 bg-slate-50/60 rounded-xl border border-dashed border-slate-200">
      <Inbox className="w-8 h-8 text-slate-400 mb-2 stroke-1" />
      <p className="text-sm font-semibold text-slate-700">{title}</p>
      <p className="text-xs text-slate-500 mt-1 max-w-sm">{description}</p>
    </div>
  );
}

export { SectionCard, EmptyStateCard };

/** Chart keys in Branch Admin order; pass a subset as `sections` to show only those, in the order given. */
export const ALL_SECTIONS = ['sla', 'employees', 'trends', 'csat', 'workload', 'recurring'];

export default function OperationalChartsGrid({ dashboardData, sections, children }) {
  const [ticketView, setTicketView] = useState('Ticket Trends');
  const [slaView, setSlaView] = useState('Compliance');
  const [empView, setEmpView] = useState('Tickets Resolved');
  const [workloadView, setWorkloadView] = useState('By Employee');
  const [recurringView, setRecurringView] = useState('Top Categories');

  // Employee and department rows arrive in a few historical shapes; normalize once for the charts below.
  const analyticsData = useMemo(() => {
    const employees = dashboardData?.employee_performance?.employees
      || dashboardData?.employee_performance?.list
      || (Array.isArray(dashboardData?.employee_performance) ? dashboardData.employee_performance : []);
    const departments = Array.isArray(dashboardData?.departments)
      ? dashboardData.departments
      : (dashboardData?.departments?.departments || []);
    return {
      performance: { employees },
      departments: { departments },
    };
  }, [dashboardData]);

  // AC-6: Explicit empty state evaluation
  const hasData = useMemo(() => {
    if (!dashboardData) return false;
    if (dashboardData.has_data === false) return false;
    const total = dashboardData.kpis?.total_tickets ?? 0;
    return total > 0;
  }, [dashboardData]);

  // ─── Section 1: Ticket Trends Charts ─────────────────────────────────────
  const ticketChart = useMemo(() => {
    if (!hasData) {
      return <EmptyStateCard />;
    }

    const trends = dashboardData?.trends || {};
    const labels = trends.labels || [];

    if (ticketView === 'Ticket Trends') {
      const newSeries = trends.new || [];
      const resSeries = trends.resolved || [];
      const lastNew = newSeries.length > 0 ? newSeries[newSeries.length - 1] : 0;
      const lastResolved = resSeries.length > 0 ? resSeries[resSeries.length - 1] : 0;

      return (
        <div>
          <div className="h-[220px]">
            <Line
              options={defaultLineOptions('Ticket Trends')}
              data={{
                labels,
                datasets: [
                  {
                    label: 'New Tickets',
                    data: newSeries,
                    borderColor: COLORS.blue.border,
                    backgroundColor: COLORS.blue.bg,
                    fill: true,
                    tension: 0.4,
                    borderWidth: 2,
                    pointRadius: 3,
                    pointHoverRadius: 6,
                    pointBackgroundColor: '#fff',
                    pointBorderWidth: 2,
                  },
                  {
                    label: 'Resolved Tickets',
                    data: resSeries,
                    borderColor: COLORS.emerald.border,
                    backgroundColor: COLORS.emerald.bg,
                    fill: true,
                    tension: 0.4,
                    borderWidth: 2,
                    pointRadius: 3,
                    pointHoverRadius: 6,
                    pointBackgroundColor: '#fff',
                    pointBorderWidth: 2,
                  },
                ],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Latest Period: {lastNew} new, {lastResolved} resolved tickets.</p>
        </div>
      );
    } else {
      const st = dashboardData?.status_distribution || {};
      const openCount = st.open || 0;
      const inProgressCount = st.inProgress || 0;
      const resolvedCount = st.resolved || 0;
      const closedCount = st.closed || 0;

      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('Ticket Status Distribution')}
              data={{
                labels: ['Open', 'In Progress', 'Resolved', 'Closed'],
                datasets: [{
                  label: 'Tickets',
                  data: [openCount, inProgressCount, resolvedCount, closedCount],
                  backgroundColor: [BAR_PALETTE[2], BAR_PALETTE[0], BAR_PALETTE[1], BAR_PALETTE[3]],
                  borderRadius: 6,
                  barThickness: 18,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">
            Active tickets: {openCount + inProgressCount} ({openCount} open, {inProgressCount} in progress).
          </p>
        </div>
      );
    }
  }, [hasData, dashboardData, ticketView]);

  // ─── Section 2: SLA Compliance Charts ─────────────────────────────────────
  const slaChart = useMemo(() => {
    if (!hasData) {
      return <EmptyStateCard title="No SLA records available" description="No tickets were evaluated for SLA compliance in this period." />;
    }

    const sla = dashboardData?.sla || {};
    const labels = dashboardData?.trends?.labels || [];

    if (slaView === 'Compliance') {
      const data = sla.compliance_trend || [];
      const overallRate = dashboardData?.kpis?.sla_compliance_rate ?? null;
      return (
        <div>
          <div className="h-[220px]">
            <Line
              options={defaultLineOptions('SLA Compliance Rate (%)')}
              data={{
                labels,
                datasets: [{
                  label: 'Compliance %',
                  data,
                  borderColor: COLORS.emerald.border,
                  backgroundColor: COLORS.emerald.bg,
                  fill: true,
                  tension: 0.4,
                  borderWidth: 2,
                  pointRadius: 3,
                  pointHoverRadius: 6,
                  pointBackgroundColor: '#fff',
                  pointBorderWidth: 2,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">
            {overallRate === null
              ? 'No data: no ticket reached an SLA outcome in the selected period.'
              : `Average SLA compliance is ${overallRate}% for selected period.`}
          </p>
        </div>
      );
    } else if (slaView === 'Breaches') {
      const data = sla.breaches_trend || [];
      const totalBreaches = sla.sla_breached ?? 0;
      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultBarOptions('SLA Breaches')}
              data={{
                labels,
                datasets: [{
                  label: 'Breaches',
                  data,
                  backgroundColor: BAR_PALETTE[3],
                  borderRadius: 4,
                  barThickness: 16,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Total SLA breaches: {totalBreaches} in selected period.</p>
        </div>
      );
    } else if (slaView === 'Resolution SLA') {
      const data = sla.resolution_time_trend || [];
      const avgTime = dashboardData?.kpis?.avg_resolution_hours ?? null;
      return (
        <div>
          <div className="h-[220px]">
            <Line
              options={defaultLineOptions('Avg Resolution Time (hrs)')}
              data={{
                labels,
                datasets: [{
                  label: 'Resolution Time (h)',
                  data,
                  borderColor: COLORS.amber.border,
                  backgroundColor: COLORS.amber.bg,
                  fill: true,
                  tension: 0.4,
                  borderWidth: 2,
                  pointRadius: 3,
                  pointHoverRadius: 6,
                  pointBackgroundColor: '#fff',
                  pointBorderWidth: 2,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">
            {avgTime === null ? 'Average resolution time: No data.' : `Average resolution time: ${avgTime} hours.`}
          </p>
        </div>
      );
    } else {
      const deptList = Array.isArray(sla.by_department) ? sla.by_department : [];
      const labelsDept = deptList.map(d => d.name || d.department || 'General');
      const dataDept = deptList.map(d => d.compliance_rate ?? d.compliance_percentage ?? null);
      const noDataDepts = labelsDept.filter((_, i) => dataDept[i] === null);

      if (labelsDept.length === 0) {
        return <EmptyStateCard title="No department SLA data" description="No department reached an SLA outcome in this period." />;
      }

      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('SLA by Department')}
              data={{
                labels: labelsDept,
                datasets: [{
                  label: 'SLA %',
                  data: dataDept,
                  backgroundColor: BAR_PALETTE.slice(0, Math.max(1, labelsDept.length)),
                  borderRadius: 6,
                  barThickness: 18,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">
            Operational department SLA adherence breakdown.
            {noDataDepts.length > 0 && ` No data: ${noDataDepts.join(', ')}.`}
          </p>
        </div>
      );
    }
  }, [hasData, dashboardData, slaView]);

  // ─── Section 3: Employee Performance Chart ──────────────────────────────
  const empChart = useMemo(() => {
    const perfEmployees = Array.isArray(analyticsData.performance?.employees) && analyticsData.performance.employees.length > 0
      ? analyticsData.performance.employees
      : Array.isArray(analyticsData.performance?.data) && analyticsData.performance.data.length > 0
        ? analyticsData.performance.data
        : null;

    const dashPerf = dashboardData?.employee_performance;
    let rawList = [];

    if (perfEmployees) {
      rawList = perfEmployees;
    } else if (Array.isArray(dashPerf)) {
      rawList = dashPerf;
    } else if (dashPerf && Array.isArray(dashPerf.list) && dashPerf.list.length > 0) {
      rawList = dashPerf.list.map((item, idx) => ({
        ...item,
        tickets_resolved: item.resolved_tickets ?? item.tickets_resolved ?? (Array.isArray(dashPerf.resolved) ? dashPerf.resolved[idx] : 0),
        avg_response_time_minutes: item.avg_response_time_minutes ?? (Array.isArray(dashPerf.response_time) ? dashPerf.response_time[idx] : null),
        avg_resolution_hours: item.avg_resolution_hours ?? (Array.isArray(dashPerf.resolution_time) ? dashPerf.resolution_time[idx] : null),
        sla_compliance_rate: item.sla_compliance_rate ?? (Array.isArray(dashPerf.sla_compliance) ? dashPerf.sla_compliance[idx] : null),
      }));
    } else if (dashPerf && Array.isArray(dashPerf.labels) && dashPerf.labels.length > 0) {
      rawList = dashPerf.labels.map((name, idx) => ({
        name,
        tickets_resolved: Array.isArray(dashPerf.resolved) ? dashPerf.resolved[idx] : 0,
        avg_response_time_minutes: Array.isArray(dashPerf.response_time) ? dashPerf.response_time[idx] : null,
        avg_resolution_hours: Array.isArray(dashPerf.resolution_time) ? dashPerf.resolution_time[idx] : null,
        sla_compliance_rate: Array.isArray(dashPerf.sla_compliance) ? dashPerf.sla_compliance[idx] : null,
      }));
    }

    if (!hasData || !Array.isArray(rawList) || rawList.length === 0) {
      return <EmptyStateCard title="No technician activity" description="No technicians have tickets assigned or resolved in this period." />;
    }

    const labels = rawList.map(p => p.employee_name || p.name || `Emp #${p.emp_id || p.employee_id}`);

    if (empView === 'Tickets Resolved') {
      const data = rawList.map(p => p.resolved_tickets_count ?? p.tickets_resolved ?? p.resolved_tickets ?? p.ticket_count ?? 0);
      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('Tickets Resolved by Employee')}
              data={{
                labels,
                datasets: [{
                  label: 'Tickets',
                  data,
                  backgroundColor: BAR_PALETTE.slice(0, labels.length),
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Resolved tickets across active facility technicians.</p>
        </div>
      );
    } else if (empView === 'Avg Response Time') {
      const data = rawList.map(p => {
        if (p.avg_response_hours !== undefined && p.avg_response_hours !== null) return p.avg_response_hours;
        const mins = p.average_response_minutes ?? p.avg_response_minutes ?? p.avg_response_time_minutes ?? null;
        return mins === null ? null : Math.round((mins / 60) * 10) / 10;
      });
      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('Avg Response Time (hrs)')}
              data={{
                labels,
                datasets: [{
                  label: 'Response Time (h)',
                  data,
                  backgroundColor: BAR_PALETTE[4],
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Average first response time per technician.</p>
        </div>
      );
    } else if (empView === 'Avg Resolution Time') {
      const data = rawList.map(p => p.avg_resolution_hours ?? p.average_resolution_hours ?? (p.avg_resolution_time_minutes ? Math.round((p.avg_resolution_time_minutes / 60) * 10) / 10 : null));
      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('Avg Resolution Time (hrs)')}
              data={{
                labels,
                datasets: [{
                  label: 'Resolution Time (h)',
                  data,
                  backgroundColor: BAR_PALETTE[2],
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Average duration to resolve assigned tickets.</p>
        </div>
      );
    } else {
      const data = rawList.map(p => p.sla_compliance_rate ?? p.sla_compliance ?? null);
      const noDataNames = labels.filter((_, i) => data[i] === null);
      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('SLA Compliance by Employee')}
              data={{
                labels,
                datasets: [{
                  label: 'SLA %',
                  data,
                  backgroundColor: BAR_PALETTE[1],
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">
            Individual SLA compliance rates against 90% target.
            {noDataNames.length > 0 && ` No data: ${noDataNames.join(', ')}.`}
          </p>
        </div>
      );
    }
  }, [hasData, analyticsData.performance, dashboardData, empView]);

  // ─── Section 4: Customer Satisfaction Chart ──────────────────────────────
  const csatChart = useMemo(() => {
    if (!hasData) {
      return <EmptyStateCard title="No CSAT feedback recorded" description="No customer reviews were submitted in this period." />;
    }

    const csat = dashboardData?.csat || {};
    if (csat.available === false || (csat.average_score ?? dashboardData?.kpis?.csat_score) == null) {
      return <EmptyStateCard title="CSAT data unavailable" description="Customer satisfaction ratings could not be loaded right now, so no score is shown." />;
    }
    const labels = Array.isArray(csat.labels) ? csat.labels : (Array.isArray(dashboardData?.trends?.labels) ? dashboardData.trends.labels : []);
    const data = Array.isArray(csat.trend) ? csat.trend : (Array.isArray(csat.trends) ? csat.trends : []);
    const avgScore = Number(csat.average_score ?? dashboardData?.kpis?.csat_score ?? 0).toFixed(1);
    const totalReviews = csat.total_reviews ?? dashboardData?.kpis?.total_csat_reviews ?? 0;

    return (
      <div>
        <div className="h-[220px]">
          <Line
            options={defaultLineOptions('CSAT Rating Trend (1-5)')}
            data={{
              labels,
              datasets: [{
                label: 'CSAT Score',
                data,
                borderColor: COLORS.amber.border,
                backgroundColor: COLORS.amber.bg,
                fill: true,
                tension: 0.4,
                borderWidth: 2,
                pointRadius: 3,
                pointHoverRadius: 6,
                pointBackgroundColor: '#fff',
                pointBorderWidth: 2,
              }],
            }}
          />
        </div>
        <p className="text-[11px] text-gray-500 mt-1">CSAT score: {avgScore}/5 across {totalReviews} reviews.</p>
      </div>
    );
  }, [hasData, dashboardData]);

  // ─── Section 5: Workload Distribution Chart ──────────────────────────────
  const workloadChart = useMemo(() => {
    if (!hasData) {
      return <EmptyStateCard title="No workload data" description="No open or assigned tickets for this period." />;
    }

    const workload = dashboardData?.workload || {};

    if (workloadView === 'By Employee') {
      const empWorkload = workload.by_employee;
      let labels = [];
      let data = [];

      if (Array.isArray(empWorkload)) {
        labels = empWorkload.map(e => e.name || e.employee_name || 'Staff');
        data = empWorkload.map(e => e.active_tickets ?? e.ticket_count ?? 0);
      } else if (empWorkload && Array.isArray(empWorkload.labels)) {
        labels = empWorkload.labels;
        data = Array.isArray(empWorkload.data) ? empWorkload.data : [];
      } else if (Array.isArray(workload.details)) {
        labels = workload.details.map(e => e.name || e.employee_name || 'Staff');
        data = workload.details.map(e => e.active_tickets ?? e.ticket_count ?? 0);
      }

      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('Workload by Employee')}
              data={{
                labels: labels.length > 0 ? labels : ['Technicians'],
                datasets: [{
                  label: 'Tickets Assigned',
                  data: data.length > 0 ? data : [0],
                  backgroundColor: BAR_PALETTE.slice(0, Math.max(1, labels.length)),
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Active ticket distribution across branch technicians.</p>
        </div>
      );
    } else {
      const deptWorkload = workload.by_department;
      let labels = [];
      let data = [];

      if (Array.isArray(deptWorkload)) {
        labels = deptWorkload.map(d => d.name || d.department || 'General');
        data = deptWorkload.map(d => d.active_tickets ?? d.total_tickets ?? 0);
      } else if (deptWorkload && Array.isArray(deptWorkload.labels)) {
        labels = deptWorkload.labels;
        data = Array.isArray(deptWorkload.data) ? deptWorkload.data : [];
      } else if (Array.isArray(analyticsData.departments?.departments)) {
        const deptArr = analyticsData.departments.departments;
        labels = deptArr.map(d => d.name || d.department || 'General');
        data = deptArr.map(d => d.active_tickets ?? d.total_tickets ?? 0);
      }

      return (
        <div>
          <div className="h-[220px]">
            <Bar
              options={defaultHorizontalBarOptions('Workload by Department')}
              data={{
                labels: labels.length > 0 ? labels : ['Service'],
                datasets: [{
                  label: 'Tickets Assigned',
                  data: data.length > 0 ? data : [0],
                  backgroundColor: BAR_PALETTE.slice(0, Math.max(1, labels.length)),
                  borderRadius: 6,
                  barThickness: 18,
                }],
              }}
            />
          </div>
          <p className="text-[11px] text-gray-500 mt-1">Active tickets distributed by operational department.</p>
        </div>
      );
    }
  }, [hasData, dashboardData, analyticsData.departments, workloadView]);

  // ─── Section 6: Recurring Issues Breakdown ──────────────────────────────
  const recurringIssuesChart = useMemo(() => {
    const recurring = dashboardData?.recurring_issues || {};
    const rawList =
      recurringView === 'Top Categories'
        ? (Array.isArray(recurring.top_categories) ? recurring.top_categories : [])
        : (Array.isArray(recurring.top_equipment) ? recurring.top_equipment : []);

    if (!hasData || rawList.length === 0) {
      return (
        <EmptyStateCard
          title="No recurring issues recorded"
          description={
            recurringView === 'Top Categories'
              ? 'No repeated problem categories were logged for this branch and period.'
              : 'No repeated machine or equipment issues were logged for this branch and period.'
          }
        />
      );
    }

    const labels = rawList.map((item) => item.label || item.name || 'Unspecified');
    const counts = rawList.map((item) => Number(item.count ?? 0));
    const topItem = rawList[0];

    return (
      <div className="space-y-3">
        <div className="h-[220px]">
          <Bar
            options={defaultHorizontalBarOptions(
              recurringView === 'Top Categories'
                ? 'Recurring Problem Categories'
                : 'Recurring Equipment Issues'
            )}
            data={{
              labels,
              datasets: [{
                label: 'Tickets',
                data: counts,
                backgroundColor: BAR_PALETTE.slice(0, Math.max(1, labels.length)),
                borderRadius: 6,
                barThickness: 16,
              }],
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {rawList.slice(0, 4).map((item) => {
            const label = item.label || item.name || 'Unspecified';
            return (
              <div
                key={label}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-[11px]"
              >
                <span className="font-semibold text-foreground">{label}</span>
                <span className="text-muted-foreground">
                  {item.count ?? 0} ({item.percentage ?? 0}%)
                </span>
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-gray-500">
          Most frequent: {topItem.label || topItem.name} ({topItem.count ?? 0} tickets, {topItem.percentage ?? 0}% of period volume).
        </p>
      </div>
    );
  }, [hasData, dashboardData?.recurring_issues, recurringView]);

  const cards = {
    sla: {
      fullWidth: false,
      pdfTitle: `SLA Compliance — ${slaView}`,
      pdfSubtitle: 'Adherence, breaches, resolution times, and per-department performance',
      node: (
        <SectionCard
          icon={<ShieldCheck className="w-4 h-4 text-white" />}
          title="SLA Compliance"
          instruction="Adherence, breaches, resolution times"
          subInstruction="and per-department performance"
          viewOptions={['Compliance', 'Breaches', 'Resolution SLA', 'SLA by Dept']}
          currentView={slaView}
          onViewChange={setSlaView}
        >
          {slaChart}
        </SectionCard>
      ),
    },
    employees: {
      fullWidth: false,
      pdfTitle: `Employee Performance — ${empView}`,
      pdfSubtitle: 'Metrics across tickets, response times, and SLA',
      node: (
        <SectionCard
          icon={<Users className="w-4 h-4 text-white" />}
          title="Employee Performance"
          instruction="Metrics across tickets, response times, and SLA."
          viewOptions={['Tickets Resolved', 'Avg Response Time', 'Avg Resolution Time', 'SLA Compliance']}
          currentView={empView}
          onViewChange={setEmpView}
        >
          {empChart}
        </SectionCard>
      ),
    },
    trends: {
      fullWidth: false,
      pdfTitle: `Ticket Trends — ${ticketView}`,
      pdfSubtitle: 'New vs resolved tickets and status distribution',
      node: (
        <SectionCard
          icon={<TrendingUp className="w-4 h-4 text-white" />}
          title="Ticket Trends"
          instruction="New vs resolved tickets and status distribution."
          viewOptions={['Ticket Trends', 'Ticket Status']}
          currentView={ticketView}
          onViewChange={setTicketView}
        >
          {ticketChart}
        </SectionCard>
      ),
    },
    csat: {
      fullWidth: false,
      pdfTitle: 'Customer Satisfaction',
      pdfSubtitle: 'CSAT score trends over time',
      node: (
        <SectionCard
          icon={<Smile className="w-4 h-4 text-white" />}
          title="Customer Satisfaction"
          instruction="CSAT score trends over time."
        >
          {csatChart}
        </SectionCard>
      ),
    },
    workload: {
      fullWidth: true,
      pdfTitle: `Workload Distribution — ${workloadView}`,
      pdfSubtitle: 'Ticket assignments across employees and departments',
      node: (
        <SectionCard
          icon={<Briefcase className="w-4 h-4 text-white" />}
          title="Workload Distribution"
          instruction="Ticket assignments across employees and departments."
          viewOptions={['By Employee', 'By Department']}
          currentView={workloadView}
          onViewChange={setWorkloadView}
        >
          {workloadChart}
        </SectionCard>
      ),
    },
    recurring: {
      fullWidth: true,
      pdfTitle: `Recurring Issues — ${recurringView}`,
      pdfSubtitle: 'Most frequent problem categories and affected equipment',
      node: (
        <SectionCard
          icon={<Repeat className="w-4 h-4 text-primary" />}
          title="Recurring Issues"
          instruction="Most frequent problem categories and affected equipment for this period."
          viewOptions={['Top Categories', 'Top Equipment']}
          currentView={recurringView}
          onViewChange={setRecurringView}
        >
          {recurringIssuesChart}
        </SectionCard>
      ),
    },
  };

  // A chosen subset renders every card at half width so the cards pair into even rows; the full set keeps
  // Workload and Recurring Issues spanning both columns, as on the Branch Admin dashboard.
  const isSubset = Array.isArray(sections);
  const keys = (isSubset ? sections : ALL_SECTIONS).filter((key) => cards[key]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {keys.map((key) => (
        <div
          key={key}
          data-pdf-chart={key}
          data-pdf-chart-title={cards[key].pdfTitle}
          data-pdf-chart-subtitle={cards[key].pdfSubtitle}
          className={!isSubset && cards[key].fullWidth ? 'lg:col-span-2' : undefined}
        >
          {cards[key].node}
        </div>
      ))}
      {children}
    </div>
  );
}
