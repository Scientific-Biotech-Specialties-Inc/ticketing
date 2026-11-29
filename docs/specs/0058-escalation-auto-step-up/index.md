# 0058. Automatic step up of escalations from team lead to branch admin

**Date**: 2026-11-30
**Status**: In Progress

## Summary

When a ticket is escalated to a team lead and the team lead does nothing with it for a set time, the system now moves it up to the branch admin on its own. The time limit depends on the ticket priority, and a superadmin can set it system wide and per branch on a new Escalation screen. The team lead gets one reminder first, and can stop the timer by pressing Acknowledge or by really working the ticket. This closes the gap where an escalation could sit with an inactive team lead forever.

## Requirements

**User stories**:
- As a branch admin, I want tickets that stall with a team lead to reach me automatically, so that escalations never die quietly.
- As a team lead, I want a clear countdown, a reminder, and an Acknowledge button, so that I can take ownership before the ticket moves past me.
- As a superadmin, I want to set the step up windows, the clock type, and per branch overrides from the UI, so that each branch can match its staffing.
- As CS and as an assigned employee, I want to know when a ticket moves to the branch admin, so that I know who is now in charge.

**Terms used below**:
- **Team lead on the timer**: an employee listed in the timer's `team_lead_ids`, or any active department manager allowed by the same rule `EscalationChain::canEscalateToBranchAdmin()` uses today (a manager of a department working the ticket, in the ticket's branch). This lets a co manager on another shift act.
- **On Hold**: the ticket's status becomes `TicketStateMachine::STATUS_ID_ON_HOLD` (11). **Back to Escalated**: a resume from On Hold where `held_from_status_ID` was `STATUS_ID_ESCALATED` (5).
- **Reassigns**: a team lead on the timer changes the set of active assignees (adds, removes, or replaces anyone, including assigning themselves) through any assignment path.

**Acceptance criteria**:
- **AC-1**: When a ticket is escalated at `team_lead` level (manual CS escalation or SLA breach escalation), a step up timer starts with the window and clock resolved for the ticket's priority and branch. No timer starts when the first step is already `branch_admin`.
- **AC-2**: Default windows ship switched on: Critical 60 minutes (wall clock), High 240 minutes (wall clock), Medium 480 minutes (business hours), Low 1440 minutes (business hours). Any priority without its own entry uses the fallback (480 minutes, business hours).
- **AC-3**: A superadmin can, from a new "Escalation" sub tab under SuperAdmin Ticket Config (group renamed "SLA & Escalation"), switch step up on or off, set per priority minutes and clock (`wall` or `business`), and set the reminder percent. Changes are validated and saved in configuration-service.
- **AC-4**: A superadmin can add, edit, and remove per branch overrides (enabled flag and per priority minutes and clock). A branch override wins over the system value for that branch; anything the override leaves out falls back to the system value.
- **AC-5**: Config changes apply only to timers started after the change. A running timer keeps the window, clock, and reminder percent it started with.
- **AC-6**: When the reminder point is reached (default 75 percent of the window), each team lead on the timer gets one in app and email reminder saying when it will move to the branch admin. The reminder is sent once per timer.
- **AC-7**: When the due time passes and the timer is still running, the ticket steps up to the branch admin of the ticket's branch (superadmins when the branch has none) exactly once, recorded at `branch_admin` level with actor `system`.
- **AC-8**: On step up, the branch admin gets in app and email; the team leads, the CS who escalated, and the active assigned employees get in app. A timeline entry says it moved automatically after the window with no team lead action.
- **AC-9**: A team lead on the timer can press Acknowledge. It stops the timer for good (reason `acknowledged`) and adds a timeline entry. Anyone else gets 403.
- **AC-10**: The timer also stops for good when a team lead on the timer changes the ticket status, reassigns it, or escalates it to the branch admin manually. Comments and chat messages do not stop it.
- **AC-11**: When the ticket moves to On Hold (by someone other than a team lead on the timer), the timer pauses and keeps the remaining time; when the ticket goes back to Escalated it resumes and the due time moves out by the paused span, counted on the timer's clock. If the resume lands after the reminder point, the reminder is skipped. A resume to any status other than Escalated stops the timer with `status_change`. Acknowledging while paused stops it for good.
- **AC-12**: When the ticket leaves Escalated for any other status (resolved, closed, de escalated, cancelled), the timer stops with reason `status_change` and never steps up.
- **AC-13**: Every scheduler run checks all running timers (not only due ones). If every employee in `team_lead_ids` is inactive (`employees.is_active = 0`) or no longer exists, the ticket steps up right away with reason `team_lead_inactive`.
- **AC-14**: The countdown ("Auto escalates to Branch Admin in 2h 10m", or "Paused while On Hold") shows on the team lead ticket detail, the manager escalated tickets list, the CS ticket detail, and the branch admin views. After step up or stop, it shows the outcome instead.
- **AC-15**: At most one running or paused timer exists per ticket. A ticket escalated again later gets a new timer.
- **AC-16**: The scheduler never steps up or reminds twice for the same timer, even when two runs overlap.
- **AC-17**: Switching step up off (system wide, or for a branch) stops every running or paused timer in that scope on the next scheduler run with reason `disabled`, and no new timers start. This is the rollback brake.
- **AC-18**: Before reminding or stepping up, the scheduler checks again that the ticket is still Escalated and has not already reached `branch_admin` level; if not, it stops the timer with `status_change` instead. This protects against any status path that skipped a hook.
- **AC-19**: Customers never receive timer data, in API payloads or in `TicketChanged` broadcasts.

