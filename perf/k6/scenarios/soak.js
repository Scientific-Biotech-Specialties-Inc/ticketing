// Half the expected peak for one hour. Compare memory and queue length at the start and the end of
// the stats file to find leaks and a growing backlog.
import { PEAK_USERS } from '../lib/config.js';
import { perEndpoint, saveResult, TREND_STATS } from '../lib/summary.js';
import { ENDPOINTS, TARGETS, visit } from '../lib/users.js';

export const options = {
  vus: Math.ceil(PEAK_USERS / 2),
  duration: '1h',
  summaryTrendStats: TREND_STATS,
  thresholds: { ...TARGETS, ...perEndpoint(ENDPOINTS) },
};

export default visit;
export const handleSummary = saveResult('soak');
