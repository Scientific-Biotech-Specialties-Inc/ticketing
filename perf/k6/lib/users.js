// Virtual users that behave like people with the portal open: they look at a page, pause 5 to 15
// seconds, then do the next thing, while the page keeps polling in the background.
//
// The calls and intervals copy the real frontend (useRealtimeRefresh, Header, MaintenanceGate,
// AuthContext, MyTickets and the sidebars). When the frontend's polling changes, change it here too
// and say so in RESULTS.md.
//
// Not included: the extra refreshes that ticket events cause on screens with a working WebSocket.
import { sleep } from 'k6';
import { STAFF_URL, CUSTOMER_URL, customers, customerService, engineers, managers, admins } from './config.js';
import { call, sendAll } from './http.js';

const random = (min, max) => min + Math.random() * (max - min);
const oneOf = (list) => list[Math.floor(Math.random() * list.length)];
const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

// Every 20 users hold these jobs. The first five are all different, so a 5 user run covers everything.
// Together they give the traffic mix: 50% staff lists, 20% customer pages, 15% ticket details and
// chat, 10% dashboards, 5% ticket creation.
const JOBS = [
  'agent', 'engineer', 'customer', 'admin', 'manager',
  'agent', 'engineer', 'customer', 'agent', 'engineer',
  'customer', 'agent', 'engineer', 'customer', 'agent',
  'engineer', 'customer', 'agent', 'customer', 'engineer',
];
const ACCOUNTS = { agent: customerService, engineer: engineers, customer: customers, admin: admins, manager: managers };

// A page has `calls` (sent when it opens), `poll` (sent every `every` seconds, default 30) and
// `after` (more calls that depend on the first answer, also after a poll).
const PAGES = {
  agent(me) {
    const list = (path, name) => call('GET', `${STAFF_URL}/${path}`, name, me, { kind: 'list' });
    const queue = (scope) => {
      const calls = [
        list(`ticket/cs-incoming?scope=${scope}&page=1&limit=10`, `cs ${scope} queue`),
        list('customer/employee-statuses', 'employee statuses'),
      ];
      return { calls, poll: calls };
    };
    const history = [list('ticket/cs-incoming?limit=150&page=1', 'cs history')];
    const [incoming, assigned] = [queue('incoming'), queue('assigned')];
    // Agents spend most of their time in the two queues.
    return [incoming, incoming, incoming, incoming, incoming, assigned, assigned, assigned, { calls: history, poll: history }];
  },
  engineer(me) {
    const list = (path, name) => call('GET', `${STAFF_URL}/employee/${path}`, name, me, { kind: 'list' });
    const assigned = list(`employee-tickets?employee_email=${encodeURIComponent(me.email)}`, 'employee tickets');
    const home = [assigned, list('employee/tickets/internal', 'internal tickets')];
    return [{ calls: [assigned], poll: [assigned] }, { calls: home, poll: home }];
  },
  customer(me) {
    const tickets = (query, name, kind) =>
      call('GET', `${CUSTOMER_URL}/ticket/customer-dashboard?created_by=${me.id}&${query}`, name, me, { kind });
    return [
      { calls: [tickets('limit=5', 'customer dashboard', 'dashboard')], poll: [] },
      {
        calls: [tickets('limit=100', 'my tickets', 'list')],
        poll: [tickets('limit=100', 'my tickets', 'list')],
        // My Tickets asks for the feedback of every closed ticket in one batch request.
        after: ([response]) => {
          const closedIds = ticketsIn(response)
            .filter((ticket) => ticket.status === 'Closed')
            .slice(0, 50)
            .map(({ ticket_ID: id }) => id)
            .filter(Boolean);
          if (!closedIds.length) return [];
          return [
            call('GET', `${CUSTOMER_URL}/analytics/feedback/tickets?ticket_ids=${closedIds.join(',')}`, 'ticket feedback', me),
          ];
        },
      },
    ];
  },
  manager(me) {
    return [{ calls: [call('GET', `${STAFF_URL}/ticket/manager/dashboard`, 'manager dashboard', me, { kind: 'dashboard' })], poll: [] }];
  },
  admin(me) {
    const dashboard = (path, name) => call('GET', `${STAFF_URL}/${path}`, name, me, { kind: 'dashboard' });
    const range = `date_from=${daysAgo(6)}&date_to=${daysAgo(0)}&preset=Last%207%20Days`;
    return [
      {
        calls: [
          dashboard(`ticket/admin/dashboard?${range}`, 'admin dashboard'),
          dashboard('analytics/insights/predictive', 'predictive insights'),
        ],
        poll: [],
      },
    ];
  },
};

function ticketPage({ me, portal }, id) {
  const details = call('GET', `${portal}/ticket/tickets/${id}`, 'ticket details', me, { kind: 'detail' });
  const chat = `${portal}/messaging/tickets/${id}`;
  return {
    every: 20,
    calls: [details, call('GET', `${chat}/messages`, 'ticket chat', me, { kind: 'detail' })],
    poll: [details, call('POST', `${chat}/presence`, 'chat presence', me)],
  };
}