## Decision

**Chosen option**: Option 2: A dedicated timer table driven by the existing SLA alert scheduler, with config in configuration-service.

Each team lead escalation gets one row in a new `ticket_escalation_timers` table; the existing every minute `tickets:check-sla-alerts` run reminds and steps up due timers through the same plumbing the manual "Escalate to Branch Admin" button uses, and the windows live in a new `escalation_step_up` section in configuration-service, edited on a new SuperAdmin Escalation tab.

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`) · `api-testing` (`.claude/skills/api-testing/`)

## Feature design

**Data model sketch**:

`ticket_escalation_timers` (ticket-service, new)

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | bigint PK | no | |
| `open_ticket_id` | bigint | yes | equals `ticket_ID` while `running` or `paused`, set to null when final; UNIQUE index (MySQL allows many nulls), so a second open timer for the same ticket cannot be inserted |
| `ticket_ID` | FK `tickets.ticket_ID` | no | N:1, cascade on delete |
| `audit_log_id` | bigint | yes | the `escalated_to_managers` audit row that started it; no FK (audit rows stay non cascading) |
| `branch_id` | int | no | snapshot from `SLAService::ticketBranchId()` |
| `priority_ID` | int | no | snapshot at start |
| `team_lead_ids` | json | no | the ids from `EscalationChain::firstStep()` |
| `window_minutes` | int | no | snapshot of resolved config |
| `clock` | enum `wall`, `business` | no | snapshot |
| `reminder_percent` | tinyint | no | snapshot |
| `started_at` | datetime | no | |
| `due_at` | datetime | yes | null while paused |
| `reminder_at` | datetime | yes | null while paused or once sent |
| `paused_at` | datetime | yes | |
| `remaining_minutes` | int | yes | minutes left on the clock when paused |
| `reminder_sent_at` | datetime | yes | |
| `state` | enum `running`, `paused`, `stopped`, `stepped_up` | no | |
| `stop_reason` | varchar(32) | yes | `acknowledged`, `status_change`, `reassigned`, `manual_escalation`, `disabled` |
| `stopped_by` | bigint | yes | emp_id, null for system |
| `stopped_at` | datetime | yes | |
| `stepped_up_at` | datetime | yes | |
| `step_up_reason` | varchar(32) | yes | `window_elapsed`, `team_lead_inactive` |
| timestamps | | | |

Indexes: `(state, due_at)`, `(state, reminder_at)`, `(ticket_ID, state)`.

configuration-service section `escalation_step_up` (new key in the controller `$defaults`):

```json
{
  "enabled": true,
  "reminder_percent": 75,
  "priorities": {
    "<Critical priority_ID>": { "minutes": 60, "clock": "wall" },
    "<High priority_ID>": { "minutes": 240, "clock": "wall" },
    "<Medium priority_ID>": { "minutes": 480, "clock": "business" },
    "<Low priority_ID>": { "minutes": 1440, "clock": "business" }
  },
  "fallback": { "minutes": 480, "clock": "business" },
  "branches": {
    "<branch_id>": { "enabled": true, "priorities": { "<priority_ID>": { "minutes": 120, "clock": "wall" } } }
  }
}
```

Defaults are keyed by priority name in code (Critical, High, Medium, Low). The first time the section is read or saved and has no stored value, configuration-service resolves those names to ids from `ticket_priorities` and persists the id keyed map, so ids are never hardcoded and never recomputed. Reading `ticket_priorities` from configuration-service is allowed because all services share the `ticketing_system` database by design. A priority id with no entry (for example a priority added later) uses `fallback`; the Escalation tab lists every current priority and prefills missing rows from `fallback`. Keys for deleted priorities are dropped on the next save.

**State transitions** (timer):

```
             start (team_lead escalation)
                        |
                        v
   +--------------> running ----- due_at passed / leads inactive ----> stepped_up
   |                 |    |
   | back to         |    +---- lead acts / leaves Escalated -------> stopped
   | Escalated       |
   |                 v
   +------------- paused (On Hold) ---- leaves On Hold to non Escalated --> stopped
