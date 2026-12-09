// The expected peak (PERF_VUS, 100 by default): 2 minutes to arrive, then 10 minutes of normal work.
import { PEAK_USERS } from '../lib/config.js';
import { perEndpoint, saveResult, TREND_STATS } from '../lib/summary.js';
import { ENDPOINTS, TARGETS, visit } from '../lib/users.js';

export const options = {
  stages: [
    { duration: '2m', target: PEAK_USERS },
    { duration: '10m', target: PEAK_USERS },
  ],
  summaryTrendStats: TREND_STATS,
  thresholds: { ...TARGETS, ...perEndpoint(ENDPOINTS) },
};

export default visit;
export const handleSummary = saveResult('load');