/** Requests that repeat on every page, as [seconds between requests, call]. */
function everyPage({ job, me, portal }) {
  const polls = [
    [30, call('GET', `${portal}/notification/notifications`, job === 'customer' ? 'customer bell' : 'staff bell', me)],
    [20, call('GET', `${portal}/configuration/ticket-configurations/system-status`, 'system status', me)],
  ];
  if (['engineer', 'manager', 'admin'].includes(job)) {
    polls.push([30, call('POST', `${portal}/customer/heartbeat`, 'heartbeat', me, { body: {} })]);
  }
  if (['manager', 'admin'].includes(job)) {
    polls.push([60, call('GET', `${portal}/employee/leave-requests?status=pending`, 'leave requests', me)]);
  }
  if (job === 'admin') polls.push([60, call('GET', `${portal}/ticket/admin/escalations?tab=open`, 'escalations', me)]);
  return polls;
}

function ticketsIn(response) {
  if (response.status !== 200) return [];
  const body = response.json();
  return body.recent_tickets ?? body.incoming_tickets ?? body.data ?? body.tickets ?? [];
}

function createUser() {
  const index = __VU - 1;
  const slot = index % JOBS.length;
  const job = JOBS[slot];
  const same = (list) => list.filter((other) => other === job).length;
  // Accounts are used in order, so users share one only when there are more users than accounts.
  const number = Math.floor(index / JOBS.length) * same(JOBS) + same(JOBS.slice(0, slot));
  const me = ACCOUNTS[job][number % ACCOUNTS[job].length];

  const user = { job, me, portal: job === 'customer' ? CUSTOMER_URL : STAFF_URL, pages: PAGES[job](me), ticketIds: [] };
  user.page = user.pages[0];
  // Spread out, because real people do not open the portal in the same second.
  const firstDue = (every) => Date.now() + random(0, every) * 1000;
  user.timers = everyPage(user).map(([every, request]) => ({ every, request, due: firstDue(every) }));
  user.pageDue = firstDue(30);
  return user;
}

function load(page, calls) {
  if (!calls.length) return [];
  const responses = sendAll(calls);
  const more = page.after?.(responses) ?? [];
  if (more.length) sendAll(more);
  return responses;
}

function openList(user) {
  user.page = oneOf(user.pages);
  const [first] = load(user.page, user.page.calls);
  if (['admin', 'manager'].includes(user.job)) return;
  const ids = ticketsIn(first).map((ticket) => Number(ticket.ticket_ID)).filter(Boolean);
  if (ids.length) user.ticketIds = ids.slice(0, 50);
}

function openTicket(user) {
  user.page = ticketPage(user, oneOf(user.ticketIds));
  load(user.page, user.page.calls);
}

function createTicket(user) {
  const body = { machine_ID: user.me.machine_id, title: 'Perf load ticket', description: 'Created by a load scenario.' };
  const [created] = sendAll([call('POST', `${CUSTOMER_URL}/ticket/tickets`, 'create ticket', user.me, { kind: 'create', body })]);
  if (created.status < 300 && created.status >= 200) user.ticketIds = [created.json('ticket_id'), ...user.ticketIds];
}

/** Waits, sending each background request when it is due. */
function pauseWithPolls(user, seconds) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const next = Math.min(user.pageDue, ...user.timers.map((timer) => timer.due));
    if (next >= end) break;
    sleep(Math.max(0, next - Date.now()) / 1000);

    const now = Date.now();
    const due = user.timers.filter((timer) => timer.due <= now);
    due.forEach((timer) => { timer.due = now + timer.every * 1000; });
    if (due.length) sendAll(due.map((timer) => timer.request));
    // The page timer keeps running across pages, so short visits still produce the page's polls.
    if (user.pageDue <= now) {
      user.pageDue = now + (user.page.every ?? 30) * 1000;
      load(user.page, user.page.poll);
    }
    // A slow server must not trap the user here: people act again even when polls are late.
    if (Date.now() >= end) break;
  }
  sleep(Math.max(0, end - Date.now()) / 1000);
}

let user;

/** One action and one pause. This is the k6 default function. */
export function visit() {
  if (!user) {
    user = createUser();
    sleep(random(0, 5));
  }
  const dice = Math.floor(Math.random() * 6);
  if (user.job === 'customer' && dice === 0) createTicket(user);
  else if (['customer', 'agent', 'engineer'].includes(user.job) && dice === 1 && user.ticketIds.length) openTicket(user);
  else openList(user);
  pauseWithPolls(user, random(5, 15));
}

export const ENDPOINTS = [
  'cs incoming queue', 'cs assigned queue', 'cs history', 'employee statuses', 'employee tickets', 'internal tickets',
  'my tickets', 'ticket feedback', 'customer dashboard', 'manager dashboard', 'admin dashboard', 'predictive insights',
  'ticket details', 'ticket chat', 'create ticket', 'customer bell', 'staff bell', 'system status', 'heartbeat',
  'chat presence', 'leave requests', 'escalations',
];

/** The speed targets. `create` covers tickets without attachments. */
export const TARGETS = {
  'http_req_duration{kind:list}': ['p(95)<500'],
  'http_req_duration{kind:detail}': ['p(95)<500'],
  'http_req_duration{kind:dashboard}': ['p(95)<1500'],
  'http_req_duration{kind:create}': ['p(95)<1000'],
  http_req_failed: ['rate<0.01'],
  rate_limited: ['count==0'],
};
