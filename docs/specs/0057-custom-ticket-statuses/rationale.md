# 0057. Custom ticket statuses: rationale

## Context

Superadmins want to describe ticket progress in their own words ("Pending Parts", "Diagnosing") without asking a developer. Today the ticket lifecycle is fixed. `TicketStateMachine` maps 11 hardcoded `ticket_status_ID` values to 11 canonical states, and the Transition Matrix only edits which of those states can follow each other.

Status IDs are load bearing across the system. The SLA timer pauses on IDs 7 and 11, dashboards and the analytics service count by ID, and about 110 references across 11 files compare against the constants. The `ticket_statuses` table holds only a name and color. Ownership (CS or employee) is already a separate column (`in_progress_owner`), not a status, which shows the codebase already keeps "what kind of In Progress" apart from the status itself.

Transition rules live as JSON in configuration-service, keyed by state name and cached for 5 minutes in ticket-service, with built in defaults when the service is unreachable. Anything new has to fit that storage, survive renames, and fail safe during an outage.

## Options considered

### Option 1: Custom label on top of the system status

A new `custom_ticket_statuses` table, plus a nullable `custom_status_id` on tickets. The ticket keeps its system status ID, and the label rides on top.

**Pros**:
- No existing status check, report or SLA rule changes.
- Small, contained change; easy to roll back (drop the column and table).

**Cons**:
- Reports cannot see custom statuses without extra work.
- Every status changing path must keep the label consistent.

### Option 2: Real status rows with a base state

Custom statuses become `ticket_statuses` rows with a `base_state` column, and the ticket points at the custom row's ID.

**Pros**:
- One status field per ticket, so reports could group by it directly.

**Cons**:
- Every hardcoded ID check in ticket-service, employee-service and analytics-service must be rewritten to read the base, across about 110 references. That is high regression risk in SLA and reporting.
- It's effectively a rewrite of the lifecycle, without the gradual migration path the strangler pattern gives you.

### Option 3: Unify everything into status categories first

Refactor all statuses (system and custom) into categories, have every piece of logic read the category, then allow custom statuses.

**Pros**:
- The cleanest long term model.

**Cons**:
- A multi phase refactor of the whole lifecycle before any user value ships.

## Rationale

The force that decides this is how much depends on status IDs today: the SLA timer, reports, analytics and about 110 comparisons. Option 1 is the only choice that delivers custom statuses without touching any of them. It follows a pattern the code already uses (`in_progress_owner` sits on top of status 2), so the team already understands it.

Choices made during design:
- **Rows follow the base.** Limiting bases to On Hold and In Progress means a custom status never needs its own exit rules. The only new rule data is which sources may enter it.
- **Stable `custom:<id>` keys.** Rules refer to the ID, not the name, so a rename never silently breaks them.
- **Copy the base column on create.** The runner up was starting with nothing allowed. Copying makes a new status usable immediately, and that matches what the superadmin expects after "works like On Hold".
- **Lock the base after create.** The runner up was allowing a change with ticket migration. Changing the base of a status that tickets already use would leave labels that contradict their system status, so you archive and recreate instead.
- **Work out the label when a ticket is read** (added after the cross check). employee-service has its own state machine and about ten places that write `tickets.ticket_status_ID` directly. Making every writer clear the label would be fragile. Showing the label only while its base matches means a missed writer can never show a stale label. The runner up was clearing the label in every writer, which is still done for tidiness but is no longer what keeps it correct.
- **Keep custom entry rules inside the matrix JSON.** The runner up was a separate `custom_status_entry_rules` table, which would avoid the configuration-service changes. It was rejected because the matrix would then read from two sources. The frontend prune and merge fix plus the key format check close the same holes.
- **Fail closed when the rules can't load.** The defaults don't know custom keys, so custom moves are refused rather than guessed. Staff can still use plain On Hold.

Option 2 would make reporting nicer later. But a reporting breakdown can be added on top of Option 1 by grouping on `custom_status_id`, so nothing is lost by starting here.
