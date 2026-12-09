// Five users for five minutes: how fast the system is with almost no load.
import { perEndpoint, saveResult, TREND_STATS } from '../lib/summary.js';
import { ENDPOINTS, TARGETS, visit } from '../lib/users.js';

export const options = {
  vus: 5,
  duration: '5m',
  summaryTrendStats: TREND_STATS,
  thresholds: { ...TARGETS, ...perEndpoint(ENDPOINTS) },
};

export default visit;
export const handleSummary = saveResult('baseline');
