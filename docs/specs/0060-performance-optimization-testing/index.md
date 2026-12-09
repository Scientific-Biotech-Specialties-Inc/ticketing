# 0060. Performance optimization and performance testing

**Date**: 2026-12-09
**Status**: In Progress

## Summary

This spec sets up a safe, separate copy of the system for speed tests, then fixes the slow spots in small steps and measures each one. The first fixes are the shared rate limit, the constant page polling, and ticket creation waiting on email and chat. No new service is added to the running system, and no images change.

## Requirements

**User stories**:
- As a customer or employee, I want pages and ticket actions to respond quickly, even when many people are online.
- As CS, I want my queue to update by itself without slowing the system for everyone else.
- As the team, we want before and after numbers for every change, so that we know what helped.

**Workload assumption**: 100 people online at once, stress tested up to 300. Change `PERF_VUS` if the real peak is different.

**Acceptance criteria**:
- **AC-1**: One command starts a separate perf stack with its own MySQL, Redis and MongoDB. It cannot reach `ticketing_system`, Azure, Brevo, Gemini or any other outside service.
- **AC-2**: The seed script creates the fixed data set below, and refuses to run unless the database is named `ticketing_system_perf`.
- **AC-3**: Every run saves a result with the git commit, scenario, user count, p50, p95 and p99 times per endpoint, error rate and 429 count.
- **AC-4**: With 100 users for 10 minutes, p95 is under 500 ms for lists and ticket details, under 1.5 s for dashboards, and under 1 s for ticket creation without attachments. Errors are under 1%, with no 429.
- **AC-5**: Two signed in users behind the same proxy have separate rate limits. A customer and an employee with the same numeric id also have separate limits. A faked `X-Forwarded-For` value does not give a caller a new limit.
- **AC-6**: With the socket connected, an idle ticket page polls at most once every 2 minutes. With the socket down, it polls every 30 seconds. A hidden tab does not poll, and catches up when shown.
- **AC-7**: A ticket change shows on other connected screens within 2 s at p95, and no screen stays out of date for more than 2 minutes while its tab is visible.
- **AC-8**: Ticket creation succeeds at normal speed when configuration-service or messaging-service is slow or down. Queued work runs on the ticket-service worker only.
- **AC-9**: Both portals serve compressed JS, CSS and JSON. Hashed files are cached for one year, and `index.html` is always checked again.
- **AC-10**: Production containers start with cached config and routes and do not recheck PHP files. Local development still picks up code edits.
- **AC-11**: One ticket cache clear makes one `SCAN` pass over Redis, and never uses `KEYS`.
- **AC-12**: The stress run to 300 users records the first limit reached. The 1 hour soak run shows no steady memory growth and an empty queue at the end.
- **AC-13**: No image file or image import changes, including `SBSI-bg.png` (landing) and `login.png`.

## Decision

**Chosen option**: Option 2: measure, then fix in place.

Keep the current services and shared database, add an isolated perf stack, and ship each fix as its own pull request with a before and after result.

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`) · `docker-runbook` (`.claude/skills/docker-runbook/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Target request flow

```text
 Browser (customer or employee)
    |  HTTPS: gzip, long cache for hashed files        WebSocket
    v                                                      |
 Portal nginx --> Gateway (employee only)                  v
                      |                                 Reverb
                      v                                    ^
 Laravel service                                           |
   1. TrustProxies   real client IP, trusted ranges only   |
   2. Auth           verified user                         |
   3. Rate limit     per user, or per IP for guests        |
   4. Controller --> Redis cache --> MySQL                 |
          |                                                |
          +-- after commit: clear cache, then broadcast ---+
          |
          +-- Redis queue "ticket-service"
                  |
                  v
              ticket-service worker --> email, welcome chat
```

### Perf stack

```text
 docker-compose.perf.yml   (project name: ticketing-perf)

 perf-edge network         perf-internal network (internal: true, no internet)
 +-----------------+       +----------------------------------------------+
 | localhost:8088  |------>| portals + gateway                            |
 | (Lighthouse)    |       |    |                                         |
 +-----------------+       |    v                                         |
                           | 9 services, worker, schedulers, 2 Reverb     |
                           |    |              |              |           |
                           |    v              v              v           |
                           | MySQL          Redis          MongoDB        |
                           | ticketing_system_perf                        |
                           |                                              |
                           | ClamAV     stub (Gemini, Brevo)     k6       |
                           +----------------------------------------------+
```

