# Performance results

Times are p95 in milliseconds: 95 of 100 requests were faster. All runs use the full test data
(50,000 tickets). These are local results. They compare versions of the code, and do not show how
many users Azure can handle.

`baseline`, `load` and `realtime` are the middle of three runs. The others ran once.

## Before any fix

2026-12-09, commit `254fdcb` plus the uncommitted perf stack changes, no other containers running.
Docker had 16 CPU cores and 8 GB of memory.

| What | Target | 5 users (`baseline`) | 100 users (`load`) | Target met at 100 |
|---|---|---|---|---|
| Lists | 500 | 334 | 1,724 | No |
| Ticket details and chat | 500 | 55 | 1,048 | No |
| Dashboards | 1,500 | 125 | 1,967 | No |
| Ticket creation, no attachments | 1,000 | 14,846 | 17,387 | No |
| Errors | under 1% | 0% | 0.21% | Yes |
| 429 answers (limit raised for speed runs) | 0 | 0 | 0 | Yes |

The three load runs differ quite a lot, so treat small changes as noise:

| Load run | Lists | Details | Dashboards | Creation | Errors |
|---|---|---|---|---|---|
| 1 | 1,984 | 1,388 | 2,011 | 17,796 | 0% |
| 2 (kept) | 1,724 | 1,048 | 1,967 | 17,387 | 0.21% |
| 3 | 1,232 | 787 | 1,329 | 16,676 | 0.11% |

### Endpoints at 100 users

| Endpoint | Requests | p50 | p95 | p99 |
|---|---|---|---|---|
| Create ticket | 250 | 15,302 | 17,387 | 20,834 |
| Branch admin escalations | 55 | 349 | 3,053 | 4,257 |
| CS assigned queue | 662 | 652 | 2,703 | 5,308 |
| Employee tickets | 2,164 | 292 | 2,581 | 4,341 |
| CS incoming queue | 1,220 | 467 | 2,521 | 4,914 |
| CS history | 246 | 481 | 2,328 | 4,230 |
| My tickets | 790 | 264 | 2,086 | 4,089 |
| Manager dashboard | 321 | 62 | 2,060 | 4,926 |
| Admin dashboard | 315 | 213 | 2,028 | 4,962 |
| Ticket details | 1,208 | 72 | 2,017 | 4,516 |
| Customer dashboard | 508 | 272 | 1,980 | 4,202 |
| Ticket feedback | 12,089 | 81 | 1,216 | 2,643 |
| Predictive insights | 315 | 56 | 496 | 2,115 |
| Staff bell | 1,549 | 19 | 370 | 440 |

### More users (`stress`)

| Users | p50 | p95 | Errors | MySQL CPU cores, average |
|---|---|---|---|---|
| 100 | 71 | 2,359 | 0% | 2.7 |
| 150 | 970 | 10,175 | 0% | 4.6 |
| 200 | 1,217 | 22,726 | 0% | 7.6 |
| 250 | 1,824 | 34,805 | 0% | 7.3 |
| 300 | 979 | 39,803 | 0% | 6.9 |

The first limit is PHP workers. It is already reached at 100 users, in ticket, employee, analytics
and configuration service. Database connections stayed under 50.

### Other checks

| Check | Result |
|---|---|
| Ticket change reaches 100 screens (`realtime`) | p95 44 ms, all 30,000 events arrived |
| Upload of a 1 MB PDF with ClamAV (`upload`) | p95 268 ms, no errors |
| One busy employee blocks another employee (`ratelimit`) | Yes, should be no |
| One busy employee blocks a customer with the same id | Yes, should be no |
| A guest with a fake IP address gets a new limit | No, as it should be |

| Page (Lighthouse, desktop) | Score | Largest paint, ms | Download, KB |
|---|---|---|---|
| Customer landing | 80 | 3,218 | 3,472 |
| Customer sign in | 84 | 2,500 | 2,317 |
| CS incoming queue | 74 | 3,137 | 2,166 |
| Employee dashboard | 74 | 2,732 | 1,719 |
| Admin dashboard | 72 | 3,171 | 2,247 |

### What stands out

- Ticket creation takes 15 seconds even with 5 users. At 100 users it keeps about 5 of the 10
  ticket-service workers busy, which slows every other ticket page.
- 39% of all requests are ticket feedback. My Tickets asks for up to 50 closed tickets, one request
  each, every time it loads and again every 30 seconds.
- The slowest queries read 50,000 to 130,000 rows each time: employee tickets, the CS queues with
  their counts, and the customer ticket list. The escalations query reads all 250,000 audit rows.
- All load errors came from admin accounts that were refused by the bell (401) and the escalations
  list (403) for a whole run. analytics-service has no `Employee` model, so it saves the signed in
  user to the shared `sso_auth_cache` without an `emp_id`. When its answer is saved last, the other
  services use that incomplete user for up to 2 hours. Reproduced, and fixed after these runs in the
  shared `VerifyEmployeeJwt`.

## After performance fixes

2026-12-09, branch `feat/perf-stack` (commit `1d03ef0-dirty`), no other containers running.
Full test data (50,000 tickets). Middle of three runs kept for both `baseline` and `load`.

