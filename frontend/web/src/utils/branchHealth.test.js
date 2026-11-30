import { describe, it, expect } from 'vitest';
import {
  getBranchHealth,
  healthFromSlaCompliance,
  compareBranchesByHealth,
  BRANCH_HEALTH,
  HEALTHY_MIN_SLA_PERCENT,
  ATTENTION_MIN_SLA_PERCENT,
} from './branchHealth';

describe('branchHealth', () => {
  it('keeps the existing SLA thresholds', () => {
    expect(HEALTHY_MIN_SLA_PERCENT).toBe(92);
    expect(ATTENTION_MIN_SLA_PERCENT).toBe(88);
    expect(healthFromSlaCompliance(92)).toBe(BRANCH_HEALTH.HEALTHY);
    expect(healthFromSlaCompliance(91.9)).toBe(BRANCH_HEALTH.ATTENTION);
    expect(healthFromSlaCompliance(88)).toBe(BRANCH_HEALTH.ATTENTION);
    expect(healthFromSlaCompliance(87.9)).toBe(BRANCH_HEALTH.CRITICAL);
  });

  it('reports No Data for a branch with no tickets, whatever its SLA figure', () => {
    expect(getBranchHealth({ totalTickets: 0, slaCompliance: 100 })).toBe(BRANCH_HEALTH.NO_DATA);
    expect(getBranchHealth({ totalTickets: 5, slaCompliance: null })).toBe(BRANCH_HEALTH.NO_DATA);
    expect(getBranchHealth({ totalTickets: 5, slaCompliance: 50 })).toBe(BRANCH_HEALTH.CRITICAL);
  });

  it('sorts worst health first, then lower SLA, then larger backlog', () => {
    const rows = [
      { name: 'healthy', totalTickets: 3, slaCompliance: 99, activeTickets: 0 },
      { name: 'critical-big', totalTickets: 3, slaCompliance: 70, activeTickets: 9 },
      { name: 'nodata', totalTickets: 0, slaCompliance: null, activeTickets: 0 },
      { name: 'critical-small', totalTickets: 3, slaCompliance: 70, activeTickets: 1 },
      { name: 'critical-worse', totalTickets: 3, slaCompliance: 60, activeTickets: 0 },
      { name: 'attention', totalTickets: 3, slaCompliance: 89, activeTickets: 0 },
    ];
    expect([...rows].sort(compareBranchesByHealth).map((r) => r.name)).toEqual([
      'critical-worse',
      'critical-big',
      'critical-small',
      'attention',
      'healthy',
      'nodata',
    ]);
  });
});
