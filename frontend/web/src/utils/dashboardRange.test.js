import { describe, it, expect } from 'vitest';
import {
  readDashboardParams,
  writeDashboardParams,
  toDashboardApiParams,
  normalizeRangeId,
  formatCustomRangeLabel,
  previousPeriodLabel,
} from './dashboardRange';

describe('dashboardRange', () => {
  it('maps legacy period names onto the new ranges', () => {
    expect(normalizeRangeId('This Week')).toBe('7d');
    expect(normalizeRangeId('this_month')).toBe('30d');
    expect(normalizeRangeId('Last 90 Days')).toBe('90d');
    expect(normalizeRangeId('nonsense')).toBe('7d');
    expect(normalizeRangeId(null)).toBe('7d');
  });

  it('reads defaults and falls back from an incomplete custom range', () => {
    expect(readDashboardParams(new URLSearchParams(''))).toEqual({ rangeId: '7d', from: '', to: '', branches: [] });
    expect(readDashboardParams(new URLSearchParams('range=custom&from=2026-11-10'))).toMatchObject({ rangeId: '7d' });
    expect(readDashboardParams(new URLSearchParams('range=custom&from=2026-11-10&to=2026-11-01'))).toMatchObject({ rangeId: '7d' });
    expect(readDashboardParams(new URLSearchParams('range=custom&from=2026-11-01&to=2026-11-27&branch=main'))).toEqual({
      rangeId: 'custom', from: '2026-11-01', to: '2026-11-27', branches: ['main'],
    });
  });

  it('round trips through the URL and keeps unrelated keys', () => {
    const next = writeDashboardParams(new URLSearchParams('foo=1&from=x'), { rangeId: '30d', from: '', to: '', branches: [] });
    expect(next.toString()).toBe('foo=1&branch=all&range=30d');
  });

  it('builds API params for presets, custom ranges and a branch', () => {
    expect(toDashboardApiParams({ rangeId: 'today', branches: [] })).toEqual({ preset: 'today' });
    expect(toDashboardApiParams({ rangeId: '90d', branches: ['cebu'] })).toEqual({ preset: 'last_90_days', branch: 'cebu' });
    expect(toDashboardApiParams({ rangeId: 'custom', from: '2026-11-01', to: '2026-11-27', branches: [] })).toEqual({
      preset: 'custom', date_from: '2026-11-01', date_to: '2026-11-27',
    });
  });

  it('labels custom ranges and previous periods', () => {
    expect(formatCustomRangeLabel('2026-11-01', '2026-11-27')).toBe('Nov 1 – Nov 27');
    expect(previousPeriodLabel({ rangeId: 'today' })).toBe('previous day');
    expect(previousPeriodLabel({ rangeId: '7d' })).toBe('previous 7 days');
    expect(previousPeriodLabel({ rangeId: 'custom', from: '2026-11-01', to: '2026-11-10' })).toBe('previous 10 days');
  });
});
