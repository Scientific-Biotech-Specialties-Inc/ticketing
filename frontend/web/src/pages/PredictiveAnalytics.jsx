import React, { useState, useMemo } from 'react';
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
import { MetricCard } from '@/components/ui/metric-card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  TrendingUp,
  Cpu,
  Search,
  ChevronDown,
  Activity,
  Info,
  CalendarClock,
  Table as TableIcon,
  AlertTriangle,
  RefreshCw,
  Building2,
  HelpCircle,
} from 'lucide-react';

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

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler,
  barLabelsPlugin
);

const PERIODS = ['Today', 'Last 7 Days', 'Last 30 Days', 'Last 90 Days', 'Next 7 Days', 'Next 30 Days', 'Next Quarter'];

const COLORS = {
  blue: { bg: 'rgba(37,37,120,0.12)', border: 'rgb(37,37,120)' },
  sky: { bg: 'rgba(14,165,233,0.15)', border: 'rgb(14,165,233)' },
};

/** Shown in place of a chart when the server returned no data for it, so nothing is invented. */
function NoDataYet({ message }) {
  return (
    <div
      data-testid="predictive-no-data"
      className="flex h-[210px] items-center justify-center rounded-lg border border-dashed border-border bg-muted/20 p-4 text-center text-xs text-muted-foreground"
    >
      {message}
    </div>
  );
}

