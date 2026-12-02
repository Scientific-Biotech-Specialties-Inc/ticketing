# 0057. Custom ticket statuses in the Transition Matrix

**Date**: 2026-11-30
**Status**: In Progress

## Summary

A superadmin can add their own ticket statuses, like "Pending Parts" or "Diagnosing", from the Transition Matrix page. Each custom status "works like" a system status (On Hold or In Progress), so the ticket engine, SLA timer and reports keep treating it exactly like that system status. The custom name is a label stored on top of the ticket's system status, so nothing that already counts or checks statuses has to change. Staff pick custom statuses inside the actions they already use (the hold modal and a small status picker), and the matrix decides which moves are allowed.

## Requirements

**User stories**:
- As a superadmin, I want to add a status like "Pending Parts" that behaves like On Hold, so my team can say exactly why a ticket is waiting.
- As a superadmin, I want to choose in the matrix which statuses can move into a custom status, so the workflow stays controlled.
- As a CS agent or assigned employee, I want to pick a custom status when I put a ticket on hold or while I work it, so the requester and my team see what is really happening.
- As a customer, I want to see "Pending Parts" instead of a vague "On Hold", so I know why my ticket is paused.

**Acceptance criteria**:
- **AC-1**: A superadmin creates a custom status with a name (1 to 40 characters), a color (hex), a base ("works like": On Hold/Pending or In Progress) and an optional display order. After saving it appears in the Workflow Statuses strip, the Select Source Status picker, the Permitted Next Transitions cards and the 2D matrix, marked Custom.
- **AC-2**: Names are unique ignoring case across active custom statuses and all system status names. A duplicate returns 422 with "A status with this name already exists."
- **AC-3**: At most 20 custom statuses can be active (archived ones do not count). Creating a 21st returns 422 with "You can have up to 20 custom statuses."
- **AC-4**: A superadmin can rename, recolor and reorder a custom status. Its matrix rules keep working after a rename, and every ticket using it shows the new name and color. The base cannot be changed after creation.
- **AC-5**: In the matrix, a custom status row is read only and follows its base: an On Hold based one leaves exactly like On Hold, and an In Progress based one leaves like the In Progress row of the ticket's current owner (CS or employee). Its column is editable: the superadmin allows or blocks each source status moving into it.
- **AC-6**: A new custom status starts with its column copied from its base: every source allowed into the base is allowed into it, plus the base row itself (so the same base switch works right away).
- **AC-7**: Same base switches (On Hold to Pending Parts, In Progress to Diagnosing, and between two customs with the same base) are allowed only when the matrix cell says Allowed. Clearing back to the plain base (Pending Parts to On Hold) is always allowed.
- **AC-8**: The Put on hold modal (and the employee hold request) shows a status dropdown with On Hold plus every active On Hold based custom status the matrix allows from the ticket's current state. Picking one puts the ticket on hold exactly as today (hold reason required, SLA paused, hold notification sent) and sets the custom label. When a hold request is approved, the requested status is checked again; if it was archived or is no longer allowed, the ticket goes to plain On Hold and the audit entry says "requested status no longer available".
- **AC-9**: A ticket that is In Progress or On Hold shows a Status picker listing its base plus the allowed custom statuses with the same base, to the roles in the Label permissions table. Switching changes only the label: ownership, SLA and assignment stay the same, a timeline and audit entry is written, and no notification is sent. Picking the label the ticket already has does nothing.
- **AC-10**: Moves between different bases into a custom status behave exactly like the plain base move (same validation, notifications, SLA handling) and also set the label.
- **AC-11**: A label is only ever shown while the ticket's current base matches the label's base. Any move that leaves the base (resume, resolve, cancel, escalate, assign, reassign, close, submitting proof, and every direct status write in employee-service) stops the label showing, even when that writer does not clear the column.
- **AC-12**: A move the matrix blocks is refused with the existing invalid transition error (422), naming the from and to status as staff see them.
- **AC-13**: Wherever a ticket's status is shown (CS, employee and superadmin ticket lists, the ticket modal header, the timeline, and the customer portal), the custom name and color show when a label is set, otherwise the system status. Reports and dashboards keep counting by system status.
- **AC-14**: Deleting a custom status archives it. It disappears from the strip, pickers and matrix. Open tickets using it drop back to the plain base status in one transaction, each with an audit entry, and every `custom:<id>` rule is removed from the transitions config. Old audit history keeps the name it had.
- **AC-15**: If the transition rules cannot load from configuration-service, moves into custom statuses are refused with "Custom statuses are unavailable right now. Try again later." System moves keep working on the default rules.
- **AC-16**: Only a superadmin can create, edit, reorder or archive custom statuses (others get 403). Picking a custom status is allowed for whoever may perform the base action today; anyone else gets 403.
- **AC-17**: A request naming an archived, unknown or wrong base custom status returns 422 "That status is no longer available."
- **AC-18**: Creating, editing and archiving a custom status is recorded in the Audit Logs with who did it and the before and after values.
- **AC-19**: Reset to Defaults on the Transition Matrix restores the system rules and copies each active custom status column from its base again, so custom statuses stay usable. Saving the matrix never drops `custom:<id>` keys.
- **AC-20**: A label change reaches open screens live: the ticket changed broadcast carries `custom_status`, so lists and the ticket modal update without a reload.

