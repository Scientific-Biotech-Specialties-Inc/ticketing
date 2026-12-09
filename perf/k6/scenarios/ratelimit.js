// Checks who shares a rate limit. Needs the normal limits: set PERF_API_RATE_LIMIT to an empty value
// and run `up` first. In each case one caller goes over the limit while the other works normally.
import http from 'k6/http';
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { STAFF_URL, CUSTOMER_URL, customers, admins, engineers } from '../lib/config.js';
import { rateLimited } from '../lib/http.js';
import { saveResult, TREND_STATS } from '../lib/summary.js';

const blocked = new Counter('blocked');

// The seed gives the first admin and the first customer the same numeric id.
const employee = admins[0];
const sameIdCustomer = customers.find((customer) => customer.id === employee.id);

const CASES = {
  busy_employee: { url: `${STAFF_URL}/ticket/custom-statuses`, account: employee, every: 0.1 },
  other_employee: { url: `${STAFF_URL}/ticket/custom-statuses`, account: engineers[0], every: 5 },
  same_id_customer: { url: `${CUSTOMER_URL}/ticket/customer-dashboard?limit=5`, account: sameIdCustomer, every: 5 },
  // A new made up address in every request must not give a guest a new limit.
  faking_guest: { url: `${CUSTOMER_URL}/ticket/branches`, fake: true, every: 0.1 },
};

export const options = {
  scenarios: Object.fromEntries(
    Object.keys(CASES).map((name) => [name, { executor: 'constant-vus', vus: 1, duration: '2m', env: { CASE: name } }]),
  ),
  summaryTrendStats: TREND_STATS,
  thresholds: {
    'blocked{scenario:busy_employee}': ['count>0'],
    'blocked{scenario:other_employee}': ['count==0'],
    'blocked{scenario:same_id_customer}': ['count==0'],
    'blocked{scenario:faking_guest}': ['count>0'],
  },
};

export default function () {
  const { url, account, fake, every } = CASES[__ENV.CASE];
  const headers = { Accept: 'application/json' };
  if (account) headers.Authorization = `Bearer ${account.token}`;
  if (fake) headers['X-Forwarded-For'] = `203.0.113.${__ITER % 250}`;
  const response = http.get(url, { headers, tags: { name: __ENV.CASE }, responseCallback: http.expectedStatuses(200, 429) });
  blocked.add(response.status === 429 ? 1 : 0);
  rateLimited.add(response.status === 429 ? 1 : 0);
  if (![200, 429].includes(response.status)) console.error(`${__ENV.CASE}: HTTP ${response.status}`);
  sleep(every);
}

export const handleSummary = saveResult('ratelimit', (metrics) => ({
  blocked: Object.fromEntries(Object.keys(CASES).map((name) => [name, metrics[`blocked{scenario:${name}}`]?.values.count ?? 0])),
}));