```

`stopped` and `stepped_up` are final.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/tickets/{ticketId}/escalation/acknowledge` (ticket-service) | POST | none | `{ state: "stopped", stop_reason: "acknowledged", stopped_at }` | bearer, `ticketing.employee`, emp on `team_lead_ids` | 403 not a lead on the timer, 404 ticket, 409 no running or paused timer |
| `/api/tickets/{ticketId}/escalation-timer` (ticket-service) | GET | none | `{ state, due_at, reminder_at, paused_at, remaining_minutes, window_minutes, clock, team_lead_ids, stop_reason, stepped_up_at, can_acknowledge, server_time }` for the latest timer, or `null` | bearer, staff only (`ticketing.employee`) | 403 customer, 404 ticket |
| Staff ticket list payloads built by `ManagerDashboardService`, `TicketDashboardService`, and the `TicketService` staff ticket list | GET (existing) | unchanged | add `escalation_timer: { state, due_at, paused_at, stop_reason, stepped_up_at }` (latest timer per ticket, `null` when none), plus top level `server_time` | unchanged | unchanged |
| `/api/ticket-configurations/escalation_step_up` (configuration-service) | GET | none | the section above | existing config read auth | none |
| `/api/ticket-configurations/escalation_step_up` (configuration-service) | PUT | the section above | saved section | superadmin (existing `checkAuthorized`) | 422 validation |
| `/api/ticket-configurations/escalation_step_up/reset` (configuration-service, existing reset route) | POST | none | defaults | superadmin | none |

Validation (configuration-service): `minutes` integer 15 to 10080 (one week); `clock` in `wall`, `business`; `reminder_percent` integer 50 to 95; branch keys must be existing branch ids; priority keys must be existing priority ids. Every save writes the existing config audit log and clears the shared cache key.

Realtime: every timer change (start, pause, resume, stop, reminder, step up) dispatches `TicketChanged` on Reverb with `escalation_timer` in the payload (staff channels only) and calls `TicketCacheService::clearTicketCaches()` (SCAN based) so open views and cached lists refresh.

