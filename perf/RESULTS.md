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

## Changes to the test itself

Note here when the k6 polling changes to match a fix, because results before and after are then
different traffic.

- First version: pages poll as they do with WebSockets off. Extra refreshes caused by ticket events
  are not included.
