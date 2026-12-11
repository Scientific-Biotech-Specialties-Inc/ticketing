import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PredictiveAnalytics from './PredictiveAnalytics';

// Mock react-chartjs-2 to avoid canvas issues in jsdom
vi.mock('react-chartjs-2', () => ({
  Line: ({ data }) => (
    <div data-testid="line-chart" data-labels={JSON.stringify(data?.labels)}>
      {data?.datasets?.map((ds, idx) => (
        <span key={idx} data-testid={`line-dataset-${idx}`}>
          {ds.label}: {ds.data?.length} items, dash: {JSON.stringify(ds.borderDash || [])}
        </span>
      ))}
    </div>
  ),
  Bar: ({ data }) => (
    <div data-testid="bar-chart" data-labels={JSON.stringify(data?.labels)}>
      {data?.datasets?.map((ds, idx) => (
        <span key={idx} data-testid={`bar-dataset-${idx}`}>
          {ds.label || 'Bar'}: {ds.data?.length} items
        </span>
      ))}
    </div>
  ),
}));

const mockBranch = { id: 101, name: 'Metro Regional Hospital' };

// The shape analytics-service returns from GET /insights/predictive.
const livePayload = (overrides = {}) => ({
  predictive: {
    status: 'success',
    historical_basis: {
      days_used: 45,
      minimum_days_required: 14,
      model: '7-day Weighted Moving Average with Day-of-Week Seasonality',
    },
    volume_forecast: [
      { date: '2026-12-01', day_of_week: 'Tue', predicted_volume: 18, lower_bound: 14, upper_bound: 22 },
      { date: '2026-12-02', day_of_week: 'Wed', predicted_volume: 27, lower_bound: 21, upper_bound: 33 },
    ],
    recurring_issues: {
      categories: [{ item_name: 'Analyzer Calibration', recent_frequency: 19, change_percentage: 25 }],
      machines: [{ item_name: 'Sysmex CA-660', recent_frequency: 42 }],
    },
    ...overrides,
  },
  dashboard: {
    trends: { labels: ['Nov 29', 'Nov 30'], new: [15, 19] },
  },
});

// A successful response that has no forecast or recurring data yet.
const emptyPayload = () => livePayload({
  volume_forecast: [],
  recurring_issues: { categories: [], machines: [] },
});