Names used once everywhere: notification types `escalation_step_up_reminder` and `escalation_stepped_up` (both mandatory alerts, delivered on the channels set for `escalation_delegation`); audit timeline action types `escalation_timer_acknowledged`, `escalation_timer_stopped`, and `escalation_stepped_up` (actor type `system` shown as "System" in the timeline); the reason passed to `EscalationParticipants::record()` on automatic step up is "No team lead action within {window} ({priority}): escalated automatically to the branch admin." or "Team lead no longer active: escalated automatically to the branch admin.".

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| Start timer | `team_lead_ids` | `EscalationChain::firstStep()` ids when level is `team_lead` |
| Start timer | `audit_log_id` | return value of `EscalationParticipants::record()` (changed to return the inserted row id) |
| Start timer | `branch_id` | `SLAService::ticketBranchId($ticket)` |
| Start timer | `window_minutes`, `clock`, `reminder_percent` | resolved config: branch override entry, else system priority entry, else `fallback`; `reminder_percent` from the system section |
| Start timer | enabled check | branch override `enabled` if set, else system `enabled` |
| Start timer | `due_at` | `clock = wall`: `started_at + window_minutes`; `clock = business`: `SLAService::addBusinessHours(started_at, window_minutes)` (uses the global `business_hours` config) |
| Start timer | `reminder_at` | same clock rule with `floor(window_minutes * reminder_percent / 100)` |
| Pause | `remaining_minutes` | wall: minutes from now to `due_at`; business: business minutes from now to `due_at` (new `SLAService::businessMinutesBetween()`, the inverse of `addBusinessHours`, counted in the configured business timezone so DST is handled; time outside working hours counts as zero; when business hours are disabled it equals wall minutes) |
| Resume | new `due_at`, `reminder_at` | clock rule applied from resume time with `remaining_minutes` (reminder only if not yet sent and still ahead) |
| Countdown text | time left | `due_at - server_time`, then ticked by the browser clock from that offset; "Paused while On Hold" when `state = paused` |
| Latest timer per ticket | which row to show | highest `id` for that `ticket_ID`, loaded for a whole page of tickets in one `whereIn` query |
| Step up | branch admin ids | `EscalationChain::branchAdminIds($ticket)` |
| Step up notify | CS who escalated | `action_by_ID` of the timer's `audit_log_id` row when `actor_type` is employee; skipped for system (SLA breach) escalations |
| Step up notify | assigned employees | active `ticket_assignments` rows plus `tickets.assigned_to` |
| Lead inactive check | inactive | `employees.is_active = 0` for every id in `team_lead_ids` |
| `can_acknowledge` | bool | caller emp_id in `team_lead_ids` and state in `running`, `paused` |

**Key invariants**:
- At most one `running` or `paused` row per ticket; enforced by the UNIQUE `open_ticket_id` index. `start()` catches the duplicate key error and treats it as "already running".
- Reminder and step up claim the row with a conditional update (`UPDATE ... WHERE id = ? AND state = 'running' AND reminder_sent_at IS NULL` / `AND state = 'running'`); only the run whose update affects one row sends anything (AC-16).
- `stopped` and `stepped_up` are final; nothing writes to a final row again.
- Snapshot fields never change after start (AC-5).
- Step up reuses the same recording and notification code as the manual path: `EscalationChain::escalateToBranchAdmin()` is split so its body is a shared `stepUpToBranchAdmin()` callable with a system actor. Inside one DB transaction it records participants at `branch_admin` and finalizes the timer (`stopped` with `manual_escalation` for the manual caller, `stepped_up` for the scheduler). Notifications, broadcast, and cache clearing run after commit; delivery is at most once.
- All status driven timer changes go through one hook, `EscalationStepUpService::onStatusChanged($ticketId, $fromStatusId, $toStatusId, $actorId)`, called from `TicketStateMachine::applyTransition()` at its commit point next to the SLA pause and resume. Escalating (to status 5) stays in `TicketService::updateTicket()`, which starts the timer. Other direct `ticket_status_ID` writers (auto close job and the rest found by a grep) either route through the hook or are covered by the AC-18 safety check.
- Assignment changes go through `onAssigneesChanged($ticketId, $actorId)`, called from every path that writes `ticket_assignments` or `tickets.assigned_to`.

