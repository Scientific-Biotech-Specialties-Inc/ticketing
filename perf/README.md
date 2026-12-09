# Performance tests

A separate copy of the system for speed tests. It has its own MySQL, Redis and MongoDB, and the
services have no internet access, so a test cannot touch development data, Azure, Brevo or Gemini.

You need Docker with about 8 GB of memory, Node 20 and git. For real measurements, stop the
development stack first. Running both at once is fine for the smoke test.

| Step | Command |
|---|---|
| Build and start (about 10 minutes the first time) | `node perf/perf.mjs up` |
| Fill with test data and make tokens | `node perf/perf.mjs seed` |
| Run a scenario | `node perf/perf.mjs run smoke` |
| Measure for `RESULTS.md`: full data, three runs, keeps the middle one | `node perf/perf.mjs measure load` |
| Page speed in a real browser (uses Edge or Chrome on this machine) | `node perf/perf.mjs lighthouse` |
| Make new tokens (they last 3 hours) | `node perf/perf.mjs tokens` |
| Containers, logs | `node perf/perf.mjs status`, `node perf/perf.mjs logs ticket-service` |
| Stop and keep the data | `node perf/perf.mjs down` |
| Stop and delete the perf data | `node perf/perf.mjs reset` |

Portals: http://localhost:8088/ticketing/ (employee) and http://localhost:8089/ (customer). They are
built without WebSockets, so they never connect to the development Reverb.

## Scenarios

| Name | Users | Length | What it tells you |
|---|---|---|---|
| `smoke` | 1 | 1 min | The stack and scripts work |
| `baseline` | 5 | 5 min | Speed with almost no load |
| `load` | 100 | 12 min | Whether the speed targets are met |
| `stress` | 100 to 300 | 15 min | Which limit is reached first |
| `soak` | 50 | 1 hour | Memory leaks and a growing queue |
| `realtime` | 100 sockets | 5 min | How fast a ticket change reaches other screens |
| `ratelimit` | 4 | 2 min | Who shares a rate limit. Run `up` with an empty `PERF_API_RATE_LIMIT` first |
| `upload` | 5 | 3 min | Uploads, including the ClamAV scan |

The virtual users live in `perf/k6/lib/users.js` and send the same background polls as the real pages.
When you change polling in the frontend, change it there too and note it in `RESULTS.md`.

## Settings

Set these as environment variables before the command.

| Name | Default | Meaning |
|---|---|---|
| `PERF_SEED_SIZE` | `small` | `small` is 1,000 tickets, `full` is 50,000 |
| `PERF_API_RATE_LIMIT` | `1000000` | Requests per minute. Set it to an empty value for the normal limits, then run `up` again |
| `PERF_VUS` | `100` | Peak users for the load scenarios |

## Good to know

- Every `seed` run clears the perf database and starts over with the same ids and contents. It stops
  without changing anything unless the database is named `ticketing_system_perf`.
- Results go to `perf/results/` as JSON, with the commit, user count, p50, p95 and p99 per endpoint,
  error rate and 429 count. Git ignores them. `-dirty` after the commit means uncommitted changes.
- Each run also saves `-stats.jsonl` (CPU, memory, database connections and queue length every 10
  seconds) and `-slow.tsv` (queries over 100 ms, grouped, the most expensive first).
- `run` exits with an error when a check or limit in the scenario fails.
- Emails take 300 ms, embeddings 200 ms and Gemini answers 1.5 s. See `perf/stub/server.mjs`.
