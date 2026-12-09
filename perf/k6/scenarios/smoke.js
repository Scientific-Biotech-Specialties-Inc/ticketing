// One user for one minute, through every kind of page. Proves that the stack, the seed, the tokens
// and the scripts work. It is not a speed measurement.
import { sleep } from 'k6';
import { STAFF_URL, CUSTOMER_URL, customers, customerService, engineers, admins, pick } from '../lib/config.js';
import { get, post } from '../lib/http.js';
import { perEndpoint, saveResult, TREND_STATS } from '../lib/summary.js';

export const options = {
  vus: 1,
  duration: '1m',
  summaryTrendStats: TREND_STATS,
  thresholds: {
    checks: ['rate==1'],
    rate_limited: ['count==0'],
    ...perEndpoint([
      'customer dashboard',
      'create ticket',
      'ticket details',
      'ticket chat',
      'customer bell',
      'cs queue',
      'cs dashboard',
      'employee tickets',
      'employee dashboard',
      'staff bell',
      'admin dashboard',
    ]),
  },
};

export default function () {
  const customer = pick(customers);
  get(`${CUSTOMER_URL}/ticket/customer-dashboard`, 'customer dashboard', customer);
  const created = post(`${CUSTOMER_URL}/ticket/tickets`, 'create ticket', customer, {
    machine_ID: customer.machine_id,
    title: 'Perf smoke ticket',
    description: 'Created by the smoke scenario.',
  });
  const ticketId = created.status < 300 ? created.json('ticket_id') : 1;
  get(`${CUSTOMER_URL}/ticket/tickets/${ticketId}`, 'ticket details', customer);
  get(`${CUSTOMER_URL}/messaging/tickets/${ticketId}/messages`, 'ticket chat', customer);
  get(`${CUSTOMER_URL}/notification/notifications`, 'customer bell', customer);
  sleep(1);

  const agent = pick(customerService);
  get(`${STAFF_URL}/ticket/cs-incoming?limit=10&page=1&forceRefresh=true`, 'cs queue', agent);
  get(`${STAFF_URL}/ticket/cs-dashboard?limit=10`, 'cs dashboard', agent);
  get(`${STAFF_URL}/notification/notifications`, 'staff bell', agent);
  sleep(1);

  const engineer = pick(engineers);
  get(`${STAFF_URL}/employee/employee-tickets?employee_email=${encodeURIComponent(engineer.email)}`, 'employee tickets', engineer);
  get(`${STAFF_URL}/ticket/employee/dashboard`, 'employee dashboard', engineer);
  get(`${STAFF_URL}/ticket/admin/dashboard`, 'admin dashboard', pick(admins));
  sleep(1);
}

export const handleSummary = saveResult('smoke');
