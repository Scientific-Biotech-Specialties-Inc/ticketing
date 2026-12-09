// From the expected peak up to three times as many users, half a peak more every 3 minutes, to find
// the first limit. Missing the speed targets is expected here. The numbers per step show where it starts.
import exec from 'k6/execution';
import { PEAK_USERS } from '../lib/config.js';
import { perEndpoint, saveResult, times, TREND_STATS } from '../lib/summary.js';
import { ENDPOINTS, TARGETS, visit } from '../lib/users.js';

const STEP_SECONDS = 180;
const STEPS = [1, 1.5, 2, 2.5, 3].map((factor) => Math.round(PEAK_USERS * factor));

export const options = {
  stages: STEPS.flatMap((target) => [
    { duration: '20s', target },
    { duration: `${STEP_SECONDS - 20}s`, target },
  ]),
  summaryTrendStats: TREND_STATS,
  thresholds: {
    ...TARGETS,
    ...perEndpoint(ENDPOINTS),
    ...Object.fromEntries(
      STEPS.flatMap((users) => [
        [`http_req_duration{users:${users}}`, ['max>=0']],
        [`http_req_failed{users:${users}}`, ['rate>=0']],
      ]),
    ),
  },
};

export default function () {
  const step = Math.floor(exec.instance.currentTestRunDuration / 1000 / STEP_SECONDS);
  exec.vu.metrics.tags.users = String(STEPS[Math.min(step, STEPS.length - 1)]);
  visit();
}

export const handleSummary = saveResult('stress', (metrics) => ({
  steps: STEPS.map((users) => ({
    users,
    ...times(metrics[`http_req_duration{users:${users}}`].values),
    error_rate: metrics[`http_req_failed{users:${users}}`].values.rate,
  })),
}));