| What | Target | 5 users (`baseline`) | 100 users (`load`) | Target met at 100 |
|---|---|---|---|---|
| Lists | 500 | 299.8 | 143.2 | Yes |
| Ticket details and chat | 500 | 198.2 | 95.7 | Yes |
| Dashboards | 1,500 | 435.1 | 141.4 | Yes |
| Ticket creation, no attachments | 1,000 | 401.3 | 136.2 | Yes |
| Errors | under 1% | 0.00% | 0.00% | Yes |
| 429 answers (limit raised for speed runs) | 0 | 0 | 0 | Yes |

The three runs for each scenario:

| Baseline run | All p95 | Lists | Details | Dashboards | Creation | Errors |
|---|---|---|---|---|---|---|
| 1 | 362.4 | 333.3 | 272.3 | 393.5 | 359.3 | 0.00% |
| 2 (kept) | 369.0 | 299.8 | 198.2 | 435.1 | 401.3 | 0.00% |
| 3 | 417.8 | 313.0 | 510.1 | 418.6 | 270.7 | 0.00% |

| Load run | All p95 | Lists | Details | Dashboards | Creation | Errors | Out of workers |
|---|---|---|---|---|---|---|---|
| 1 | 1,947.2 | 1,635.5 | 1,127.0 | 1,024.5 | 11,422.7 | 0.39% | notification, employee, customer, ticket |
| 2 | 161.8 | 141.9 | 96.8 | 142.3 | 133.4 | 0.00% | none |
| 3 (kept) | 165.9 | 143.2 | 95.7 | 141.4 | 136.2 | 0.00% | none |

### Endpoints at 100 users (kept median run)

| Endpoint | Requests | p50 | p95 | p99 |
|---|---|---|---|---|
| Staff bell | 1,550 | 21.9 | 463.7 | 639.7 |
| CS assigned queue | 716 | 47.7 | 264.8 | 343.2 |
| Manager dashboard | 331 | 20.8 | 225.5 | 291.9 |
| CS history | 299 | 107.8 | 220.6 | 267.4 |
| Admin dashboard | 333 | 19.0 | 209.5 | 282.7 |
| CS incoming queue | 1,204 | 39.6 | 140.2 | 207.6 |
| Create ticket | 319 | 61.9 | 136.2 | 303.3 |
| Employee tickets | 2,255 | 65.1 | 134.5 | 179.4 |
| Ticket details | 1,378 | 48.7 | 110.1 | 152.2 |
| Predictive insights | 333 | 50.1 | 103.1 | 132.2 |
| My tickets | 933 | 23.6 | 52.1 | 73.3 |
| Customer dashboard | 647 | 22.6 | 50.7 | 67.7 |
| Ticket chat | 989 | 21.3 | 50.4 | 71.1 |
| Heartbeat | 888 | 21.5 | 43.1 | 124.5 |
| Employee statuses | 1,920 | 19.7 | 38.2 | 59.4 |
| Customer bell | 667 | 17.7 | 37.9 | 52.5 |
| Internal tickets | 1,120 | 15.0 | 32.2 | 48.6 |
| Ticket feedback | 933 | 15.4 | 30.1 | 40.8 |
| Chat presence | 389 | 15.4 | 27.9 | 40.9 |
| Leave requests | 112 | 15.0 | 25.8 | 36.4 |
| System status | 3,322 | 10.9 | 23.1 | 33.1 |
| Escalations | 57 | 13.1 | 20.4 | 23.1 |

### Notes

- Queued post-commit ticket-creation side effects onto isolated per-service Redis queues (`ticket-service-queue`), bulk-inserted employee notifications, and added 60 s configuration-service lookup caching (`ticket creation` 17,387 ms -> 136.2 ms).
- Added composite and covering indexes on `tickets`, `ticket_assignments`, `ticket_audit_logs`, and `reassignment_requests`, refactored `EmployeeAssignmentService::getEmployeeTickets()` and `TicketDashboardService::getCsIncoming()` to avoid wide-join scans and counting bottlenecks, forced `idx_tickets_customer_recent` on customer dashboards, and added `Cache::lock` stampede protection.
- Batched closed-ticket feedback lookups via `GET /analytics/feedback/tickets?ticket_ids=...` and removed forced cache bypasses on background polls (`ticket feedback` 12,089 -> 933 requests, p95 1,216 ms -> 30.1 ms).
- Fixed `VerifyEmployeeJwt` so services without an `Employee` model do not strip `emp_id` from shared `sso_auth_cache` entries (errors 0.21% -> 0.00%).
- Standardized `php-fpm.conf` worker pool settings, raised `PHP_FPM_MAX_CHILDREN` (`25` on high-traffic services, `15` on others), and enabled `opcache.validate_timestamps=0` in runtime images. Load runs 2 and 3 finished with `0` worker-exhaustion warnings; load run 1 hit an initial MySQL flush stall right after the 50,000-ticket seed.

## Changes to the test itself

Note here when the k6 polling changes to match a fix, because results before and after are then
different traffic.

- First version: pages poll as they do with WebSockets off. Extra refreshes caused by ticket events
  are not included.
- Second version (`perf/k6/lib/users.js`): stopped sending `force_refresh=1` on background polling
  requests (matching `useRealtimeRefresh.js` and `ticketService.js`) and switched closed-ticket
  feedback checks on `My Tickets` to a single batch `GET /analytics/feedback/tickets?ticket_ids=...`
  call (matching `MyTickets.jsx` and `mockFeedbackData.js`).
