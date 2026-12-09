// 100 connected screens for five minutes, with one ticket change per second. Measures the time from
// sending the change to each screen getting the event.
//
// One virtual user holds every socket, so sending and receiving share one clock.
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/experimental/websockets';
import { REVERB_URL, STAFF_URL, PEAK_USERS, customerService } from '../lib/config.js';
import { get, inspect } from '../lib/http.js';
import { perEndpoint, saveResult, times, TREND_STATS } from '../lib/summary.js';

const CHANGES = 300;
const delay = new Trend('event_delay', true);
const changed = new Counter('changes_sent');
const received = new Counter('events_received');
const closedEarly = new Counter('sockets_closed_early');

export const options = {
  scenarios: { screens: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '7m' } },
  summaryTrendStats: TREND_STATS,
  thresholds: {
    event_delay: ['p(95)<2000'],
    events_received: [`count==${CHANGES * PEAK_USERS}`],
    sockets_closed_early: ['count==0'],
    http_req_failed: ['rate<0.01'],
    ...perEndpoint(['change ticket']),
  },
};

export default function () {
  const agent = customerService[0];
  const classification = (id) => `${STAFF_URL}/ticket/tickets/${id}/classification`;
  const request = (name) => ({
    headers: { Authorization: `Bearer ${agent.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    tags: { name },
  });
  const tickets = get(`${STAFF_URL}/ticket/cs-incoming?scope=incoming&page=1&limit=50`, 'find tickets', agent)
    .json('data')
    .map((ticket) => ({ id: Number(ticket.ticket_ID), priority: 1 }));
  // A known starting priority, so every later request is a real change.
  tickets.forEach(({ id, priority }) =>
    inspect(http.patch(classification(id), JSON.stringify({ priority_ID: priority }), request('prepare ticket')), 'prepare ticket'),
  );
  const sentAt = {};
  let subscribed = 0;
  let finished = false;

  const sockets = Array.from({ length: PEAK_USERS }, () => {
    const socket = new WebSocket(REVERB_URL);
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.event === 'pusher:connection_established') {
        socket.send(JSON.stringify({ event: 'pusher:subscribe', data: { channel: 'ticket-updates' } }));
      } else if (message.event === 'pusher:ping') {
        socket.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
      } else if (message.event === 'pusher_internal:subscription_succeeded') {
        subscribed += 1;
        if (subscribed === PEAK_USERS) start();
      } else if (message.event === 'ticket.changed') {
        const start = sentAt[JSON.parse(message.data).ticket_ID];
        if (start) {
          delay.add(Date.now() - start);
          received.add(1);
        }
      }
    };
    socket.onclose = () => closedEarly.add(finished ? 0 : 1);
    return socket;
  });

  // Stops the run when the sockets cannot connect.
  const giveUp = setTimeout(() => finish(), 30000);

  function finish() {
    if (subscribed < PEAK_USERS) closedEarly.add(PEAK_USERS - subscribed);
    finished = true;
    sockets.forEach((socket) => socket.close());
  }

  function start() {
    clearTimeout(giveUp);
    let count = 0;
    const timer = setInterval(() => {
      const ticket = tickets[count % tickets.length];
      count += 1;
      if (count === CHANGES) {
        clearInterval(timer);
        setTimeout(finish, 10000);
      }
      // Always a different priority, so every request is a real change and must reach every screen.
      ticket.priority = (ticket.priority % 4) + 1;
      sentAt[ticket.id] = Date.now();
      changed.add(1);
      http
        .asyncRequest('PATCH', classification(ticket.id), JSON.stringify({ priority_ID: ticket.priority }), request('change ticket'))
        .then((response) => inspect(response, 'change ticket'));
    }, 1000);
  }
}

export const handleSummary = saveResult('realtime', (metrics) => ({
  screens: PEAK_USERS,
  changes_sent: metrics.changes_sent?.values.count ?? 0,
  events_received: metrics.events_received?.values.count ?? 0,
  event_delay: metrics.event_delay ? times(metrics.event_delay.values) : null,
}));
