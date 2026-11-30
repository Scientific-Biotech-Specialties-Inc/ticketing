# 0058. Rationale: automatic step up of escalations

## Context

Escalation in ticket-service runs through `EscalationChain`. CS escalates a ticket to the team lead (department manager) of each assignee's department in the ticket's branch; a department with no team lead sends it straight to the branch admin, and a branch with no branch admin sends it to the superadmins. Moving from team lead to branch admin is manual only: the team lead presses "Escalate to Branch Admin", once. SLA breach escalation was recently changed to use the same chain (`EscalationChain::firstStep()`), so both paths now record a level.

The gap is that the second step depends entirely on the team lead. A team lead who is busy, away, or simply ignores the ticket leaves it sitting at Escalated with nobody above them aware. SLA breach alerts eventually fire, but they go to the same team lead again rather than up the chain. Service desk practice (hierarchical escalation with time based triggers) treats this as a known failure mode: an escalation that can stall at one person is not an escalation.

Forces at play: the system already runs `tickets:check-sla-alerts` every minute with a maintenance skip and retries; business hours are a global configuration and `SLAService::addBusinessHours()` exists; operational settings live in configuration-service and are edited on the SuperAdmin Ticket Config page; branches already have their own SLA overrides, and the engineer wants the same for escalation windows. Notifications must keep going through `TicketNotificationService`, broadcasts through Reverb `TicketChanged`, and cache invalidation through `SCAN`. There is no current UI for escalation timing; the existing SuperAdmin escalation rules are display text that nothing executes.

If nothing is decided, stalled escalations stay invisible to branch admins and the escalation chain only works when every team lead is attentive.

## Options considered

### Option 1: Derive the timer from the audit log on each scheduler run

Every minute, read `escalated_to_managers` audit rows at `team_lead` level, then read later audit events (acknowledge, status change, reassignment, holds) to work out whether each one is still running, paused, or due.

**Pros**:
- No new table.
- History and timer can never disagree, since there is only the log.

**Cons**:
- The scheduler reparses growing JSON audit history every minute; cost grows with every ticket ever escalated.
- Pause and resume on business hours becomes a replay of events each run, which is fragile and hard to test.
- Showing a countdown in four views means repeating that replay per request.

### Option 2: Dedicated timer table driven by the existing scheduler (chosen)

A `ticket_escalation_timers` row per team lead escalation holds snapshots of the window, the due time, pause state, reminder state, and the outcome. Status hooks pause, resume, or stop it; the existing scheduler reminds and steps up due rows with an atomic claim.

**Pros**:
- The scheduler query is an indexed `state, due_at` lookup, cheap at any volume.
- Countdown reads are one row; snapshots make "config changes apply to new timers only" natural.
- Mirrors the `ticket_sla_alerts` table pattern the team already runs.

**Cons**:
- One more table and a set of hooks in the status, reassignment, and hold paths that must all be wired correctly.
- Timer state and ticket status can drift if a status path is missed; tests must cover every exit from Escalated.

### Option 3: Columns on the `tickets` table

Add step up columns (due time, paused at, reminder sent, state) directly to `tickets`.

**Pros**:
- No join; simplest reads.
- Fewer moving parts than a separate table.

**Cons**:
- Only one timer per ticket, with no history of earlier escalations.
- Adds more columns to the busiest table in the system, which every ticket query already loads.

### Option 4: Queue delayed jobs per escalation

Dispatch a delayed queue job for the reminder and one for the step up when the escalation happens; cancel or reschedule them on action or hold.

**Pros**:
- Fires at the exact moment, no per minute polling.
- Uses the existing `ticket-service-queue` container.

**Cons**:
- Laravel delayed jobs cannot be cancelled or moved cleanly; pause and resume becomes "dispatch new, ignore stale", which still needs a state table.
- Business hours delays across weekends mean jobs sitting in the queue for days, and a queue flush or Redis restart silently loses them.

## Rationale

Option 2 fits the forces best. The scheduler already exists, already pauses during maintenance, and already retries, so the timer only needs a cheap indexed table to read. The engineer's choices (config changes apply only to new escalations, pause on On Hold, stop for good on team lead action, branch overrides) all need per escalation state that survives restarts, which rules out Option 4 as a primary store and makes Option 1 a replay engine. Option 3 would work for one escalation per ticket but loses history and burdens `tickets`.

The per minute poll means a step up can land up to a minute late; at the shortest window of 15 minutes that is acceptable. Reusing the manual "Escalate to Branch Admin" plumbing for the automatic step up keeps both paths identical in what they record and who they notify, so the manager dashboard, conversation access, and timeline need no special cases.

Config lives in configuration-service as one section with system values and a branch map, because every other operational setting lives there with its cache, audit log, and SuperAdmin editor; splitting branch overrides into a ticket-service table would put one setting in two services. Business hours use the existing global `business_hours` config so the step up clock and the SLA clock always agree.

Recommendations made without asking, with reasons:
- **Validation bounds**: minutes 15 to 10080, reminder 50 to 95 percent. Shorter than 15 minutes is noise for a per minute scheduler; longer than a week is no longer an escalation. Runner up: no bounds, rejected because a typo like 0 would step up instantly.
- **Config service down**: use the last cached section, then code defaults. Runner up: skip step up when config is unreadable, rejected because it silently turns the feature off.
- **Maintenance windows**: do not extend timers; due timers fire on the first run after. Runner up: extend by the maintenance span, rejected as extra state for a rare event.
- **Existing open escalations at deploy**: no backfill. Runner up: backfill timers from audit rows, rejected because it would send a burst of instant step ups on deploy.
- **Lead puts the ticket On Hold**: counts as a status change by the lead, so it stops the timer rather than pausing it. A hold set by anyone else pauses it.
- **Who counts as the escalating CS**: the `action_by_ID` on the escalation audit row when the actor is an employee; for SLA breach escalations (actor `system`) there is no CS to notify, so CS is skipped.