## Decision

**Chosen option**: Option 1: Custom label on top of the system status

Store custom statuses in a new `custom_ticket_statuses` table and put a nullable `custom_status_id` on `tickets`. The ticket keeps its system `ticket_status_ID`, the state machine treats the label as its base state, and transition rules refer to custom statuses by stable `custom:<id>` keys. The label shown is worked out when the ticket is read (only if its base matches the ticket's current base), so other services that write `tickets` directly can never leave a stale label on screen.

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`)

## Feature design

**Data model**:

| Table | Column | Type | Rules |
|---|---|---|---|
| `custom_ticket_statuses` (new, ticket-service) | `id` | bigint PK | |
| | `name` | varchar(40) | required; unique ignoring case among active rows and system status names (checked in the service) |
| | `color_code` | varchar(7) | required, `#RRGGBB` |
| | `base_state` | varchar(20) | `on_hold` or `in_progress`; immutable after create |
| | `sort_order` | int | default: right after its base in the system order |
| | `archived_at` | timestamp, nullable | set on delete |
| | `created_by`, `updated_by` | bigint, nullable | actor IDs |
| | `created_at`, `updated_at` | timestamps | |
| `tickets` (existing) | `custom_status_id` | bigint, nullable, FK to `custom_ticket_statuses.id`, no cascade, indexed | null = plain system status |
| `hold_requests` (existing) | `custom_status_id` | bigint, nullable, FK, no cascade | the status the employee asked for; applied on approval |

Relationships: `custom_ticket_statuses` 1 : N `tickets`, 1 : N `hold_requests`.

**Effective label (read time rule)**: a ticket's `custom_status` is the joined row only when the row is not archived and its base matches the ticket's current status: `on_hold` needs status 11 or 7, `in_progress` needs status 2. Otherwise `custom_status` is null. Status 6 (Pending Evaluation) never shows a label, because submitting proof changes what the ticket means. This rule lives in one shared helper (below), so every read path gets it.

**State resolution** (in ticket-service `TicketStateMachine`):
- `resolveState($ticket)` is unchanged and still returns the base state. Every existing rule, SLA check and ownership branch keeps working.
- `resolveTargetState`: the first check is `str_starts_with($target, 'custom:')`. It parses the ID, loads the active row (422 per AC-17 if missing), returns the base state (`On Hold/Pending`, or the ticket's current In Progress state from `in_progress_owner`), and puts the ID in `$context['custom_status_id']`. Custom names are never accepted as targets.
- New `resolveStatusKey($ticket)` returns `custom:<id>` when the effective label is set, otherwise the base state. Used for the matrix check and error messages.
- **Moves between bases** (for example In Progress to Pending Parts): `applyTransition` runs every existing check (`canTransition`, `validateTransition`, the On Hold and terminal shortcuts) on the base target only, exactly as today. When `$context['custom_status_id']` is set, it then runs a separate matrix step: `custom:<id>` must be in the current base state's allowed list. Then it writes the status and sets `custom_status_id`. Every other target clears `custom_status_id` in the same update.
- **Label switches inside one base** go through a new `changeLabel($ticket, ?int $customStatusId, $actor)` method, never `applyTransition` (which returns a no-op when the base state does not change). It:
  - checks the Label permissions table;
  - checks the matrix: `custom:<id>` is in the current base state's allowed list (clearing to null is always allowed);
  - writes `custom_status_id`, a `ticket_audit_logs` entry storing both names in `details`, the broadcast, and the cache clears.
- employee-service `TicketStateMachine` needs no custom awareness. Custom rows follow their base, so its `canTransition` only ever sees base states. Its direct `tickets` writers (`EmployeeAssignmentService`, `EmployeeReassignmentService`, `DepartmentRoutingService`, the auto close commands) also set `custom_status_id` to null for tidiness, but correctness comes from the read time rule.

**Transition rules storage**:
- The existing `transitions` config in configuration-service keeps its shape (`{ "<state>": { "allowed": [...] } }`). Allowed lists may now contain `custom:<id>` strings, matching `^custom:\d+$`. Custom statuses get no row of their own.
- configuration-service checks only the key format: any other unknown string returns 422. It never checks that the ID exists (it does not own the table), and ticket-service filters out archived or unknown IDs when it reads.
- The `On Hold/Pending` row keeps `type: contextual`. Its `allowed` list now holds only `custom:` keys, and the backend never reads it for system targets.
- **Reset** (ticket-service `resetTransitionsConfig`) restores the defaults, then copies each active custom column from its base again (AC-19).
- **Outage signal**: a new `fetchTransitionsConfigStrict()` either returns the live config or throws. It never caches the defaults. Moves into custom statuses and `changeLabel` use it, and a throw becomes the AC-15 message. Plain system moves keep using `getTransitionsConfig()` with its default fallback.

**API surface** (ticket-service unless noted; all behind the existing auth middleware):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/superadmin/custom-statuses` | GET | `include_archived` (bool, optional) | `[{id, name, color_code, base_state, sort_order, archived_at, open_ticket_count}]` | superadmin | 403 |
| `/api/superadmin/custom-statuses` | POST | `name` (req), `color_code` (req), `base_state` (req), `sort_order` | created row, plus the transitions config with the copied column | superadmin | 403, 422 |
| `/api/superadmin/custom-statuses/{id}` | PUT | `name`, `color_code`, `sort_order` (`base_state` rejected) | updated row | superadmin | 403, 404, 422 |
| `/api/superadmin/custom-statuses/{id}` | DELETE | none | `{archived: true, tickets_cleared: n}` | superadmin | 403, 404 |
| `/api/custom-statuses` | GET | none | active rows (`id, name, color_code, base_state, sort_order`) | any staff | 401 |
| `/api/tickets/{id}/hold` | POST | existing `reason`, new optional `custom_status_id` | existing payload with `custom_status` | as today | 403, 422 |
| `/api/tickets/{id}/hold-requests` | POST | existing fields, new optional `custom_status_id` | existing payload | as today | 403, 422 |
| `/api/tickets/{id}/custom-status` | POST | `custom_status_id` (id, or null to clear) | ticket payload with `custom_status` | Label permissions table | 403, 422, 503 (rules unavailable) |
| `/api/superadmin/custom-statuses/order` | PUT | `ids` (full ordered list of active ids) | rows with new `sort_order` | superadmin | 403, 422 |
| configuration-service `/api/ticket-configurations/transitions` | PUT | allowed lists may hold `custom:<id>` | saved config | superadmin (existing) | 422 for keys that are neither a state name nor `^custom:\d+$` |

**Read paths**: one helper, `CustomStatusLabel::joinOnto($query)` (ticket-service, with a twin in employee-service), adds the left join and the read time rule. Every ticket payload uses it and gains `custom_status: {id, name, color_code} | null`:
- the TicketService list and detail;
- the customer portal ticket endpoints;
- the superadmin ticket lists;
- the employee-service ticket lists.

Other read paths:
- The `TicketChanged` broadcast adds `custom_status`.
- `AuditTimelineService` renders label changes from the names stored in the audit `details`.
- The PRS status callback (`NotifyPrsTicketStatusChanged`) stays on the system status by design.

**Label permissions**:

| Base | Who may set or change the label |
|---|---|
| On Hold based | CS and Admin, as for holds today. Employees ask through a hold request, and CS or Admin approval applies it. |
| In Progress based, CS owned | The CS owner, other CS and Admin |
| In Progress based, Employee owned | The assigned employee, CS and Admin |

**Frontend matrix rules** (SuperAdminTicketConfig transitions tab):
- The status name list used for pruning and merging is the 11 system states plus the active custom keys, so `custom:<id>` targets survive load, merge, save and reset.
- The `superadmin_ticket_transitions_config` localStorage copy is removed. The server is the only source.
- Custom statuses show by name and are stored by key.

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| Create | default `sort_order` | system states sit at multiples of 100 in their canonical order. A new custom takes its base's slot plus 10 times (customs of that base + 1), and reorder rewrites the full list in steps of 10 |
| Name check | normalized name | trimmed, inner spaces collapsed, `mb_strtolower`; names starting with `custom:` are rejected |
| Create | copied column | current transitions config: every row whose allowed list has the base state (either In Progress state for `in_progress`), plus the base row(s) |
| Limit check | active count | inside the create transaction, `lockForUpdate` on all active rows, then count them |
| Hold approval | requested status | `hold_requests.custom_status_id`, checked again for active state and matrix at approval time |
| Uniqueness | existing names | active `custom_ticket_statuses.name` plus `ticket_statuses.status_name` plus the 11 canonical state names |
| Hold dropdown, Status picker | allowed options | `/api/custom-statuses` filtered by base and by the current state's allowed list from the transitions config |
| Ticket display | label name and color | `tickets.custom_status_id` joined to `custom_ticket_statuses`, through the read time rule |
| Timeline | label change names | names stored in the `ticket_audit_logs.details` at write time |
| In Progress custom base | which In Progress row applies | `tickets.in_progress_owner` |
| Archive | tickets cleared | open tickets where `custom_status_id = id` (status not Closed or Cancelled) |
| Error message | from and to names | `resolveStatusKey` mapped to the custom name or the state name |
| Audit entries | before and after | the row before and after the change; the actor from the auth user |

**Key invariants**:
- A label is shown only while the ticket's base matches (the read time rule). A stale column value is harmless, because it is never shown or used in rule checks.
- ticket-service sets `custom_status_id` only in `applyTransition` (moves between bases) and `changeLabel` (label switches). Every other status writer may only clear it.
- At most 20 active custom statuses.
- `base_state` never changes after create.
- Transition rules reference custom statuses only as `custom:<id>`, never by name.
- Archived statuses never appear in pickers, the strip or the matrix, and are never set on a ticket.

**Security model**: superadmin only for the `/superadmin/custom-statuses` endpoints (same middleware as the other superadmin config routes). Setting a label follows the Label permissions table. `ticket_audit_logs` gets an entry for each label change (nullable, non cascading foreign keys as today). Config changes go to the superadmin Audit Logs.

**Caching**:
- The active list is cached under `custom_ticket_statuses_v1` and forgotten on every write.
- Archive and create also clear the transitions cache (`TRANSITIONS_CACHE_KEY`, employee-service's `ticket:config:transitions`, and configuration-service's cache).
- Every label change clears ticket caches through the existing SCAN based invalidation, in both ticket-service and employee-service key patterns (they share Redis).

**Archive order**:
1. One database transaction: set `archived_at`, null `custom_status_id` on open tickets, and write their audit entries.
2. After commit, strip the `custom:<id>` keys through ticket-service `updateTransitionsConfig`.

If step 2 fails, it is logged and the archive still succeeds. Leftover keys for archived IDs do nothing, because reads filter them out, and the next matrix save drops them. Approving a hold request checks the status again inside its own transaction, so a concurrent archive can't bring the label back.

**Critical test scenarios**:
- Happy path: create "Pending Parts" (On Hold base), a CS agent holds an In Progress ticket with it, the ticket shows "Pending Parts", the SLA is paused, resume clears the label. Verifies **AC-1**, **AC-6**, **AC-8**, **AC-11**, **AC-13**.
- Same base switch: an In Progress ticket switches to "Diagnosing". The owner and SLA are unchanged, a timeline entry is written, no notification is sent. Block the cell and the switch returns 422. Verifies **AC-7**, **AC-9**, **AC-12**.
- Rename keeps the rule: rename "Pending Parts" to "Awaiting Parts" and the hold with it still works. Verifies **AC-4**.
- Archive: archive with 3 open tickets. They return to On Hold with audit entries, and the `custom:<id>` keys are gone from the config. Verifies **AC-14**.
- Limit and duplicate: a 21st status and a name like "on hold" are both refused. Verifies **AC-2**, **AC-3**.
- Config outage: configuration-service unreachable, a hold into a custom status is refused and a plain hold works. The defaults are not cached as a success. Verifies **AC-15**.
- Stale label: a ticket labelled "Diagnosing" is accepted, reassigned or moved to Pending Evaluation by employee-service. Its payload shows no label. Verifies **AC-11**.
- Matrix save keeps custom keys: add a custom status, toggle a system cell, save and reload. The `custom:<id>` keys are still there, and Reset copies them from the base. Verifies **AC-19**.
- Hold request: an employee requests "Pending Parts", the superadmin archives it, and CS approves. The ticket goes to plain On Hold with the "no longer available" note. Verifies **AC-8**.
- Auth: an admin calling create gets 403. An employee not assigned to the ticket setting a label gets 403. Verifies **AC-16**.
- Stale picker: setting an archived id returns 422. Verifies **AC-17**.

## Build plan

No build approach is recorded, so this assumes Tracer Bullet slices (thin end to end first, then thicken).

**Slice 1: one custom On Hold status end to end**
1. Migration: create `custom_ticket_statuses`, add `tickets.custom_status_id` and `hold_requests.custom_status_id` (nullable, indexed, no cascade). Satisfies **AC-1**, **AC-8**.
2. `CustomTicketStatusService` (create, list, validation for name, color, base, uniqueness and limit) plus superadmin GET and POST endpoints and the staff GET list with cache. Satisfies **AC-1**, **AC-2**, **AC-3**, **AC-16**.
3. The `custom:` parsing in `resolveTargetState`, `resolveStatusKey`, `fetchTransitionsConfigStrict`, and the separate matrix step plus label set and clear in `applyTransition`. This comes before the hold change because the hold depends on it. Satisfies **AC-10**, **AC-11**, **AC-12**, **AC-15**.
4. The `CustomStatusLabel` read helper with the read time rule, used by the TicketService list and detail. `holdTicket` accepts `custom_status_id`, and the broadcast carries `custom_status`. Satisfies **AC-8**, **AC-11**, **AC-13**, **AC-20**.
5. Frontend:
   - On the Transition Matrix tab: the Workflow Statuses strip and the Add Status modal.
   - Custom rows (read only) and columns in the matrix and cards.
   - The prune and merge list fix, and the localStorage copy removed.
   - The hold modal status dropdown.
   - A shared `ticketStatusLabel()` used in the ticket modal header.

   Satisfies **AC-1**, **AC-5**, **AC-8**, **AC-13**, **AC-19**.

**Slice 2: matrix control and same base switching**
6. Create copies the base column into the transitions config. configuration-service validates `^custom:\d+$` keys. Reset copies custom columns from their base again. Satisfies **AC-6**, **AC-19**.
7. Matrix editing of custom columns, including the `custom:` cells on the On Hold row. Satisfies **AC-5**, **AC-7**.
8. `changeLabel()`, `POST /tickets/{id}/custom-status`, and the Status picker on In Progress and On Hold tickets, following the Label permissions table, with timeline and audit entries (names stored) and no notification. Satisfies **AC-7**, **AC-9**, **AC-16**.

**Slice 3: lifecycle of a custom status**
9. PUT (rename, recolor, base locked), PUT order (full list), and DELETE (archive, in the Archive order above). Edit and Delete in the UI with the open ticket count shown. Satisfies **AC-4**, **AC-14**.
10. Audit Logs for create, edit and archive. Satisfies **AC-18**.

**Slice 4: everywhere and failure modes**
11. Use the read helper everywhere: CS, employee (twin helper) and superadmin ticket lists, the customer portal and the timeline. The employee-service direct status writers also null `custom_status_id`, and label changes clear employee-service cache keys. Satisfies **AC-11**, **AC-13**.
12. Hold requests carry `custom_status_id`. Approval checks it again and falls back to plain On Hold. Satisfies **AC-8**.
13. Config outage handling and stale id validation, plus the authorization tests. Satisfies **AC-15**, **AC-16**, **AC-17**.

## Consequences

**Positive**:
- SLA pause, dashboards, analytics and the roughly 110 hardcoded status ID checks keep working untouched.
- Renames are free, because rules use `custom:<id>` keys.
- The superadmin keeps the matrix they already know; only rows, columns and a strip are added.

**Negative / tradeoffs**:
- Reports cannot break counts down by custom status yet; Pending Parts counts as On Hold.
- Two sources of status on a ticket (system ID plus label). The read time rule keeps that safe, but every read path must go through the shared helper. A raw query that skips it could show a stale label.
- The matrix grows to up to 31 columns, so it needs horizontal scroll.
- employee-service ticket lists read the new table for display. That is a read of a ticket-service table, allowed only because the database is shared on purpose.

**Neutral**:
- The unused `workflow_statuses` table and its `/superadmin/workflow-statuses` endpoints stay as they are; this feature does not use them.
- Archived rows stay forever (no hard delete), so old audit links still resolve.

## Follow-up

- [ ] Custom status breakdown in Admin Reports and dashboards (its own feature, analytics-service).
- [ ] Retire the unused `workflow_statuses` table and endpoints once this ships.
- [ ] Decide later whether Resolved and Cancelled can be bases (left out on purpose for this build).
- [ ] No build approach is recorded for the project; run `/scope` to set one.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