export default function PredictiveAnalytics({
  selectedPreset = 'Last 7 Days',
  analyticsData = null,
  branch = null,
  onRetry = null,
}) {
  const branchName = branch?.name || 'Selected Branch';

  const [showUnderlyingData, setShowUnderlyingData] = useState(false);

  // Check if calculation failed or if there is insufficient historical data
  const isLoading = analyticsData?.predictive_loading === true;
  const isApiError = analyticsData?.predictive_error === true;
  const rawPredictive = analyticsData?.predictive;
  // The API reports a short history as `status: "insufficient_data"` (with `historical_basis`); older payloads used the boolean flag.
  const hasInsufficientData =
    rawPredictive?.status === 'insufficient_data' ||
    rawPredictive?.insufficient_data === true ||
    (rawPredictive && rawPredictive.total_historical_tickets !== undefined && rawPredictive.total_historical_tickets < 5);

  const daysUsed = rawPredictive?.historical_basis?.days_used ?? rawPredictive?.total_historical_tickets ?? 0;
  const minDaysRequired = rawPredictive?.historical_basis?.minimum_days_required ?? 30;
  const modelName = rawPredictive?.historical_basis?.model || 'Not reported';

  const liveForecast = Array.isArray(rawPredictive?.volume_forecast) ? rawPredictive.volume_forecast : [];

  const trendData = useMemo(() => {
    // No forecast from the server: show nothing rather than an invented timeline.
    if (liveForecast.length === 0) {
      return {
        labels: [],
        historical: [],
        predicted: [],
        upper: [],
        lower: [],
        peak: '—',
        totalProjected: null,
        isLiveForecast: false,
      };
    }

    const rawHistLabels = Array.isArray(analyticsData?.dashboard?.trends?.labels)
      ? analyticsData.dashboard.trends.labels
      : [];
    const rawHistValues = Array.isArray(analyticsData?.dashboard?.trends?.new)
      ? analyticsData.dashboard.trends.new
      : [];
    const histCount = Math.min(rawHistLabels.length, rawHistValues.length, 7);
    const histLabels = histCount > 0 ? rawHistLabels.slice(-histCount) : [];
    const histValues = histCount > 0 ? rawHistValues.slice(-histCount).map((v) => Number(v ?? 0)) : [];

    const projLabels = liveForecast.map((f) => (f.day_of_week ? `${f.date} (${f.day_of_week})` : f.date));
    const projValues = liveForecast.map((f) => Number(f.predicted_volume ?? 0));
    const projUpper = liveForecast.map((f) => Number(f.upper_bound ?? f.predicted_volume ?? 0));
    const projLower = liveForecast.map((f) => Number(f.lower_bound ?? 0));

    const labels = [...histLabels, ...projLabels];
    const historical = [...histValues, ...projLabels.map(() => null)];

    let predicted;
    let upper;
    let lower;
    if (histValues.length > 0) {
      const bridgeVal = histValues[histValues.length - 1];
      const preNulls = histValues.slice(0, -1).map(() => null);
      predicted = [...preNulls, bridgeVal, ...projValues];
      upper = [...preNulls, bridgeVal, ...projUpper];
      lower = [...preNulls, bridgeVal, ...projLower];
    } else {
      predicted = projValues;
      upper = projUpper;
      lower = projLower;
    }

    const totalProjected = projValues.reduce((sum, v) => sum + v, 0);
    const peakItem = liveForecast.reduce(
      (best, item) => (Number(item.predicted_volume ?? 0) > Number(best?.predicted_volume ?? -1) ? item : best),
      null
    );
    const peak = peakItem
      ? peakItem.day_of_week
        ? `${peakItem.date} (${peakItem.day_of_week})`
        : peakItem.date
      : '—';

    return {
      labels,
      historical,
      predicted,
      upper,
      lower,
      peak,
      totalProjected,
      isLiveForecast: true,
    };
  }, [liveForecast, analyticsData?.dashboard?.trends]);

  const livePredCategories = Array.isArray(rawPredictive?.recurring_issues?.categories)
    ? rawPredictive.recurring_issues.categories
    : [];
  const liveDashCategories = Array.isArray(analyticsData?.dashboard?.recurring_issues?.top_categories)
    ? analyticsData.dashboard.recurring_issues.top_categories
    : [];

  // The forecast endpoint orders trends by growth rate, so rank by incident count here: the top item
  // is the most frequent issue, not the fastest growing one.
  const recItems = useMemo(() => {
    if (livePredCategories.length > 0) {
      return livePredCategories
        .map((c) => ({
          name: c.item_name || c.name || 'Category',
          count: Number(c.recent_frequency ?? c.count ?? 0),
          growth: c.change_percentage != null ? Number(c.change_percentage) : null,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);
    }
    if (liveDashCategories.length > 0) {
      return liveDashCategories.slice(0, 6).map((c) => ({
        name: c.name || 'Category',
        count: Number(c.count ?? 0),
        growth: null,
        share: c.percentage != null ? Number(c.percentage) : null,
      }));
    }
    return [];
  }, [livePredCategories, liveDashCategories]);

  const livePredMachines = Array.isArray(rawPredictive?.recurring_issues?.machines)
    ? rawPredictive.recurring_issues.machines
    : [];
  const liveDashMachines = Array.isArray(analyticsData?.dashboard?.recurring_issues?.top_equipment)
    ? analyticsData.dashboard.recurring_issues.top_equipment
    : [];

  const equipItems = useMemo(() => {
    if (livePredMachines.length > 0) {
      return livePredMachines
        .map((m) => ({
          name: m.item_name || m.name || 'Equipment',
          value: Number(m.recent_frequency ?? m.count ?? 0),
          unit: 'incidents',
        }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 5);
    }
    if (liveDashMachines.length > 0) {
      return liveDashMachines.slice(0, 5).map((m) => ({
        name: m.label || m.name || 'Equipment',
        value: Number(m.percentage ?? m.count ?? 0),
        unit: m.percentage != null ? '%' : 'incidents',
      }));
    }
    return [];
  }, [livePredMachines, liveDashMachines]);

  const topRecItem = recItems[0] || null;
  const topEquipItem = equipItems[0] || null;
  // Only a growth or share the server reported; no badge when neither is known.
  const recGrowthBadge = topRecItem?.growth != null
    ? `${topRecItem.growth >= 0 ? '+' : ''}${Math.round(topRecItem.growth)}% Frequency Growth`
    : topRecItem?.share != null
    ? `${topRecItem.share}% Share`
    : null;
  const topEquipValue = topEquipItem
    ? topEquipItem.unit === '%' ? `${topEquipItem.value}%` : `${topEquipItem.value} incidents`
    : '';

  // The most frequent recurring category the server reported.
  const topPredictedIssue = topRecItem?.name || '—';

  // ─── 1. Underlying Data Table Rows ─────────────────────────────────────
  const underlyingRows = useMemo(() => {
    const histLen = trendData.historical.filter((v) => v !== null).length;
    return trendData.labels.map((lbl, idx) => {
      const hist = trendData.historical[idx];
      const pred = trendData.predicted[idx];
      const isHistoricalBridge = hist !== null && pred !== null;
      const isProjected = pred !== null && !isHistoricalBridge;
      let variance = isProjected ? '—' : 'Recorded';
      if (isProjected && trendData.isLiveForecast) {
        const forecastIdx = idx - histLen;
        const row = liveForecast[forecastIdx];
        if (row && row.lower_bound != null && row.upper_bound != null) {
          variance = `${row.lower_bound} – ${row.upper_bound}`;
        }
      }
      return {
        label: lbl,
        actual: hist !== null ? hist : '—',
        projected: isProjected ? pred : '—',
        type: isProjected ? 'Projected Forecast' : 'Actual Historical',
        variance,
      };
    });
  }, [trendData, liveForecast]);

  if (isLoading && !rawPredictive && !isApiError) {
    return (
      <div id="predictive-analytics-report" data-testid="predictive-analytics-skeleton" className="space-y-6">
        <Skeleton className="h-20 w-full rounded-xl" />
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-[340px] w-full rounded-xl" />
      </div>
    );
  }

  // ─── Error / Unavailable State (TS057 Criteria) ────────────────────────
  if (isApiError) {
    return (
      <div className="rounded-2xl border border-destructive/20 bg-destructive/5 p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-destructive/10 text-destructive flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base font-bold text-foreground">Predictive Forecast Unavailable</h3>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Unable to calculate future ticket volumes or predictive models for {branchName}. The analytics calculation engine encountered an error.
          </p>
        </div>
        {onRetry && (
          <Button variant="default" size="sm" onClick={onRetry} className="gap-2">
            <RefreshCw className="w-4 h-4" />
            Retry Predictive Calculation
          </Button>
        )}
      </div>
    );
  }

  // ─── Not Enough Historical Data Empty State (TS057 Criteria) ───────────
  if (hasInsufficientData) {
    return (
      <div className="rounded-2xl border border-border bg-card p-12 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto">
          <CalendarClock className="w-7 h-7" />
        </div>
        <div className="space-y-1 max-w-md mx-auto">
          <div className="flex items-center justify-center gap-2 mb-1">
            <Badge variant="warning">Insufficient History</Badge>
          </div>
          <h3 className="text-base font-bold text-foreground">Not Enough Historical Data for {branchName}</h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Predictive modeling and trend forecasting require at least {minDaysRequired} days of ticket history for this branch. As new operational tickets are handled, forecasting algorithms will automatically populate.
          </p>
        </div>
        <div className="pt-2">
          <div className="inline-flex items-center gap-2 text-xs text-muted-foreground bg-muted/40 px-3 py-1.5 rounded-lg border border-border">
            <Info className="w-3.5 h-3.5 text-primary" />
            <span>Currently logged: <strong>{daysUsed}</strong> days of history (minimum required: {minDaysRequired})</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div id="predictive-analytics-report" className="space-y-6">

      {/* Branch Scope Banner & Read-Only Notice */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-border bg-card">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-foreground">Predictive Insights &amp; Forecasting</h2>
              <Badge variant="outline" className="bg-primary/5 text-primary border-primary/20 text-[10px]">
                {branchName}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              Machine learning trend forecasts based on historical ticket logs. (Read-only view — does not alter staffing or routing automatically).
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowUnderlyingData(!showUnderlyingData)}
          className="text-xs gap-1.5 shrink-0"
        >
          <TableIcon className="w-3.5 h-3.5" />
          {showUnderlyingData ? 'Hide Underlying Data' : 'View Underlying Data'}
        </Button>
      </div>

      {/* KPI Strip - Sized identically to Overview KPI Cards, no subtext */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4">
        <MetricCard
          title="Predicted Tickets"
          value={trendData.totalProjected ?? '—'}
          icon={<TrendingUp className="w-5 h-5 text-accent" />}
          iconBg="bg-blue-50 text-accent"
        />
        <MetricCard
          title="Top Predicted Issue"
          value={topPredictedIssue}
          wrapValue
          valueClassName="text-sm sm:text-base lg:text-lg font-bold text-dark-slate leading-tight line-clamp-2"
          icon={<Search className="w-5 h-5 text-accent" />}
          iconBg="bg-blue-50 text-accent"
        />
        <MetricCard
          title="Projected Peak"
          value={trendData.peak}
          icon={<Activity className="w-5 h-5 text-emerald-600" />}
          iconBg="bg-emerald-50 text-emerald-600"
        />
      </div>

      {/* Expandable Underlying Historical Data Table (TS057 Criteria) */}
      {showUnderlyingData && (
        <div className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <TableIcon className="w-4 h-4 text-primary" />
                Underlying Historical &amp; Projected Data Points
              </h3>
              <p className="text-xs text-muted-foreground">
                Raw ticket volumes driving the forecasting model for {branchName}.
              </p>
            </div>
            <span className="text-[11px] text-muted-foreground bg-muted/40 px-2.5 py-1 rounded-md border border-border">
              Basis: {modelName}
            </span>
          </div>

          <div className="overflow-x-auto min-h-[260px] max-h-[380px] rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/50 text-muted-foreground border-b border-border sticky top-0 z-10 backdrop-blur-xs">
                <tr>
                  <th className="py-3 px-4 font-semibold text-left">Timeframe / Label</th>
                  <th className="py-3 px-4 font-semibold text-center">Data Category</th>
                  <th className="py-3 px-4 font-semibold text-right">Actual Tickets</th>
                  <th className="py-3 px-4 font-semibold text-right">Projected Value</th>
                  <th className="py-3 px-4 font-semibold text-right">Confidence Margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {underlyingRows.map((r, i) => (
                  <tr key={i} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4 font-medium text-foreground text-left">{r.label}</td>
                    <td className="py-3 px-4 text-center">
                      <span className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-semibold ${
                        r.type.includes('Projected') ? 'bg-primary/10 text-primary' : 'bg-sky-50 text-sky-700'
                      }`}>
                        {r.type}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-medium text-foreground tabular-nums">{r.actual}</td>
                    <td className="py-3 px-4 text-right font-bold text-primary tabular-nums">{r.projected}</td>
                    <td className="py-3 px-4 text-right text-muted-foreground tabular-nums">{r.variance}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Grid of Predictive Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* 1. Ticket Volume Prediction with Projected Trend Extension (TS057 Criteria) */}
        <div
          className="lg:col-span-2 bg-card rounded-xl border border-border p-5 space-y-3"
          data-pdf-chart="predictive-volume"
          data-pdf-chart-title="Forecasted Ticket Volume Trend"
          data-pdf-chart-subtitle={`Actual historical tickets vs projected volume (${branchName})`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border pb-3">
            <div>
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-bold text-foreground">Forecasted Ticket Volume Trend</h3>
                <Badge variant="outline" className="text-[10px] bg-primary/5 text-primary border-primary/20">
                  Extending Trend Line
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Solid line indicates actual recorded tickets; dashed line projects expected volume forward.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-sky-500 rounded" />
                <span className="text-muted-foreground font-medium">Actual Historical</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-[#252578]" />
                <span className="text-foreground font-bold">Projected (Forecast)</span>
              </div>
            </div>
          </div>

          {trendData.isLiveForecast ? (
          <>
          <div className="h-[280px]">
            <Line
              options={{
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                  legend: { display: false },
                  tooltip: {
                    backgroundColor: 'rgba(30,30,60,0.92)',
                    titleFont: { family: 'Poppins', size: 12 },
                    bodyFont: { family: 'Poppins', size: 11 },
                    padding: 10,
                    cornerRadius: 8,
                  },
                },
                scales: {
                  x: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 10 }, color: '#94a3b8' } },
                  y: { grid: { color: 'rgba(0,0,0,0.03)' }, ticks: { font: { family: 'Poppins', size: 10 }, color: '#94a3b8' } },
                },
              }}
              data={{
                labels: trendData.labels,
                datasets: [
                  {
                    label: 'Actual Historical',
                    data: trendData.historical,
                    borderColor: COLORS.sky.border,
                    backgroundColor: COLORS.sky.bg,
                    borderWidth: 2.5,
                    pointRadius: 4,
                    pointBackgroundColor: '#fff',
                    pointBorderWidth: 2,
                    tension: 0.3,
                  },
                  {
                    label: 'Projected (Forecast)',
                    data: trendData.predicted,
                    borderColor: COLORS.blue.border,
                    backgroundColor: COLORS.blue.bg,
                    borderWidth: 2.5,
                    borderDash: [6, 4], // Clear dashed line distinguishing projection
                    pointRadius: 4,
                    pointBackgroundColor: '#fff',
                    pointBorderWidth: 2,
                    tension: 0.3,
                  },
                  {
                    label: 'Upper Confidence Bound',
                    data: trendData.upper,
                    borderColor: 'transparent',
                    backgroundColor: 'rgba(37,37,120,0.06)',
                    pointRadius: 0,
                    fill: '+1',
                  },
                  {
                    label: 'Lower Confidence Bound',
                    data: trendData.lower,
                    borderColor: 'transparent',
                    backgroundColor: 'transparent',
                    pointRadius: 0,
                    fill: false,
                  },
                ],
              }}
            />
          </div>

          {/* Plain-Language Basis Explanation (TS057 Criteria) */}
          <div className="flex items-start gap-2 bg-muted/30 border border-border/60 rounded-lg p-2.5 text-xs text-muted-foreground">
            <Info className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-foreground">
                Basis: Calculated from {daysUsed ? `the last ${daysUsed} days` : 'the recorded history'} of ticket creation patterns across {branchName}.
              </p>
              <p className="text-[11px] mt-0.5">
                Model: {modelName}. It estimates an upcoming volume of ~{trendData.totalProjected} tickets, with peak influx expected on {trendData.peak}. Projections are estimates and do not automatically alter staffing.
              </p>
            </div>
          </div>
          </>
          ) : (
            <NoDataYet message={`No volume forecast is available for ${branchName} yet.`} />
          )}
        </div>

        {/* 2. Recurring Issue Patterns (TS057 Criteria) */}
        <div
          className="bg-card rounded-xl border border-border p-5 space-y-3"
          data-pdf-chart="predictive-recurring"
          data-pdf-chart-title="Recurring Issue Patterns"
          data-pdf-chart-subtitle="Repeat problem categories recorded over the past 30 days"
        >
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-bold text-foreground">Recurring Issue Patterns</h3>
            </div>
            {recGrowthBadge && (
              <Badge variant="warning" className="text-[10px]">
                {recGrowthBadge}
              </Badge>
            )}
          </div>

          {topRecItem ? (
          <>
          <div className="h-[210px]">
            <Bar
              options={{
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: 'y',
                plugins: { legend: { display: false } },
                scales: {
                  x: { grid: { color: 'rgba(0,0,0,0.03)' }, ticks: { font: { family: 'Poppins', size: 10 }, color: '#94a3b8' } },
                  y: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 10 }, color: '#475569' } },
                },
              }}
              data={{
                labels: recItems.map((i) => i.name),
                datasets: [{
                  data: recItems.map((i) => i.count),
                  backgroundColor: ['rgba(37,37,120,0.85)', 'rgba(245,158,11,0.85)', 'rgba(244,63,94,0.85)', 'rgba(16,185,129,0.85)'],
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>

          {/* Plain-Language Basis Explanation (TS057 Criteria) */}
          <div className="flex items-start gap-2 bg-muted/30 border border-border/60 rounded-lg p-2.5 text-xs text-muted-foreground">
            <Info className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-foreground">
                Basis: Repeat occurrence frequency recorded over the past 30 days.
              </p>
              <p className="text-[11px] mt-0.5">
                {topRecItem.name} issues have the highest statistical recurrence rate in {branchName} ({topRecItem.count} incidents).
              </p>
            </div>
          </div>
          </>
          ) : (
            <NoDataYet message={`No recurring issue patterns have been recorded for ${branchName} yet.`} />
          )}
        </div>

        {/* 3. Equipment Risk Ratings */}
        <div
          className="bg-card rounded-xl border border-border p-5 space-y-3"
          data-pdf-chart="predictive-equipment"
          data-pdf-chart-title="Equipment Risk Probability"
          data-pdf-chart-subtitle="Equipment repair frequency and failure indicators"
        >
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-bold text-foreground">Equipment Risk Probability</h3>
            </div>
            <Badge variant="destructive" className="text-[10px]">
              Highest MTBF Risk
            </Badge>
          </div>

          {topEquipItem ? (
          <>
          <div className="h-[210px]">
            <Bar
              options={{
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: 'y',
                plugins: { legend: { display: false } },
                scales: {
                  x: { grid: { color: 'rgba(0,0,0,0.03)' }, ticks: { font: { family: 'Poppins', size: 10 }, color: '#94a3b8' } },
                  y: { grid: { display: false }, ticks: { font: { family: 'Poppins', size: 10 }, color: '#475569' } },
                },
              }}
              data={{
                labels: equipItems.map((i) => i.name),
                datasets: [{
                  data: equipItems.map((i) => i.value),
                  backgroundColor: ['rgba(244,63,94,0.8)', 'rgba(99,102,241,0.8)', 'rgba(245,158,11,0.8)'],
                  borderRadius: 6,
                  barThickness: 16,
                }],
              }}
            />
          </div>

          {/* Plain-Language Basis Explanation (TS057 Criteria) */}
          <div className="flex items-start gap-2 bg-muted/30 border border-border/60 rounded-lg p-2.5 text-xs text-muted-foreground">
            <Info className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-foreground">
                Basis: Equipment repair frequency and mean-time-between-failures over the last 90 days.
              </p>
              <p className="text-[11px] mt-0.5">
                {topEquipItem.name} exhibits the highest recurrence or failure indicator ({topEquipValue}) across {branchName}.
              </p>
            </div>
          </div>
          </>
          ) : (
            <NoDataYet message={`No equipment repair history has been recorded for ${branchName} yet.`} />
          )}
        </div>

      </div>
    </div>
  );
}
