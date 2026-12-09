// k6 only reports an endpoint on its own when a threshold names it, so each scenario lists its
// endpoints. `max>=0` always passes. It exists to make k6 keep the numbers.
export function perEndpoint(names) {
  return Object.fromEntries(names.map((name) => [`http_req_duration{name:${name}}`, ['max>=0']]));
}

export const TREND_STATS = ['count', 'avg', 'p(50)', 'p(95)', 'p(99)', 'max'];

const round = (value) => Math.round((value ?? 0) * 10) / 10;
export const times = (v) => ({ requests: v.count, p50: round(v['p(50)']), p95: round(v['p(95)']), p99: round(v['p(99)']) });

/** `extra` adds numbers for scenarios that measure more than requests. */
export function saveResult(scenario, extra = () => ({})) {
  return ({ metrics }) => {
    const byTag = (tag) => {
      const prefix = `http_req_duration{${tag}:`;
      return Object.fromEntries(
        Object.entries(metrics)
          .filter(([key, metric]) => key.startsWith(prefix) && metric.values.count > 0)
          .map(([key, metric]) => [key.slice(prefix.length, -1), times(metric.values)]),
      );
    };
    const result = {
      scenario,
      commit: __ENV.GIT_SHA,
      seed_size: __ENV.SEED_SIZE,
      finished_at: new Date().toISOString(),
      users: metrics.vus_max?.values.max ?? 0,
      requests: metrics.http_reqs?.values.count ?? 0,
      error_rate: metrics.http_req_failed?.values.rate ?? 0,
      rate_limited: metrics.rate_limited?.values.count ?? 0,
      all_requests: metrics.http_req_duration ? times(metrics.http_req_duration.values) : null,
      missed_limits: Object.entries(metrics).flatMap(([name, metric]) =>
        Object.entries(metric.thresholds ?? {}).filter(([, limit]) => !limit.ok).map(([limit]) => `${name} ${limit}`),
      ),
      kinds: byTag('kind'),
      endpoints: byTag('name'),
      ...extra(metrics),
    };

    const row = ([name, e]) => name.padEnd(28) + [e.requests, e.p50, e.p95, e.p99].map((v) => String(v).padStart(10)).join('');
    const lines = [
      '',
      `${scenario} at ${result.commit}: ${result.users} users, ${result.requests} requests, ` +
        `${(result.error_rate * 100).toFixed(2)}% errors, ${result.rate_limited} answers with 429`,
      'endpoint'.padEnd(28) + ['count', 'p50 ms', 'p95 ms', 'p99 ms'].map((h) => h.padStart(10)).join(''),
      ...Object.entries(result.endpoints).map(row),
      ...Object.entries(result.kinds).map(([kind, e]) => row([`all: ${kind}`, e])),
      ...Object.entries(extra(metrics)).map(([name, value]) => `${name}: ${JSON.stringify(value)}`),
      result.missed_limits.length ? `Missed: ${result.missed_limits.join('; ')}` : 'All limits met.',
      '',
    ];
    return { stdout: lines.join('\n'), [`/results/${__ENV.RUN_ID}.json`]: JSON.stringify(result, null, 2) };
  };
}