describe('PredictiveAnalytics Component Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('covers AC-10 and AC-11: renders projected volume trend with distinct actual and projected datasets', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(screen.getByText('Predictive Insights & Forecasting')).toBeInTheDocument();
    expect(screen.getByText('Metro Regional Hospital')).toBeInTheDocument();
    expect(screen.getByTestId('line-chart')).toBeInTheDocument();
    expect(screen.getAllByText(/Actual Historical/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Projected \(Forecast\)/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('line-dataset-1').textContent).toContain('dash: [6,4]');
  });

  it('covers AC-10: Predicted Tickets is the sum of the live forecast', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(screen.getByText('Predicted Tickets')).toBeInTheDocument();
    expect(screen.getByText('45')).toBeInTheDocument();
  });

  it('covers AC-11: identifies recurring issue patterns and equipment from live data', () => {
    render(<PredictiveAnalytics selectedPreset="Last 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(screen.getByText('Recurring Issue Patterns')).toBeInTheDocument();
    expect(screen.getByText('+25% Frequency Growth')).toBeInTheDocument();
    expect(screen.getByText(/Analyzer Calibration issues have the highest statistical recurrence rate/i)).toBeInTheDocument();
    expect(screen.getByText('Equipment Risk Probability')).toBeInTheDocument();
    expect(screen.getByText(/Sysmex CA-660 exhibits the highest recurrence or failure indicator \(42 incidents\)/i)).toBeInTheDocument();
  });

  it('covers AC-12: explains the basis using the days and model the server reported', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(
      screen.getByText(/Calculated from the last 45 days of ticket creation patterns across Metro Regional Hospital/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Model: 7-day Weighted Moving Average with Day-of-Week Seasonality\. It estimates an upcoming volume of ~45 tickets/i)
    ).toBeInTheDocument();
  });

  it('covers AC-13: displays read only notice stating views do not mutate staffing or routing', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(screen.getByText(/Read-only view — does not alter staffing or routing automatically/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /auto reassign/i })).not.toBeInTheDocument();
  });

  it('covers AC-10 and AC-12: toggles underlying historical and projected raw data table', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    const toggleBtn = screen.getByRole('button', { name: /view underlying data/i });
    expect(screen.queryByText('Underlying Historical & Projected Data Points')).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(screen.getByText('Underlying Historical & Projected Data Points')).toBeInTheDocument();
    expect(screen.getByText('Confidence Margin')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /hide underlying data/i }));
    expect(screen.queryByText('Underlying Historical & Projected Data Points')).not.toBeInTheDocument();
  });

  it('covers AC-11 and AC-12: displays informative notice when branch has insufficient history', () => {
    const insufficientData = { predictive: { insufficient_data: true, total_historical_tickets: 8 } };

    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={insufficientData} branch={mockBranch} />);

    expect(screen.getByText('Insufficient History')).toBeInTheDocument();
    expect(screen.getByText(/Not Enough Historical Data for Metro Regional Hospital/i)).toBeInTheDocument();
    expect(screen.getByText(/Currently logged:/i)).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
  });

  it('covers AC-12: shows the insufficient history notice for the real API payload shape', () => {
    const apiPayload = {
      predictive: {
        status: 'insufficient_data',
        historical_basis: { days_used: 4, minimum_days_required: 14 },
        volume_forecast: [],
      },
    };

    render(<PredictiveAnalytics selectedPreset="Last 7 Days" analyticsData={apiPayload} branch={mockBranch} />);

    expect(screen.getByText('Insufficient History')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText(/minimum required: 14/i)).toBeInTheDocument();
    expect(screen.queryByText('Predicted Tickets')).not.toBeInTheDocument();
  });

  it('covers AC-12: renders calculation error card and handles retry callback', () => {
    const onRetryMock = vi.fn();

    render(
      <PredictiveAnalytics
        selectedPreset="Next 7 Days"
        analyticsData={{ predictive_error: true }}
        branch={mockBranch}
        onRetry={onRetryMock}
      />
    );

    expect(screen.getByText('Predictive Forecast Unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry predictive calculation/i }));
    expect(onRetryMock).toHaveBeenCalledTimes(1);
  });

  it('shows the top recurring category as the Top Predicted Issue, with wrapping enabled', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(screen.getByText('Top Predicted Issue')).toBeInTheDocument();
    const [issueValue] = screen.getAllByText('Analyzer Calibration');
    expect(issueValue.className).toContain('break-words');
    expect(issueValue.className).not.toContain('truncate');
  });

  it('ranks issues and equipment by incident count, not by the growth order the server sends', () => {
    const payload = livePayload({
      recurring_issues: {
        categories: [
          { item_name: 'Hardware', recent_frequency: 13, change_percentage: 153 },
          { item_name: 'Software', recent_frequency: 15, change_percentage: 40 },
          { item_name: 'Service', recent_frequency: 32, change_percentage: 10 },
        ],
        machines: [
          { item_name: 'Hematology Analyzer', recent_frequency: 6 },
          { item_name: 'Heart Monitor', recent_frequency: 7 },
        ],
      },
    });

    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={payload} branch={mockBranch} />);

    expect(screen.getByText(/Service issues have the highest statistical recurrence rate/i)).toBeInTheDocument();
    expect(screen.getByText('+10% Frequency Growth')).toBeInTheDocument();
    expect(screen.getByText(/Heart Monitor exhibits the highest recurrence or failure indicator \(7 incidents\)/i)).toBeInTheDocument();
    const [issueBar] = screen.getAllByTestId('bar-chart');
    expect(JSON.parse(issueBar.dataset.labels)).toEqual(['Service', 'Software', 'Hardware']);
  });

  it('uses live volume_forecast entries for projected totals, peak, and underlying data when provided', () => {
    render(
      <PredictiveAnalytics
        selectedPreset="Last 7 Days"
        analyticsData={livePayload({ recurring_issues: { categories: [], machines: [] } })}
        branch={{ id: 'all', name: 'All Branches' }}
      />
    );

    expect(screen.getByText('All Branches')).toBeInTheDocument();
    expect(screen.getByText('45')).toBeInTheDocument();
    expect(screen.getByText('2026-12-02 (Wed)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /view underlying data/i }));
    expect(screen.getByText('14 – 22')).toBeInTheDocument();
    expect(screen.getByText('21 – 33')).toBeInTheDocument();
  });

  it('no longer shows escalation predictions or the root cause distribution', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={livePayload()} branch={mockBranch} />);

    expect(screen.queryByText('Expected Escalations')).not.toBeInTheDocument();
    expect(screen.queryByText('Critical Risk')).not.toBeInTheDocument();
    expect(screen.queryByText('Predicted Escalation Risk')).not.toBeInTheDocument();
    expect(screen.queryByText('Root Cause Distribution')).not.toBeInTheDocument();
  });

  it('shows no made up numbers when the server has no forecast or recurring data', () => {
    render(<PredictiveAnalytics selectedPreset="Next 30 Days" analyticsData={emptyPayload()} branch={mockBranch} />);

    // Each chart is replaced with an empty notice instead of sample data.
    expect(screen.getAllByTestId('predictive-no-data')).toHaveLength(3);
    expect(screen.queryByTestId('line-chart')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bar-chart')).not.toBeInTheDocument();

    // The old hard-coded sample values never appear.
    ['245', '136', 'Network Config', 'Printer HP LaserJet', 'Network', '+12% Frequency Growth'].forEach((fake) => {
      expect(screen.queryByText(fake)).not.toBeInTheDocument();
    });

    // KPIs show a dash rather than an invented value.
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });

  it('shows no made up numbers when no analytics data has loaded at all', () => {
    render(<PredictiveAnalytics selectedPreset="Next 7 Days" branch={mockBranch} />);

    expect(screen.getAllByTestId('predictive-no-data')).toHaveLength(3);
    expect(screen.queryByText('Network Config')).not.toBeInTheDocument();
    expect(screen.queryByText('+12% Frequency Growth')).not.toBeInTheDocument();
  });

  it('labels a dashboard equipment share as a percentage', () => {
    const payload = livePayload({ recurring_issues: { categories: [], machines: [] } });
    payload.dashboard.recurring_issues = { top_equipment: [{ label: 'Centrifuge X', percentage: 37 }] };

    render(<PredictiveAnalytics selectedPreset="Next 7 Days" analyticsData={payload} branch={mockBranch} />);

    expect(screen.getByText(/Centrifuge X exhibits the highest recurrence or failure indicator \(37%\)/i)).toBeInTheDocument();
  });
});