| Part | Design |
|---|---|
| Compose | A standalone file. It does not extend `docker-compose.prod.yml`, which has fixed container names and joins `shared-capstone-network`. Uses production images, no code mounts, and its own volumes |
| Network | Only the portals and gateway join `perf-edge`. Everything else has no internet route, so a wrong setting cannot send a real email |
| Startup | Services start one at a time, because each one migrates the same database |
| Stub | Small Node server. Gemini replies after 1.5 s, embeddings after 200 ms, Brevo after 300 ms. Uses `GEMINI_BASE_URL` and a new `BREVO_BASE_URL` |
| Sign in | The seed step makes a test RSA key pair, mounted as `storage/auth-module-public.key`. Employee tokens are signed with it. Customer tokens come from a script run inside customer-service. Tokens last 3 hours and are ignored by git |
| ClamAV | Runs normally and is never bypassed. Uploads have their own small scenario |

```text
 perf/
   seed/       data and token scripts
   k6/         lib/  scenarios/
   stub/       fake Gemini and Brevo
   lighthouse/ page list and settings
   results/    raw output (ignored by git)
   RESULTS.md  before and after table (kept in git)
```

### Test data

Uses a fixed random seed, so every run has the same data.

| Data | Amount |
|---|---|
| Tickets | 50,000 over 18 months: 10% open, 5% in progress or escalated, 85% resolved or closed |
| Customers, hospitals | 1,000 and 100 |
| Employees, branches | 200 and 5 |
| Audit rows, notifications | 250,000 and 100,000 |
| Chat messages | 200,000 in MongoDB |
| Knowledge base | 200 articles, about 2,000 embeddings |

### Scenarios

| Scenario | Users | Length | Purpose |
|---|---|---|---|
| `smoke` | 1 | 1 min | Scripts and stack work |
| `baseline` | 5 | 5 min | Speed with almost no load |
| `load` | 100 | 2 min ramp, 10 min hold | Checks AC-4 |
| `stress` | 100 to 300 | 50 more every 3 min | Finds the first limit |
| `soak` | 50 | 1 hour | Memory leaks and queue backlog |
| `realtime` | 100 sockets | 5 min, 1 change per second | Checks AC-7 |
| `ratelimit` | 2 per case | 2 min | Checks AC-5 with normal limits |
| `upload` | 5 | 3 min | Attachment and ClamAV speed |

Traffic mix: 50% CS and employee lists, 20% customer pages, 15% ticket details and chat, 10% dashboards, 5% ticket creation. Users pause 5 to 15 seconds between actions and send the same background polls as the real frontend. **When a fix changes polling, update the k6 polling to match and mark it in `RESULTS.md`.**

Run each compared scenario three times and keep the middle result. Use the same machine with nothing else heavy running.

### Fix 1: Rate limits

| Caller | Limit key | Per minute |
|---|---|---|
| Signed in user | `employee:{emp_id}` or `client:{id}` | 300, or 120 where the limit is 60 today |
| Service call with a valid `X-Internal-Token` | `internal:{ip}` | 6,000 |
| Guest, or service call without a token | `ip:{ip}` | 300 |
| Login and password reset | IP, existing `ip_auth` | 20, unchanged |
| Token refresh | IP, new `ip_refresh` | 120 |

- Run `AuthenticateSubsystem` before `ThrottleRequests`, using `$middlewarePriority` in each Kernel. Routes using `auth:api` already run in this order.
- `TrustProxies` reads `TRUSTED_PROXIES` (a list of ranges, never `*`) and trusts only `X-Forwarded-For`. Confirm the real ranges in Docker and Azure first. Empty keeps today's behavior.
- `API_RATE_LIMIT_PER_MINUTE` overrides the normal limit. The perf stack uses it so that baseline runs measure speed, not 429s. `ratelimit` runs without it.

### Fix 2: Polling and the CS queue cache

All in `useRealtimeRefresh`, so pages keep their current calls:

| State | Behavior |
|---|---|
| Socket connected | Poll every 2 minutes as a safety net |
| Socket down or disabled | Poll at the page's current interval |
| Tab hidden | No polling. Refresh when shown if the data is over 30 s old |
| Socket reconnects | Refresh once |
| Ticket event | Wait a random 0 to 1 s, merge repeated events, refresh. Refresh once more 20 s after the last event |

- The 20 s refresh covers a slow read that saves old data just after a cache clear.
- Pages without ticket events (audit logs, SuperAdmin history and config) set `pollWhenConnected: true` and keep their interval. The bell polls every 60 s, because not every notification has a ticket event.
- Only the user's own refresh button or own save sends `forceRefresh`. Polls and ticket events do not. `getCSQueuePage` stops always sending it.
- `getCsIncoming` caches filtered pages for 15 s. Free text searches are not cached. The key already includes every filter and the branch scope, and viewer flags are added after the cache.
- Clear caches after commit and before the broadcast.

### Fix 3: Ticket creation

| Step | Where it runs |
|---|---|
| Save ticket, attach files, in app notifications, broadcast | In the request, as today |
| Customer emails | `SendTicketCreatedEmail`, one job per recipient |
| Welcome chat message | `PostTicketWelcomeMessage` |

- Work out the recipients in the request and pass them to the jobs. `actingClientId()` reads the signed in user, who does not exist in a worker.
- Jobs try once and land in `failed_jobs` on failure. Retrying could send an email or chat message twice, and today's code does not retry the whole step either.
- **Give ticket-service its own queue name**, `REDIS_QUEUE=ticket-service`, on the service, scheduler and worker. Both `.env.example` files use `APP_NAME=Laravel` and the `default` queue, so the customer-service worker may be able to pick up ticket-service jobs it cannot run.
- Drain the old `default` queue before removing its worker. Azure needs `RUN_QUEUE_WORKER=true` on ticket-service.

### Fix 4: Portal delivery

Applies to `nginx.template.conf` and `nginx.customer.template.conf`:
- gzip for JS, CSS, SVG and JSON over 1 KB. Off for customer-service routes, which return tokens.
- Files under `assets/`: `Cache-Control: public, max-age=31536000, immutable`. A missing asset returns 404, not `index.html`.
- `index.html`: `Cache-Control: no-cache`.
- No image changes.

### Fix 5: Laravel runtime

- Move `env()` calls in `app/`, `routes/` and `packages/ticketing-auth` into config files, one service at a time. CI then blocks new ones.
- In production, `start.sh` runs `config:cache` and `route:cache` after migrations. All copies stay identical, as CI requires.
- Images set `opcache.validate_timestamps=0`. `docker/php/opcache-dev.ini` keeps it on for local web containers.
- Keep 10 PHP workers per service at first. Nine services can open about 90 MySQL connections, and MySQL allows 151 by default. Raise only a service that the tests show is short of workers, and keep the total under 130.

### Fix 6: Cache clearing

- Make one `SCAN` pass with a count of 500, and match key families in PHP. Today ticket-service makes nine passes.
- Use the same family list in ticket-service and employee-service. Add `manager_dash_` and `admin_operational_report_`, which are not cleared today.

### Fix 7: Only if the results show a need

| Area | Start when | Change |
|---|---|---|
| Admin dashboards and reports | p95 over 1.5 s | Count and group in SQL, with the same numbers as today |
| AI article search | Search step over 500 ms, without Gemini time | Cache active embeddings, cleared on publish, archive, delete or reindex. Keep the live Published check |
| Indexes | A query over 100 ms with a poor `EXPLAIN ANALYZE` plan | Add the index by migration in the owning service |

### Value sourcing

| Action | Value | Source |
|---|---|---|
| Rate limit | User type and id | User set by `AuthenticateSubsystem`; `Client` model means customer |
| Rate limit | Real client IP | `X-Forwarded-For`, through `TRUSTED_PROXIES` only |
| Polling | Socket state | Pusher connection state from `echo.js`; the no op client counts as down |
| Email job | Recipients | `customerRecipientIds()`, called in the request |
| Real time test | Delay | k6 send time to receive time, on the same machine |
| Run result | Commit | `GIT_SHA`, set by the run script |