**Security model**:
- Acknowledge: only a team lead on the timer (see Terms); checked server side. 403 otherwise.
- Timer data is staff only: customer routes and customer broadcast channels never carry it.
- Timer read: any staff member who can already read the ticket; no new data beyond who the team leads are, which the escalation preview already shows.
- Config write: superadmin only, through configuration-service `checkAuthorized`; audit logged.
- System step up runs as actor type `system`, same as the SLA breach escalation.
- No PII beyond names and emails already sent in escalation notifications.

**Configuration required**:
- No new env vars. New configuration-service section `escalation_step_up` with the defaults above.

**Critical test scenarios**:
- Happy path: CS escalates a High ticket with a team lead; timer is `running` with `due_at = +240m`; travel to 75 percent, one reminder sent; travel past due, ticket steps up once, branch admin, leads, CS, assignees notified, verifies **AC-1**, **AC-6**, **AC-7**, **AC-8**
- No team lead: first step is branch admin, no timer row, verifies **AC-1**
- Acknowledge by a lead stops the timer; a second scheduler run does nothing; a non lead gets 403, verifies **AC-9**
- Lead changes status or reassigns, timer `stopped`; a chat message from the lead leaves it `running`, verifies **AC-10**
- On Hold pause then resume with business clock across a weekend moves `due_at` by business time only, verifies **AC-11**
- Resolved while escalated, timer `stopped` with `status_change`, verifies **AC-12**
- All leads deactivated, next run steps up with `team_lead_inactive`, verifies **AC-13**
- Branch override wins; missing priority in override falls back to system; config change does not move a running timer, verifies **AC-4**, **AC-5**
- Two overlapping scheduler runs produce one reminder and one step up; two concurrent escalations create one timer, verifies **AC-15**, **AC-16**
- Switch off with running timers: next run stops them with `disabled`, verifies **AC-17**
- Ticket status changed by a path with no hook: scheduler stops the timer instead of stepping up, verifies **AC-18**
- Customer token gets 403 on the timer endpoint and no `escalation_timer` in its payloads, verifies **AC-19**
- Round trip: `addBusinessHours(t, businessMinutesBetween(t, due)) == due` across evening, weekend, and DST change, verifies **AC-11**
- Second escalation after a stopped timer creates a new row; starting while one is open does not create a duplicate, verifies **AC-15**
- configuration-service validation rejects 0 minutes, unknown clock, unknown branch, verifies **AC-3**
- Frontend: Escalation tab renders defaults, saves, adds a branch override; countdown chip renders running, paused, stepped up states on all four views, verifies **AC-3**, **AC-4**, **AC-14**

## Build plan

Build approach: none recorded in `AGENTS.md` or the scope, so this assumes Tracer Bullet (one thin end to end thread first, then thicken).

**Slice 1: thin thread, manual CS escalation to automatic step up**
1. Migration `create_ticket_escalation_timers_table` with the columns and indexes above, satisfies **AC-1**, **AC-15**
2. configuration-service: add `escalation_step_up` to `$defaults` (priority names resolved to ids on read), GET and PUT validation, reset, audit log, cache clear, satisfies **AC-2**, **AC-3**
3. ticket-service: `TicketConfigurationService::getEscalationStepUpConfig()` with Redis cache and code defaults when configuration-service is down, satisfies **AC-2**
4. `EscalationStepUpService` with `resolveWindow()`, `start()`, `stop()`, `pause()`, `resume()`, `processDue()`, `onStatusChanged()`, `onAssigneesChanged()`; add `SLAService::businessMinutesBetween()`; make `EscalationParticipants::record()` return the row id, satisfies **AC-1**, **AC-5**, **AC-15**, **AC-16**
5. Split `EscalationChain::escalateToBranchAdmin()` into the permission check plus a shared `stepUpToBranchAdmin($ticket, $actorId, $actorType, $reason)`, satisfies **AC-7**
6. Call `start()` from `TicketService::updateTicket()` right after the `team_lead` escalation is recorded, satisfies **AC-1**
7. Call `processDue()` from `CheckSlaAlertsCommand` after the SLA alerts (inside the existing maintenance skip and retry), including the disabled sweep and the AC-18 recheck, satisfies **AC-7**, **AC-16**, **AC-17**, **AC-18**
8. Step up notifications to branch admin (in app and email), leads, escalating CS, assignees, plus the timeline entry in `AuditTimelineService`, satisfies **AC-8**

