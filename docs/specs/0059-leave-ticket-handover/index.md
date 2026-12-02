# 0059. Ticket handover when an employee goes on leave

**Date**: 2026-12-02
**Status**: In Progress

## Summary

When someone's leave is approved, their team lead (or branch admin) now sees the actual list of that person's open tickets and decides for each one: give it to a teammate, send it back to the department queue, or keep it with the person. If tickets are still left with the person when the leave starts, a scheduled job sends them to the department queue on its own, so no ticket sits with someone who is away. On top of that, team leads and branch admins who are on leave are skipped by department routing and by the escalation chain, and nobody can be given new work while on approved leave.

## Requirements

**User stories**:
- As a team lead or branch admin, I want to see exactly which tickets a person on leave holds and move each one, so that their customers are not left waiting.
- As a team lead or branch admin, I want tickets I forgot about to go back to the department queue on their own when the leave starts, so that nothing slips.
- As CS, I want routing and escalation to skip managers who are away, so that a ticket never waits on someone on leave.
- As an employee going on leave, I want to know which of my tickets were handed over, so that I know what changed while I was away.

**Terms used below**:
- **On leave**: the employee has an `employee_leave_requests` row with status `approved` whose `start_date` and `end_date` cover today, in the business timezone (`BusinessHoursCalculator` config, fallback `Asia/Manila`). This is the existing `EmployeeLeaveService::activeLeavesByEmpIds()` rule.
- **Leaver**: the employee the leave request belongs to.
- **Open ticket of the leaver**: a ticket where the leaver has an active `ticket_assignments` row (assignment status not `closed`, `reassigned`, `declined`, `rejected`) and the ticket status is not Resolved, Closed or Cancelled. This is the same rule as today's `openTicketCountsByEmployee()`, so the count and the list always match. It includes Pending Assignment, In Progress, Escalated, On Hold, and the leaver's own pending department queue rows (spec 0051).
- **Handover window**: from the moment the leave is `approved` until the end of its `end_date`.
- **Available manager**: an active department manager (as `DepartmentManagerResolver` picks them) who is not on leave.
- **Working co-assignee**: another employee on the ticket with an accepted (not pending) active assignment row who is not on leave. Pending rows, including 0051 pending manager queue rows, and people on leave do not count.
- **Heir**: the working co-assignee with the earliest accepted assignment row.
- **Handover actors** for a leaver: staff leave → the leaver's department managers (same branch), the branch admin of the leaver's branch, any superadmin. Team lead (department manager) leave → the branch admin of their branch, any superadmin. Branch admin leave → any superadmin. "Same department" and "same branch" use the existing `DepartmentManagerResolver` matching (`branch_id` first, else the normalized branch name; department by normalized name). Superadmin uses the existing `TicketingAccessService::isSuperAdmin()`.

**Acceptance criteria**:

*Seeing the tickets*
- **AC-1**: On the Leave Approvals page, a leave request with one or more open tickets can be expanded to show the handover panel: ticket reference, title, status, priority, SLA label, other active assignees, and the current handover decision for that ticket (none yet, `kept`, or what was done).
- **AC-2**: On a `pending` request the panel is read only (the approver can see the load before deciding). Actions are enabled only inside the handover window. After `end_date`, or on a `rejected` or `cancelled` request, the panel is read only.
- **AC-3**: Handover actors see the leave in Leave Approvals even when they are not its approver tier (for example a branch admin sees a staff member's leave approved by the team lead). They can hand over its tickets but can approve or reject only per the existing approver rules.
- **AC-4**: An approved leave that still has open tickets with no handover decision shows an "Action needed" badge on its row. After approving a leave with open tickets, the panel opens automatically. The page refetches the list and any open panel when the browser window regains focus, so moves made by the safety net show up without a reload.

*Handover actions*
- **AC-5**: Per ticket the actor can choose **Reassign**, **Return to department queue**, or **Keep with employee**. For an Escalated ticket, "Return to department queue" is replaced by **Drop from escalation** (AC-10). The actor sets several rows and saves once. Each ticket runs in its own transaction and succeeds or fails on its own, and the panel shows the result per row. A batch that lists the same ticket twice gets 422 `DUPLICATE_ITEM` on the second item.
- **AC-6**: **Reassign** picks one or more eligible employees from the existing assignable employees picker (category track eligibility and override reason rules unchanged). The leaver's assignment row closes as `reassigned`, the new people get pending assignment rows and the usual assignment notification. A department manager actor may pick only people of their own department. A branch admin actor may pick anyone in their branch. If the ticket has a working co-assignee, only the leaver's row closes and the new rows are added. Status is unchanged, and if the leaver was `assigned_to` or `in_progress_owner`, that passes to the heir (AC-12). Without a working co-assignee: an In Progress or Pending Assignment ticket becomes Pending Assignment, an On Hold ticket stays On Hold with resume landing in Pending Assignment, and an Escalated ticket stays Escalated.
- **AC-7**: **Return to department queue** on a Pending Assignment or In Progress ticket routes it, as in spec 0051 AC-4, to the target department: the ticket's `assigned_department_id` if set, else the leaver's department. The ticket becomes Pending Assignment, every available manager of that department gets a pending row and the existing routing notification, and the leaver's row closes. Actor is the handover actor.
- **AC-8**: If the target department is not routable (not accepting tickets, or no available manager), Return to department queue on a Pending Assignment or In Progress ticket sends it back to CS instead: Open, `assigned_to` and `assigned_department_id` cleared, the leaver's row closed, CS notified. This is the same end state as `returnOrphanedRoutes()`. The handover row records `returned_to_cs`.
- **AC-9**: **Return to department queue** on an On Hold ticket keeps it On Hold (SLA stays paused), closes the leaver's row, sets `assigned_department_id`, creates pending rows for the available managers, and sets `held_from_status_ID` to Pending Assignment. The ticket shows in the Department queue tab with an "On Hold" tag. A manager can Accept it (they become the owner, it stays On Hold, and resume lands in In Progress) or Assign members (it stays On Hold, and resume lands in Pending Assignment). `hold_reason` is preserved either way. For **any** On Hold item in the department queue, whatever put it there, a manager's Return to CS is refused with 409 `TICKET_ON_HOLD`. If no available manager exists, it stays On Hold, unassigned, with `assigned_department_id` cleared, and CS is notified (recorded as `returned_to_cs`).
- **AC-10**: **Drop from escalation** on an Escalated ticket closes only the leaver's row, recorded as `escalation_dropped` whether or not co-assignees remain. The ticket stays Escalated with whoever holds the escalation, and its escalation level and step up timer (spec 0058) are untouched (this action does not count as a team lead reassign under 0058 AC-10). The holders of the escalation, resolved through `EscalationParticipants` (leave aware, AC-21), get a bell notification that the assignee went on leave.
- **AC-11**: **Keep with employee** records a `kept` decision. Nothing on the ticket changes. A kept ticket can later be switched to Reassign or Return to department queue inside the handover window.
- **AC-12**: If a non Escalated ticket has a working co-assignee, Return to department queue and the safety net do not requeue it. They close only the leaver's row (`co_assignee_dropped`). If the leaver was `assigned_to` or `in_progress_owner`, that passes to the heir and the status is unchanged (an In Progress ticket stays In Progress). A ticket whose only other assignees are pending or on leave is handled as having no co-assignee.
- **AC-13**: Every handover action writes one `leave_ticket_handovers` row (unique per leave and ticket; a later action replaces a `kept` row) and one `ticket_audit_logs` row with `is_internal = 1` and action type `leave_handover`. The staff timeline shows "Handed over while <leaver> is on leave: <what happened> by <actor or System>". The customer timeline, customer API and `TicketChanged` broadcasts to customers never show it.

*Safety net*
- **AC-14**: A scheduled employee-service command runs every 5 minutes. On every run, for each active leave (status `approved`, `start_date` on or before today, `end_date` on or after today), it handles every open ticket of the leaver that has no `leave_ticket_handovers` row for that leave, using the same rules as AC-7 to AC-10 and AC-12 with actor `system`. Escalated tickets get Drop from escalation. This also sweeps tickets that reach the leaver mid-leave through paths AC-24 does not cover (customer reopen, automatic assignment). After the first complete sweep of a leave it sets `handover_processed_at`, which marks "first sweep done" (used by the badge and the Profile). A leave approved on or after its start date is picked up on the next run, with no grace period.
- **AC-15**: An approved leave whose `end_date` is already past when the job first sees it gets `handover_processed_at` set with no ticket moves.
- **AC-16**: The job never applies two actions to the same ticket for the same leave, even when it overlaps a manual save or another run. Each ticket is handled in its own transaction that locks the leave row first, then the ticket row, rechecks that the ticket is still an open ticket of the leaver with no handover row, and skips it otherwise. Manual saves take the same locks in the same order (leave, then tickets in ascending `ticket_ID`). `handover_processed_at` is set only after every ticket of that sweep succeeded, so a crashed run simply retries. The schedule uses `withoutOverlapping(10)` (10 minute lock expiry).
- **AC-17**: The leaver's own pending department queue rows (tickets routed to their department that nobody has acted on) close when the safety net runs, recorded as `co_assignee_dropped`. When a run closed at least one such row or moved any ticket, the job calls `returnOrphanedRoutes()` at its end. Any ticket left with no available manager goes back to CS, and its handover row is updated to `returned_to_cs`. Runs that changed nothing skip that scan.

*Notifications*
- **AC-18**: New assignees and queue managers get the existing assignment and routing notifications (bell and email). The leaver gets one bell notification per save or job run, only when at least one ticket actually moved (not for Keep only, and not when every item failed): "<N> of your tickets were handed over while you are on leave". CS users of the ticket's branch get one bell notification for each ticket the safety net moved or returned, linking to that ticket. The customer gets nothing new.
- **AC-19**: On the leaver's Profile, each leave in the Leave Requests card shows the tickets moved for it (reference, what happened, to whom). Kept tickets are not listed. Tickets do not return to the leaver when the leave ends.

*Managers on leave in routing and escalation*
- **AC-20**: Department routing counts only available managers. A department whose managers are all on leave shows as disabled in the CS assign modal with the note "All managers on leave" (distinct from "No active manager"), and a route to it is refused with 422 `DEPARTMENT_MANAGERS_ON_LEAVE` (a no manager department keeps `DEPARTMENT_HAS_NO_MANAGER`). Managers on leave get no new pending queue rows.
- **AC-21**: The escalation chain (ticket-service) skips team leads on leave at every level of the `teamLeadIds()` fallback (assignee department managers, then the routed or ticket department's leads, then the branch's ticketing leads), so a fallback never adds someone on leave back in. `EscalationParticipants::managersFor()` and `teamLeadIdsFor()` apply the same filter. If every team lead for the ticket is on leave, the first step is the branch admin (the existing `firstStep()` fallback).
- **AC-22**: Branch admins on leave are left out of `branchAdminIds()`, and therefore of `ticketIdsWithoutBranchAdmin()`, `firstStep()`, `preview()`, `escalateToBranchAdmin()`, `stepUpToBranchAdmin()` and `EscalationStepUpService::start()`. When every branch admin of the branch is on leave, the branch is treated exactly as a branch with no branch admin: escalation stays with the team lead, and the escalation preview returns `has_branch_admin: false` with `branch_admin_on_leave: true` so the UI says "Branch admin on leave". `FeedbackNotificationService` keeps notifying branch admins on leave (an informational notice they read on return), through a flag on `branchAdminIds()`.
- **AC-23**: A running or paused step up timer whose team leads are all inactive or on leave steps up on the next scheduler run with the new reason `team_lead_on_leave` (inactive alone keeps `team_lead_inactive`). Where no branch admin is available, it behaves as the step up service already does for a branch with no branch admin. A step up is final: nothing reverts when the team lead returns.

*Hard block on new work*
- **AC-24**: The server refuses to give new work to someone on leave with 422 `EMPLOYEE_ON_LEAVE` and a message naming the leave dates: CS assign (`POST /tickets/{id}/assign`), department delegate (`POST /tickets/{id}/department-delegate`), approving a reassignment request onto them, manager scope reassign, and handover Reassign. Accepting a pending row they already hold, and Keep with employee, are not blocked. Someone whose leave starts in the future can still be assigned. A reassignment request that was already pending onto someone who is now on leave stays pending: approving it returns the 422, and the requester can cancel it and ask again.

*Authorization and errors*
- **AC-25**: Only handover actors may read or act on a leave's handover panel. Others get 403. Acting outside the handover window returns 409 `HANDOVER_WINDOW_CLOSED`. A ticket that is no longer an open ticket of the leaver (someone else already moved it, or it was resolved) returns a per item 409 `NOT_LEAVERS_TICKET` and nothing changes for that item.

## Decision

**Chosen option**: Option 2: A handover panel on Leave Approvals backed by a `leave_ticket_handovers` table in employee-service, plus a safety net job, plus leave aware manager lookups in routing and escalation.

Approvers hand over tickets explicitly through a batch endpoint on the leave request, a 5 minute employee-service job requeues whatever is left when the leave starts, and both services' manager lookups (department routing, escalation chain, step up) leave out anyone on approved leave.

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`) · `api-testing` (`.claude/skills/api-testing/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

**Data model sketch** (employee-service migration; shared `ticketing_system` database):

`leave_ticket_handovers` (new)

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | bigint PK | no | |
| `leave_request_id` | bigint FK → `employee_leave_requests.id` | no | `restrictOnDelete` (leaves are cancelled, never deleted) |
| `ticket_ID` | int FK → `tickets.ticket_ID` | no | no cascade |
| `from_emp_id` | int | no | the leaver |
| `action` | enum `reassigned`, `queued`, `kept`, `co_assignee_dropped`, `escalation_dropped`, `returned_to_cs` | no | |
| `to_emp_ids` | json | yes | set for `reassigned` |
| `department_id` | int | yes | set for `queued` |
| `actor_type` | enum `user`, `system` | no | `system` = safety net |
| `actor_emp_id` | int | yes | null for system |
| `note` | varchar(500) | yes | override reason for Reassign |
| `created_at`, `updated_at` | timestamp | | |

Unique (`leave_request_id`, `ticket_ID`). Index (`from_emp_id`). A row may be updated only while its `action` is `kept`; any other action is final for that leave and ticket. Full history lives in `ticket_audit_logs`.

`employee_leave_requests` (existing): add `handover_processed_at` timestamp, nullable.

Relationships: `employee_leave_requests` 1:N `leave_ticket_handovers`; `tickets` 1:N `leave_ticket_handovers` (one per leave).

**State transitions** (ticket, by handover action and current status):

| Current status | Reassign | Return to department queue | Drop from escalation | Keep |
|---|---|---|---|---|
| Pending Assignment | stays Pending Assignment, new pending rows | Pending Assignment, manager rows (or Open via return to CS) | n/a | no change |
| In Progress | Pending Assignment | Pending Assignment, manager rows (or Open via return to CS) | n/a | no change |
| On Hold | stays On Hold, `held_from_status_ID` = Pending Assignment | stays On Hold, manager rows, `held_from_status_ID` = Pending Assignment (or unassigned On Hold, CS notified) | n/a | no change |
| Escalated | stays Escalated, new assignee added | n/a | stays Escalated, leaver row closed | no change |
| any non Escalated, with a working co-assignee | leaver row closed, new rows added, status unchanged, heir owns | leaver row closed only (`co_assignee_dropped`), heir owns | n/a | no change |

In Progress → Pending Assignment is the existing `In Progress (Employee-owned)` → `Assigned` transition. The On Hold paths do not run a state machine transition. They change assignment rows and `held_from_status_ID` only, which is why they live in a dedicated method and not in the generic route path.

**API surface** (employee-service, behind the existing employee auth group; identity from the verified token):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/leave-requests/{id}/handover` | GET | path `id` | `leave` (id, status, dates, `handover_processed_at`), `can_act`, `tickets[]`: `ticket_id`, `ticket_ref`, `title`, `status`, `priority`, `sla_label`, `other_assignees[]`, `department_target` (name, `routable`, reason), `allowed_actions[]`, `decision` (action, to, actor, at) or null | handover actor | 403, 404 |
| `/leave-requests/{id}/handover` | POST | `items[]` (1 to 100, one transaction per item, duplicate ticket → per item 422 `DUPLICATE_ITEM`): `ticket_id` int (req), `action` in `reassign`, `queue`, `keep`, `drop_escalation` (req), `employee_ids` int[] (req for `reassign`), `override_reason` string 10 to 500 (when eligibility requires it) | `results[]`: `ticket_id`, `ok`, `action_recorded`, `code`, `message`; `remaining_count` | handover actor | 403, 404, 409 `HANDOVER_WINDOW_CLOSED`; per item 409 `NOT_LEAVERS_TICKET`, 422 `ACTION_NOT_ALLOWED`, 422 `EMPLOYEE_ON_LEAVE`, 422 eligibility codes, 403 `OUT_OF_SCOPE` |
| `/leave-requests` (existing) | GET | `status` | each request also returns `handover_pending_count` (open tickets with no decision) and `can_handover` | existing + handover actors | |
| `/employee/leave-requests` (existing) | GET | | each request also returns `handovers[]` (ticket ref, action, to names, at) | own | |
| `/assignable-departments` (existing) | GET | | `disabled_reason`: `no_active_manager` or `all_managers_on_leave` | existing | |
| `/tickets/{id}/assign-department` (existing) | POST | unchanged | unchanged | unchanged | new 422 `DEPARTMENT_MANAGERS_ON_LEAVE` |
| `/tickets/{id}/department-return` (existing 0051 return) | POST | unchanged | unchanged | unchanged | new 409 `TICKET_ON_HOLD` for an On Hold queue item |
| `/tickets/{id}/assign`, `/tickets/{id}/department-delegate`, `/tickets/{id}/reassign-respond` (existing) | POST | unchanged | unchanged | unchanged | new 422 `EMPLOYEE_ON_LEAVE` |
| ticket-service escalation preview (existing) | GET | unchanged | adds `branch_admin_on_leave` bool; team leads on leave left out | unchanged | |

New artisan command (employee-service): `leaves:process-handovers`, scheduled `everyFiveMinutes()->withoutOverlapping(10)` in `app/Console/Kernel.php`.

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| GET handover | ticket list | `ticket_assignments` + `tickets` + `ticket_statuses`, open ticket rule (same query as `openTicketCountsByEmployee()`) |
| GET handover | SLA label | the same `slaLabel($ticket->created_at, $ticket)` helper `DepartmentRoutingService::queue()` uses (`$this->assignments->slaLabel`) |
| GET handover | priority | `tickets` priority joined to its name, as the department queue does |
| GET handover | other assignees | active `ticket_assignments` rows on the ticket excluding the leaver, joined to `employees`, each flagged `accepted` and `on_leave` |
| GET / POST | working co-assignee, heir | accepted active rows of others not on leave; heir = earliest accepted row (`ticket_assignments` accept timestamp, then `id`) |
| Safety net, CS bell | CS recipients | active CS employees of the ticket's branch (`DepartmentManagerResolver::ticketBranchId()` for the ticket's branch) |
| GET handover | `department_target` | `tickets.assigned_department_id`, else `departments` row matching the leaver's `employees.department`; `routable` = `accepts_tickets` and available manager count > 0 |
| GET handover | `allowed_actions` | derived from ticket status + other assignees (state table above) |
| GET handover | `decision` | `leave_ticket_handovers` row for (leave, ticket) |
| GET / POST | `can_act`, handover window | `employee_leave_requests.status`, `end_date`, today in business timezone |
| POST | actor identity and scope | verified token → `employees` row; branch from `branch_id`; department from `department` |
| POST reassign | eligibility | existing `EmployeeDirectoryController::checkEligibility()` with the ticket's category track |
| POST queue | target managers | `DepartmentManagerResolver::managersFor()` (now leave aware) in the ticket's branch |
| Safety net | "today" | business timezone from `BusinessHoursCalculator` config, fallback `Asia/Manila` |
| Safety net | which leaves | `status = approved`, `start_date <= today`, `end_date >= today` (every run); `handover_processed_at IS NULL` only decides whether to set the marker; past leaves with a null marker get it set (AC-15) |
| Leave Approvals badge | `handover_pending_count` | open tickets of the leaver minus those with a `leave_ticket_handovers` row, for approved leaves inside the window |
| Profile | moved tickets | `leave_ticket_handovers` for the leave where `action != kept`, joined to `tickets` and `employees` for names |
| Escalation chain (ticket-service) | who is on leave | read only query on `employee_leave_requests` (same rule as `activeLeavesByEmpIds()`), via a new `ActiveLeaveLookup` class in ticket-service |
| Error message | leave dates in `EMPLOYEE_ON_LEAVE` | `activeLeavesByEmpIds()` result (`start_date`, `end_date`) |

**Key invariants**:
- One `leave_ticket_handovers` row per (leave, ticket). Only a `kept` row may change.
- A handover never touches a ticket that is not an open ticket of the leaver at the moment of the action (checked after locking the ticket row).
- Nobody on leave receives a new assignment row through any staff path (AC-24), and no manager on leave receives a new department queue row (AC-20).
- The safety net never moves a `kept` ticket and never applies a second action to a ticket that already has a handover row for that leave.
- Lock order everywhere: leave row, then ticket rows in ascending `ticket_ID`. One transaction per ticket.
- ticket-service reads `employee_leave_requests` read only, and never writes it. This is an approved read only exception, enforced by a guard test in ticket-service (same style as the analytics-service read only guard).
- No cache holds a manager, team lead, or branch admin list across the midnight leave boundary in the business timezone. Any such cache either is not used for these lookups or includes today's date in its key.
- Handover never de-escalates a ticket and never changes its escalation level.
- Every ticket write clears caches with the existing `SCAN` based `clearTicketCaches` and dispatches `TicketChanged` after commit.

**Security model**:
- Handover read and write: handover actors only (definition above). Scope is enforced on the server from the verified token, never from the request body.
- Reassign targets: a department manager actor is limited to their own department, and a branch admin actor to their branch. Superadmin is unrestricted.
- Approve or reject stays with the existing approver tier rules. AC-3 widens visibility, not approval.
- Customers see none of this: `leave_handover` audit rows are `is_internal = 1`, and the customer timeline filter also drops `action_type = leave_handover`.
- No PII beyond what Leave Approvals already shows. The leave reason is not added to ticket timelines.

**Configuration required**: none (schedule interval is fixed in `Kernel.php`; timezone reuses the business hours config).

**Critical test scenarios**:
- Happy path: approve a staff leave with 3 open tickets, reassign one, queue one, keep one; the panel shows all three decisions, the timeline rows exist, the leaver gets one summary bell. Verifies **AC-1**, **AC-5**, **AC-6**, **AC-7**, **AC-11**, **AC-13**, **AC-18**.
- Safety net: leave starts today with 2 untouched tickets and 1 kept; after the job the 2 are queued, the kept one is unchanged, and `handover_processed_at` is set; a second run changes nothing. Verifies **AC-14**, **AC-16**.
- Late ticket: a customer reopens a ticket onto the leaver mid-leave; the next run queues it. Verifies **AC-14**.
- Crash mid-sweep: the first of two tickets commits, then the run fails; the marker stays null, and the next run handles only the second ticket. Verifies **AC-16**.
- Co-assignee on leave or pending only: the ticket is requeued, not dropped. Verifies **AC-12**.
- Duplicate ticket in one batch: the second item gets `DUPLICATE_ITEM`, and the first applies. Verifies **AC-5**.
- Leaver bell: a save with only Keep items sends no bell. Verifies **AC-18**.
- Same day sick leave approved after start: picked up on the next run. Verifies **AC-14**.
- Leave already ended when first seen: no moves, marker set. Verifies **AC-15**.
- On Hold ticket queued: stays On Hold, SLA paused, appears in the queue tagged On Hold; Accept keeps On Hold with resume to In Progress; Return to CS returns 409. Verifies **AC-9**.
- Escalated ticket: Drop from escalation leaves it Escalated at the same level, and a running step up timer keeps running. Verifies **AC-10**.
- Co assignee: ticket with two assignees; queue closes only the leaver's row and passes ownership. Verifies **AC-12**.
- Department with every manager on leave: queue falls back to return to CS; the CS modal shows "All managers on leave"; a direct route returns `DEPARTMENT_MANAGERS_ON_LEAVE`. Verifies **AC-8**, **AC-20**.
- Escalation with the only team lead on leave goes to the branch admin; with every branch admin on leave it stays at team lead, and the preview says on leave. Verifies **AC-21**, **AC-22**.
- Step up timer whose leads all go on leave steps up with `team_lead_on_leave`. Verifies **AC-23**.
- CS assigns a ticket to someone on leave via the API: 422 `EMPLOYEE_ON_LEAVE`. Verifies **AC-24**.
- Race: the approver queues a ticket while the safety net runs; exactly one action applies, and the other gets `NOT_LEAVERS_TICKET` or skips. Verifies **AC-16**, **AC-25**.
- Auth: a team lead of another department, a CS user, and the leaver get 403 on GET and POST; a team lead cannot hand over a fellow team lead's tickets. Verifies **AC-25**, **AC-3**.
- Window: POST on a pending, rejected, or ended leave returns 409 `HANDOVER_WINDOW_CLOSED`. Verifies **AC-2**, **AC-25**.
- Customer: customer timeline and ticket API show no handover data. Verifies **AC-13**.

## Build plan

Ordered as end to end slices (Tracer Bullet; no build approach is recorded, so this is the assumed default). Slice 1 proves the whole path for one action before the rest is added.

1. Migration (employee-service): create `leave_ticket_handovers` and add `employee_leave_requests.handover_processed_at`; `LeaveTicketHandover` model. Satisfies **AC-13**, **AC-14**.
2. `LeaveHandoverService` (employee-service, `app/Services/`): handover actor resolution (resolver branch and department matching, `isSuperAdmin()`), handover window check, open ticket listing with working co-assignee and heir resolution, `allowed_actions` derivation; `GET /leave-requests/{id}/handover` in a thin `LeaveHandoverController`. Satisfies **AC-1**, **AC-2**, **AC-25**.
3. Return to department queue for Pending Assignment and In Progress tickets, reusing `DepartmentRoutingService` internals with a system or actor route, plus the return to CS fallback; `POST /leave-requests/{id}/handover` with one transaction per item, the lock order (leave, then tickets ascending), duplicate detection, and per item results; handover row + internal audit row; cache clear + `TicketChanged`. Satisfies **AC-5**, **AC-7**, **AC-8**, **AC-13**, **AC-16**.
4. Frontend slice: the expandable handover panel on `LeaveApprovals.jsx` (skeleton while loading, `Loader2` on Save, per row results), wired to GET and POST with Queue only. Satisfies **AC-1**, **AC-5**.
5. Remaining actions in `LeaveHandoverService`: Reassign (eligibility, scope, override reason, co-assignee case), Keep (and switching a kept row), Drop from escalation (no 0058 reassign hook), co-assignee drop with ownership passing to the heir. Panel gains the Reassign picker (existing assignable employees endpoint) and the other actions. Satisfies **AC-6**, **AC-10**, **AC-11**, **AC-12**.
6. On Hold queue path: a dedicated routing method that keeps On Hold and sets `held_from_status_ID`; Department queue lists On Hold items with a tag; `DepartmentRoutingService::claim()` and `delegate()` gain an On Hold branch (keep status and `hold_reason`, set `held_from_status_ID` to In Progress or Pending Assignment); `returnToCs()` refuses any On Hold item with 409 `TICKET_ON_HOLD`. Satisfies **AC-9**.
7. Leave aware lookups in employee-service: `DepartmentManagerResolver::managersFor()` and `managerCounts()` leave out managers on leave; `assignableDepartments()` returns `all_managers_on_leave`; `route()` returns 422 `DEPARTMENT_MANAGERS_ON_LEAVE`; CS assign modal shows the new note. Satisfies **AC-20**.
8. Hard block: one `assertNotOnLeave()` guard used by CS assign, department delegate, reassign respond, manager scope reassign, and handover Reassign. Satisfies **AC-24**.
9. Safety net: `leaves:process-handovers` command. Every run sweeps all active leaves: per ticket transaction with the shared lock order, skip tickets that already have a handover row, apply rules with actor `system`, set the marker only after a full successful sweep, set the marker on past leaves, call `returnOrphanedRoutes()` only when the run changed something, log counts per leave. Scheduled `everyFiveMinutes()->withoutOverlapping(10)`. Satisfies **AC-14**, **AC-15**, **AC-16**, **AC-17**.
10. Notifications: leaver summary bell only when something moved; CS bell (ticket's branch) for each safety net move; bell to the escalation holder on Drop from escalation. Satisfies **AC-10**, **AC-18**.
11. Leave Approvals list: `handover_pending_count` and `can_handover` on `GET /leave-requests`; handover actors see leaves outside their approver tier (read and handover only); "Action needed" badge; auto open after approval; refetch on window focus. Satisfies **AC-3**, **AC-4**.
12. Profile: `handovers[]` (moved only) on `GET /employee/leave-requests` and the list in `LeaveRequestsCard.jsx`. Satisfies **AC-19**.
13. ticket-service: `ActiveLeaveLookup` (read only) plus a guard test that ticket-service never writes `employee_leave_requests`. Leave filter in `EscalationChain::teamLeadIds()` (every fallback level), `teamLeadsForDepartment()`, `branchAdminIdsForBranch()`, `SLAService::resolveAssigneeDepartmentManagers()` / `resolveManagersForEmployees()`, and `EscalationParticipants::managersFor()` / `teamLeadIdsFor()`. Check every `branchAdminIds()` caller: `firstStep()`, `preview()` (adds `branch_admin_on_leave`), `ticketIdsWithoutBranchAdmin()` / `markNoBranchAdmin()`, `escalateToBranchAdmin()`, `stepUpToBranchAdmin()`, `EscalationStepUpService::start()`, and `FeedbackNotificationService` (keeps people on leave through an `includeOnLeave` flag). The frontend shows "Branch admin on leave". Audit any Redis cache of these lists for the midnight boundary. Satisfies **AC-21**, **AC-22**.
14. ticket-service step up: `allTeamLeadsInactive()` also counts on leave, with the new reason `team_lead_on_leave` and its stop or step up message. Satisfies **AC-23**.
15. Customer privacy: customer timeline filter drops `leave_handover`; tests that customer payloads carry no handover data. Satisfies **AC-13**.
16. Feature tests in employee-service and ticket-service for every critical test scenario above, plus frontend tests for the panel (`LeaveApprovals.test.jsx`, `LeaveRequestsCard.test.jsx`). Satisfies all ACs.

## Consequences

**Positive**:
- No ticket sits with someone on leave past the first 5 minutes of their leave, and the SLA is never silently burning on an absent person.
- The approver works from the real ticket list instead of a count, inside a page they already use.
- Routing, escalation and assignment all apply the same on leave rule, so the chain CS → team lead → branch admin no longer stalls on someone away.

**Negative / tradeoffs**:
- The safety net acts with no grace period. A same day sick leave approved at 9:00 moves the person's tickets to the department queue by about 9:05, even if the approver meant to reassign them by hand. The approver can still claim or delegate from the queue, but there is one extra hop.
- The On Hold queue path bypasses the state machine (it edits assignment rows and `held_from_status_ID` only). It is a second place that knows On Hold resume rules, so changes to resume logic must update it too.
- ticket-service now reads `employee_leave_requests` directly (shared DB, read only). That is a new cross service read that the ownership matrix does not yet list.
- Leave aware `DepartmentManagerResolver` also changes who gets leave approval notifications and the approver tier (`hasDepartmentApprover()`): if every team lead of a department is on leave, a new leave request from that department goes to the branch admin. This is the desired behaviour, but it is a side effect worth knowing.
- A branch whose branch admins are all on leave behaves like a branch with no branch admin, so escalations wait at team lead level until someone returns.

**Neutral**:
- Tickets never return to the leaver automatically. Their Profile shows what moved.
- Cancelling an approved leave after tickets moved does not restore them.
- The sweep runs on every 5 minute tick for every active leave. That is cheap at this scale (a handful of active leaves, each with a small ticket count), and it guarantees late arriving tickets are caught.
- One new scheduled command in employee-service. No new env vars, services or infrastructure.

## Follow-up

- [ ] Add `employee_leave_requests` (read only by ticket-service, guarded by a test) to the table ownership matrix from spec 0026.
- [ ] Consider a "Team on leave" card on the team lead and branch admin dashboards if the Leave Approvals badge proves easy to miss (left out of this spec on purpose).
- [ ] No scope row tracks leave today; enroll this feature in `docs/scope/` if you want it tracked there.