### Key invariants

- Perf tests never use `ticketing_system`, the development Redis or MongoDB, or Azure.
- Cache clearing uses `SCAN`, never `KEYS`. Uploads always pass ClamAV.
- Both portal modes keep working. Services stay on the shared database.

### Security model

- Only known proxy ranges are trusted, so callers cannot fake an IP to avoid login limits.
- Perf keys and tokens are made locally, are never committed, and work only in the perf stack.
- Load test output contains no real customer data, because all data is made up.

### Configuration required

- `TRUSTED_PROXIES`: proxy ranges, all services
- `API_RATE_LIMIT_PER_MINUTE`: optional override, all services
- `REDIS_QUEUE`: `ticket-service`, on ticket-service containers
- `RUN_QUEUE_WORKER`: `true` on ticket-service in Azure
- `BREVO_BASE_URL`: optional, defaults to the real Brevo address
- `PERF_VUS`: peak users, default 100

### Critical test scenarios

- 100 users for 10 minutes meet every target, verifies **AC-4**
- One user reaches the limit while another behind the same proxy is unaffected, verifies **AC-5**
- Socket drops, polling resumes; socket returns, polling slows, verifies **AC-6**
- A ticket changes during a slow list read, and the screen still corrects itself, verifies **AC-7**
- Messaging and configuration services are stopped, and ticket creation still succeeds, verifies **AC-8**
- The seed script is pointed at `ticketing_system` and refuses to run, verifies **AC-2**

## Build plan

The project has no recorded build approach, so this uses thin end to end slices. Each numbered task is one pull request to `dev`.

1. [x] Perf stack, stub, `BREVO_BASE_URL`, rate limit override, small seed and `smoke`, satisfies **AC-1**, **AC-2**
2. [x] Full seed, all scenarios, Lighthouse, slow query log and the first `RESULTS.md`, satisfies **AC-2**, **AC-3**
3. Fix 1: rate limits, satisfies **AC-5**
4. Fix 6: cache clearing. Goes before Fix 2, which depends on caches being cleared correctly, satisfies **AC-11**
5. Fix 2: polling and CS queue cache, satisfies **AC-6**, **AC-7**
6. Fix 4: portal delivery, satisfies **AC-9**, **AC-13**
7. Fix 3: queue name, then the two jobs, satisfies **AC-8**
8. Fix 5: `env()` cleanup, then startup caching and OPcache, satisfies **AC-10**
9. Fix 7: only the items the results call for, satisfies **AC-4**
10. Final load, stress, soak and real time runs, with the before and after table, satisfies **AC-4**, **AC-7**, **AC-12**

## Migration plan

**Strategy**: fix in place, one pull request at a time.

| Change | Rollback |
|---|---|
| Rate limits | Revert the pull request. Clearing `TRUSTED_PROXIES` undoes only the IP part |
| Polling, portal delivery | Deploy the previous frontend image |
| Queue | Let the worker empty the queue, then revert |
| Runtime caching | Deploy the previous service image |

**Risks**:
- A wrong proxy range keeps everyone on one guest limit. Check the logged client IP before and after.
- A value set only in a `.env` file can go missing once config is cached. Finish the `env()` cleanup for a service first.
- If the worker stops, emails and welcome messages wait. Check queue length after deploying.

## Consequences

**Positive**:
- Every change has a measured result.
- One busy user can no longer use up everyone's rate limit.
- A slow email or chat service no longer slows ticket creation.

**Negative / tradeoffs**:
- Emails and welcome messages can arrive a few seconds later, and depend on the worker running.
- CS lists can be up to 15 s old for a moment if a read and a change overlap.
- Requests with a bad token are rejected before they are counted by the rate limiter.
- The perf stack is heavy for one laptop. Stop the development stack first.

**Neutral**:
- Local results show improvement between versions. They do not show how many users Azure can handle.

## Follow-up

- [ ] Confirm the expected peak number of users
- [ ] Check whether PRS callback jobs have been failing on the customer-service worker
- [ ] Decide on a short Azure run after the final local results. It needs explicit approval
- [ ] Revisit landing and login image sizes only if the team asks
