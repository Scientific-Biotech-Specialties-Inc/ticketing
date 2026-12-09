# 0060. Rationale: performance optimization and performance testing

## Context

The system has nine Laravel services, two React portals, one shared MySQL database, Redis, MongoDB and two Reverb servers. Basic tuning is already in place: php-fpm, Redis caching, lazy loaded pages and several `tickets` indexes. No load test exists, so nobody knows how many users the system can handle or which part fails first.

Several risks are visible in the code, but none has been timed. The team is small, Azure runs on limited credits, and the development database was once wiped by a test run. Tests must therefore be cheap, repeatable and fully separate from real data.

## Evidence from the code

Read on 2026-12-09 at commit `254fdcb`. Nothing here was measured.

| Finding | Where |
|---|---|
| Rate limits use the user id or IP, but run before `auth.subsystem`, and no proxy is trusted. Users behind one gateway probably share one limit | `RouteServiceProvider.php`, `TrustProxies.php`, `Kernel.php` in each service |
| Notification and configuration services allow 60 requests a minute. The bell polls every 30 s. Ticket emails also go through configuration-service | Same files, `Header.jsx`, `TicketNotificationService.php` |
| Most pages poll every 30 s, even with a working socket or a hidden tab | `useRealtimeRefresh.js` |
| The CS queue always sends `forceRefresh`, and filtered pages are never cached | `ticketService.js`, `TicketDashboardService.php` |
| Ticket creation waits for attachments, email and chat | `CreateTicketAction.php` |
| ticket-service and customer-service workers may share one queue | `.env.example`, `config/queue.php`, `docker-compose.yml` |
| Portal nginx files set no gzip or cache headers. The main JS file is 378 KB, or 112 KB compressed | `frontend/web/nginx*.conf` |
| OPcache rechecks files every 2 s, and startup does not cache config or routes | Service Dockerfiles, `start.sh` |
| Each cache clear scans Redis nine times | `TicketCacheService.php` |
| Admin dashboards load all tickets in the date range. AI search loads all active embeddings | `TicketDashboardService.php`, `RagService.php` |

## Options considered

### Option 1: Add capacity

Run more or larger containers on Azure.

**Pros**:
- Little or no code work.

**Cons**:
- Costs credits every month.
- Does not fix the shared rate limit, constant polling, or waiting on email.

### Option 2: Measure, then fix in place (chosen)

Build an isolated test stack, record a baseline, then ship small fixes and retest.

**Pros**:
- Each fix is small, measured and easy to undo.
- Adds nothing new to the running system.

**Cons**:
- The test stack and fake data take time before the first fix ships.
- Laptop results do not predict Azure capacity.

### Option 3: Change the runtime

Move the services to Laravel Octane, which keeps the app loaded in memory between requests.

**Pros**:
- Could lower the fixed cost of every request.

**Cons**:
- The code relies on per request state, such as `request()->user()` inside services. Keeping the app in memory risks leaking one user's data into another user's request.
- Slow queries, polling and waiting on other services would remain.

## Rationale

The visible problems are mostly wasted work and waiting, which more servers or a faster runtime would not remove. Fixing in place suits a small team and limited credits. Measuring first keeps the uncertain items, such as dashboards, AI search and indexes, from becoming work that nobody needed.

Smaller choices:
- **k6** over JMeter: scripts are plain JavaScript that the team can review in pull requests, and it supports WebSockets.
- **A network with no internet** over relying on settings alone: one wrong setting cannot send real email or spend Gemini quota.
- **One `SCAN` pass** over version numbers in cache keys: the project rules require `SCAN` for ticket cache clearing, and one pass removes most of the waste.
- **Jobs that try once** over automatic retries: the email and chat calls have no protection against duplicates.

## Assumptions

The design interview was skipped because the plan was already approved in chat. These choices were not confirmed one by one: 100 users at peak, the speed targets, the traffic mix, the data amounts, the rate limit numbers and the polling times.