**Slice 2: team lead controls and reminder**
9. Reminder in `processDue()` with the conditional claim, satisfies **AC-6**, **AC-16**
10. `POST /tickets/{id}/escalation/acknowledge` and `GET /tickets/{id}/escalation-timer` in `EscalationController`, routes in `routes/api.php`, satisfies **AC-9**
11. Hook `onStatusChanged()` into `TicketStateMachine::applyTransition()`; hook `onAssigneesChanged()` into every assignment writer; stop on manual escalate to branch admin inside the shared transaction, satisfies **AC-10**
12. Pause on status 11, resume when back to Escalated, stop on any other exit, satisfies **AC-11**, **AC-12**
13. Inactive lead check over all running timers in `processDue()`, satisfies **AC-13**
14. Start a timer from `SLAService::dispatchSlaBreachAlert()` when its escalation is at `team_lead` level, satisfies **AC-1**

**Slice 3: UI**
15. Shared `EscalationCountdown` component (Lucide icons, skeleton while loading, Title Case badge text) and `ticketService.js` calls, satisfies **AC-14**
16. Team lead ticket detail (`ServiceManagerTickets.jsx` and the IT and CS manager equivalents): countdown plus Acknowledge button beside `EscalateToBranchAdminDialog`, satisfies **AC-9**, **AC-14**
17. Countdown chip in the manager escalated list, CS ticket detail, and branch admin views; add `escalation_timer` to the payloads named in the API surface with one batched query, satisfies **AC-14**, **AC-19**
18. `TicketChanged` payload carries `escalation_timer` on staff channels only; views refresh on it in both frontend modes, satisfies **AC-14**, **AC-19**
19. SuperAdmin: rename group to "SLA & Escalation", add `TAB_ESCALATION` sub tab with the system table (enabled, reminder percent, per priority minutes and clock) and the branch override list, using the existing config read and save helpers, satisfies **AC-3**, **AC-4**

**Slice 4: tests**
20. Feature tests for every critical scenario above in ticket-service and configuration-service; Vitest for the Escalation tab and countdown states, satisfies all ACs

## Consequences

**Positive**:
- An escalation always moves forward; a stalled team lead can no longer bury it.
- Team leads get a fair warning and a one click way to take ownership, which also leaves a clear audit trail.
- The SuperAdmin "Escalation" screen finally drives real behaviour, unlike the display only escalation rules list.

**Negative / tradeoffs**:
- Branch admins will receive more escalations, especially right after launch since it ships switched on.
- One more table and one more scheduled job path to maintain; `updateTicket()` gains more hook calls (kept thin by putting logic in `EscalationStepUpService`).
- Business clock pause and resume needs a new inverse calculation (`businessMinutesBetween`), which is easy to get subtly wrong around timezones and weekends.
- A system maintenance window does not extend running timers; timers that came due during it fire on the first run after maintenance ends.

**Neutral**:
- Existing escalations open at deploy time get no timer (see Migration plan).
- The old display only `escalation_rules` list stays as it is; it is not wired to this feature.

## Migration plan

**Strategy**: no data migration; forward only.
**Phases**:
1. Deploy the migration and code. Only escalations made after deploy get timers, so no ticket jumps to a branch admin the moment this ships.
**Rollback**: set `enabled: false` in the Escalation tab; the next scheduler run stops all open timers (AC-17), no deploy needed. A code revert plus dropping the table removes it fully.
**Risks**: a wrong default window would flood branch admins; the switch above is the brake.

## Follow-up

- [ ] Decide later whether to retire or wire up the display only SuperAdmin `escalation_rules` list so there is one source of escalation rules.
- [ ] No scope row covers this feature; consider enrolling it with `/scope`.
- [ ] Already failing before this work: three tests in `SlaBreachAlertMonitoringTest` fail against `ticketing_system_test` because leftover `TKT-1001/1003/1004` rows clash with fixed fixture ticket numbers; the fixtures should use unique numbers.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
