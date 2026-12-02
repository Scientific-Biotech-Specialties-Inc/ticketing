# 0059. Ticket handover when an employee goes on leave: rationale

## Context

Employees submit leave in employee-service (`EmployeeLeaveService`). Staff leave goes to their department manager (the team lead), team lead leave goes to the branch admin, and branch admin leave goes to a superadmin. Once a leave is approved and has started, the assignment picker marks the person `on_leave` and leaves them out of the eligible list. That is the only effect leave has on ticket work today.

The person's existing work does not move. The approver sees only a number ("employee has N active tickets that may need reassignment") on the Leave Approvals page, in the approval response, and in the decision notification. There is no list of the actual tickets and no link to them. The approver has to find each ticket and reassign it through the normal flows, and if they forget, the tickets stay with someone who is away while their SLA timers keep running. A leave approved weeks ahead gets no reminder when it actually starts.

Managers on leave are invisible to the system. `DepartmentManagerResolver` (department routing, spec 0051), `EscalationChain` and `SLAService` manager resolution (ticket-service), and the step up timer (spec 0058) never check leave. A team lead on leave still receives routed tickets and escalations, and a branch admin on leave is still the end of the chain. The only automatic recovery is `returnOrphanedRoutes()`, which fires after an employee directory sync and only when a department has no active manager at all. Leave never triggers it.

Forces: all services share the `ticketing_system` database (an intentional choice); ticket writes must clear caches with `SCAN` and broadcast `TicketChanged`; the ticket state machine does not allow any move out of On Hold except resume; escalation must not be undone by accident; and customers must never see internal staffing changes.

## Options considered

### Option 1: Fix in place, notification and deep links only

Keep the current model. Replace the count with a list of ticket links in the Leave Approvals row and in the approval notification, and send the approver a reminder on the leave start date. All moves happen through the existing ticket screens.

**Pros**:
- Smallest change; no new table, no job that moves tickets.
- No new ticket state paths to test.

**Cons**:
- Still depends on a human acting in time; a forgotten reminder leaves tickets with someone away.
- Does nothing for managers on leave in routing and escalation.
- No record of who decided what for the leave, and no way to say "keep this one".

### Option 2: Handover panel + handover table + safety net job + leave aware lookups (chosen)

A batch handover endpoint on the leave request and a panel in Leave Approvals, a `leave_ticket_handovers` table recording each decision (including Keep), a 5 minute job that requeues what is left when the leave starts, and leave aware manager lookups in both services.

**Pros**:
- Human judgment first, guaranteed coverage second.
- Keep becomes a real, stored decision that the job respects.
- One on leave rule applied to routing, escalation, step up and assignment.
- The handover history per leave powers the badge, the Profile list and audits.

**Cons**:
- One new table, one new scheduled command, and a dedicated On Hold path outside the state machine.
- A new read only cross service read (ticket-service reads leave rows).

### Option 3: Fully automatic on the start date

No panel. On the start date a job reassigns every open ticket, to the least loaded eligible teammate or to the department queue.

**Pros**:
- Zero manual effort; nothing can be forgotten.
- Simplest UI.

**Cons**:
- No per ticket judgment: a two day leave on a nearly finished ticket still causes a handover, and auto picking by workload ignores skills and customer history.
- The lead loses the chance to plan ahead for a leave approved weeks early.

## Rationale

The real failure today is not that reassignment is impossible, it is that nothing guarantees it happens. Option 1 keeps that failure: it makes the right action easier but still relies on a person remembering at the right moment, and leaves the routing and escalation gaps open. Option 3 closes the gap but throws away the lead's knowledge of which tickets need which person, which is exactly why 0051 put managers in charge of routing inside their department.

Option 2 combines both: the lead decides while they have context (from approval onward), and the safety net makes sure the decision is never "nothing". Returning leftovers to the department queue, rather than auto picking a person, keeps a human in the loop while still taking the ticket off the absent person immediately. No grace period is needed because the queue is not a dead end: the lead can claim or delegate from it.

Storing decisions in a dedicated table, rather than only in audit logs, is what makes Keep work. The job needs a cheap, reliable "was this ticket deliberately kept for this leave" lookup. The `handover_processed_at` marker gives exactly once processing that also covers leaves with zero tickets and leaves approved after they started. Owning all of it in employee-service follows the existing ownership: that service owns leave requests, assignment, reassignment and department routing, so the job reuses those internals instead of calling across services.

Two edge decisions protect existing guarantees. On Hold tickets stay On Hold when queued, because the hold reason (waiting on the customer, a part, a vendor) usually still applies, and resuming would restart an SLA that should stay paused. Escalated tickets are never de-escalated by a handover, because that would erase the escalation level and silently cancel a 0058 step up timer. The escalation holder simply loses one assignee and is told about it.

For managers on leave, skipping them in the lookup is the smallest change that makes every caller correct at once (routing, escalation, step up, even leave approval routing). Treating "all branch admins on leave" as "no branch admin" keeps the chain ending at branch admin, with no superadmin in it, which matches the escalation chain as it exists today.

RECOMMEND decisions made while writing:
- **Leave lookup in ticket-service**: a small read only `ActiveLeaveLookup` querying `employee_leave_requests` directly (shared database). Runner up: an HTTP call to employee-service on each escalation, rejected because escalation and step up run inside the every minute scheduler, and a network dependency there adds latency and a new failure mode for a read the shared database already allows.
- **On Hold queue mechanics**: pending manager rows plus `held_from_status_ID` = Pending Assignment, with Accept moving `held_from_status_ID` to In Progress. Runner up: a separate "on hold, needs owner" list, rejected because it would duplicate the 0051 queue.
- **What the leaver sees after return**: the handover list on their Profile Leave Requests card plus the summary bell sent at handover time, instead of a separate return day notice. This avoids a second run once marker; runner up was a `return_notified_at` column and a return day job.
- **Batch size cap**: 100 items per POST, well above any realistic personal ticket load while bounding one request's transaction count.
