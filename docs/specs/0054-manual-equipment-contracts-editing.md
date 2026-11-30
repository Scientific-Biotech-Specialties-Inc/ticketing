# 0054. Manual equipment contracts, editing, and source tracking

**Date**: 2026-11-29
**Status**: In Progress

## Summary

When a Super Admin adds equipment or software by hand, they can now also enter its contract dates, and the form shows right away whether that contract is Active, Expiring, Expired or Upcoming. Items added by hand can later be edited or deleted. Items that came from the CMS, from the CRMS, or from system starter software stay read only, with a short note saying who manages them. To make that possible, every machine now records where it came from (a new `source` field), which also fixes the directory hiding real software (a defect found by the spec 0053 verify).

## Context

Spec 0052 lets a Super Admin create a customer item and account. Spec 0053 moved contracts into their own `contracts` table (one contract covers many items) and gave the Contracts tab manual contracts. But the add item form has no contract fields. A Super Admin who knows the coverage dates has to create the item, open the hospital, open the Contracts tab, create a contract, and attach the item. Most never will, so manual items show No Contract even when coverage is known.

There is also no way to fix a mistake. A wrong serial, brand or branch on a hand made item stays wrong forever, and a duplicate can't be removed. Deleting is dangerous by default: `tickets.machine_ID` is a foreign key with `ON DELETE CASCADE`, so removing a machine row would silently delete every ticket raised against it, along with its history.

Editing needs a rule for what may be edited. The CMS and the CRMS are the systems of record for the machines they sync, and their next run overwrites local edits. But machines carry no record of their origin. The CMS sync sets `equipment_uid`. CRMS synced machines (for example machine 9 in the dev data), Super Admin created machines, and seeded starter software all leave it empty. The only pattern that exists today is the software serial (`SW-<client>-<code>`), and the 0053 verify showed that guessing from it is wrong: the directory's "seeded starter software" filter matches Super Admin software too and hides it (hospital 3 loses machine 7, hospital 5 shows zero equipment).

Constraints: this is ticket-service plus the React SPA in `frontend/web/` (employee mode, `/ticketing/superadmin/customers`). The shared `ticketing_system` database is intentional. ticket-service owns `machines`, `contracts` and `tickets`. Hospital and account data stay in customer-service and are read over the existing internal endpoints. No build approach is recorded in `AGENTS.md` or the scope, so this assumes Tracer Bullet (a thin end to end thread first, then thicken).

## Requirements

**User stories**:
- As a Super Admin, I want to enter contract dates when I add an item, so that coverage is recorded at the moment I know it.
- As a Super Admin, I want the form to show at once whether those dates make the contract Expired, Expiring, Upcoming or Active, so that I notice a past or wrong date before saving.
- As a Super Admin, I want to edit and delete the items I added by hand, so that I can fix mistakes.
- As a Super Admin, I want synced and system items to be read only with a note, so that I never make an edit the next sync silently undoes.
- As a Super Admin, I want every real item to appear in the directory counts, so that a hospital's equipment and contract health are right.

**Acceptance criteria**:

*Source tracking*
- **AC-1**: `machines.source` exists as `varchar(16) NOT NULL DEFAULT 'crms'`, indexed, with values `cms`, `crms`, `manual`, `seed`. The migration backfills existing rows in this order: `equipment_uid` not null → `cms`; `asset_type = software` with serial exactly `SW-<client_ID>-<seed code>` (a code from `config('assets.seed_software')`) → `seed`; `asset_type = software` with serial `SW-<client_ID>-<8 letters or digits>` that is not a seed code → `manual`; everything else → `crms`. The fixture `packages/ticketing-reporting/tests/fixtures/schema.sql` gains the column.
- **AC-2**: Every machine writer sets `source` explicitly: the Super Admin create (`SuperAdminCustomerService::insertMachine`) sets `manual`; `CrmsMachineSyncService::sync` sets `cms` when called by the CMS equipment sync and `crms` when called by the CRMS path (`CrmsMachineSyncController`); starter seeding (`CustomerAssetService::seedMissing` and the `SeedCustomerSoftware` command) sets `seed`; `FullPlatformMockDataSeeder` sets a value matching what each row imitates. A test asserts no writer relies on the database default.

*Contract dates when adding*
- **AC-3**: The Create User / add item form (`CreateUserModal.jsx`, including the locked hospital variant from the hospital modal) has three optional fields: Contract Code, Contract Start Date, Contract End Date. Both dates empty → no contract, the item shows `No Contract`. One date filled → the other is required (422). Start must be on or before end (422).
- **AC-4**: When dates are given, the server creates one contract with `source = manual`, `cms_active = null`, the entered dates, `branch_id` = the item's branch, `organization_id` = the account's hospital (null if the account has no hospital), and links the machine. The code is the typed one, or `MAN-<machine_ID>` when left empty. A code starting with `CMS-` gets 422. A code already used by another contract gets `409 code_taken`. The machine insert, contract insert and link happen in one database transaction, so a failed contract never leaves a half made item.
- **AC-5**: The form shows a live contract status badge (Title Case: `Active`, `Expiring`, `Expired`, `Upcoming`) that updates as the dates change, using the spec 0053 AC-7 rule. An end date before today shows `Expired`. Saving is never blocked by the status. After saving, the list shows the server's status.

*Lists show source*
- **AC-6**: All Items rows (`GET /superadmin/customers`), the All Items detail dialog, and the hospital modal's Equipment tab rows (`GET /superadmin/customers/organizations/{id}/equipment`) carry `source`, `ticket_count`, `contract_code`, `contract_start_date`, `contract_end_date` and `contract_status`. The All Items table and the Equipment tab show a Source column with a Title Case badge: `Manual`, `CMS`, `CRMS`, `System`.

*Edit*
- **AC-7**: A manual item has an Edit action in both the Equipment tab row and the All Items detail dialog. Both open one shared Edit Item modal. Editable fields: item name, brand, serial number (equipment only), SBSI branch, contract code, contract start date, contract end date. Type (equipment or software) and the registering account are shown read only. The same live status badge as AC-5 appears.
- **AC-8**: The serial number is editable only while the item has zero tickets. Otherwise it is read only in the form with the note `Locked because this item has tickets`, and the server rejects a change with `409 serial_locked`. A serial already used by another machine gets `409 serial_taken`.
- **AC-9**: Contract changes through Edit: an item with no contract plus both dates → a new manual contract per AC-4. An item with a contract → the change updates that contract. If the contract covers other items too, the form warns `This contract also covers N other items. Their dates change too.` before saving. Clearing both dates → the item is unlinked and shows `No Contract`, and the manual contract is deleted if it now covers no items. When the item's branch changes and its contract covers only this item, the contract's `branch_id` follows.

*Delete*
- **AC-10**: A manual item has a Delete action in both places, behind a confirmation modal naming the item. It works only when the item has zero tickets. When `ticket_count > 0` the button is disabled with the tooltip `Has N tickets, can't be deleted`, and the server answers `409 item_has_tickets` with `ticket_count` as a backstop. On delete, the item's manual contract is deleted if it now covers no items. The CASCADE foreign key is never relied on to remove tickets.

*Read only items*
- **AC-11**: Items with `source` other than `manual` show no Edit or Delete. In their place they show a note: `Managed by CMS`, `Managed by CRMS`, or `System starter software`. The server answers `409 item_read_only` to any PATCH or DELETE on them.
- **AC-12**: When the CMS or CRMS sync matches an existing `manual` machine (by `equipment_uid` or serial), the sync takes over: it updates the machine, sets `source` to `cms` or `crms`, links its own contract when it has one (the CMS sync), unlinks the old manual contract and deletes it if it now covers no items, and writes one `Log::warning` line naming the machine, the old contract and the new source.

*Directory fix*
- **AC-13**: Seeded starter software is identified only by `source = 'seed'`. `CustomerAssetService::seededSoftwareSql()` and `seedCode()` callers (directory counts, branch math, contract health, Equipment tab, and the picker deduplication) use it. Super Admin created software is counted and listed (hospital 3 lists machine 7, hospital 5 lists machine 10).

*Cross cutting*
- **AC-14**: The new item routes answer `401` without a token and `403` to any role other than superadmin, carry `throttle:30,1`, and each write logs one `Log::info` line (actor id, machine id, action, contract id when touched). Save and Delete buttons show a `Loader2` spinner while working, and validation errors show inline under their fields.

## Options considered

### Option 1: Store contract dates on the machine

Add start and end date columns back to `machines` and read status from them for manual items.

**Pros**:
- Smallest change to the form and the API.

**Cons**:
- Brings back the per machine contract data spec 0053 just removed, so status would come from two places and the single AC-7 rule breaks.
- Manual items would never appear in the Contracts tab.

### Option 2: One manual contract per item, plus a `source` field on machines (chosen)

The add and edit forms create or update a `manual` contract in the existing table. A new `machines.source` decides what is editable.

**Pros**:
- One contract model and one status rule for everything.
- `source` makes ownership explicit and indexable, and fixes the seeded software guess.
- Contracts made this way are also visible and editable in the Contracts tab.

**Cons**:
- A migration with a backfill that has to guess for legacy rows (it guesses toward read only).
- Every machine writer must be touched to set `source`.

### Option 3: Infer editability from existing fields

No migration. Treat machines with `equipment_uid` as CMS and everything else as manual.

**Pros**:
- No schema change.

**Cons**:
- CRMS synced machines would become editable, and the next CRMS sync would overwrite those edits without warning.
- Keeps the serial pattern guess that already caused the directory defect.

## Decision

**Chosen option**: Option 2: one manual contract per item, plus a `source` field on machines.

The add item form and a new Edit Item modal create, update, unlink or delete manual contracts in the existing `contracts` table, and `machines.source` decides which items a Super Admin may edit or delete.

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`) · `docker-runbook` (`.claude/skills/docker-runbook/`) · `api-testing` (`.claude/skills/api-testing/`)

## Rationale

Spec 0053 made the contracts table the only home of coverage data, and its status rule is the one definition everything reads. Putting dates back on the machine (Option 1) would split that truth again, which is exactly what 0053 paid a migration to undo. Reusing the table costs almost nothing: the Contracts tab already creates manual contracts, so the add form just does the same thing with sensible defaults.

The ownership question is the load bearing one. The CMS and the CRMS overwrite what they sync, so an edit allowed on a synced item is an edit that silently disappears. Today's data can't tell CRMS items from hand made ones (Option 3), and guessing from serial patterns has already produced a real bug. An explicit `source` column is boring and cheap, and the backfill errs toward read only, so the only cost of a wrong guess is that some older Super Admin equipment can't be edited. That is a far smaller failure than an edit that vanishes. The database default `crms` keeps the same fail safe posture for any writer that is missed later.

Deletion is gated on zero tickets because the existing CASCADE foreign key turns a delete into silent ticket loss. Blocking is simpler and safer than an archive state, and items with tickets are exactly the ones whose history matters. The serial lock follows the same logic: old tickets display the item's current serial, so changing it after tickets exist rewrites history.

Smaller calls made here: the edit routes live under `/superadmin/customers/items/{machineId}` beside the existing create route (runner up: `/superadmin/machines/{id}`, rejected because the page and service are already "customers"). The live badge uses the browser's local date, while the server uses `config('app.timezone')` (UTC). They can differ by a day around midnight, and the saved server status is what lists show (runner up: ask the server for a preview, rejected as a network call per keystroke for no real gain). Edit and delete take `lockForUpdate` on the machine and its contract (runner up: optimistic checks, rejected because the ticket count recheck must be atomic with the delete).

## Feature design

**Data model sketch**:

| Table (owner) | Column | Type | Rules |
|---|---|---|---|
| `machines` (ticket-service) | `source` new | varchar(16) | NOT NULL, default `crms`, indexed; `cms` / `crms` / `manual` / `seed`; backfill per AC-1 |
| `contracts` (ticket-service, spec 0053) | no schema change | | rows with `source = manual` are created, updated and deleted by this feature |
| `tickets` | no change | | counted per machine (`ticket_count`) for the delete and serial rules |

Relationships (unchanged from 0053): contract 1:N machines, machine 0..1 contract, account 1:N machines (registering account).

**State transitions** (`machines.source`):
- Created: by its writer (`manual`, `cms`, `crms`, or `seed`). Never changed by a Super Admin.
- `manual` → `cms` or `crms`: only by the sync takeover (AC-12).
- No other transition. Nothing ever sets `manual` after creation.

**API surface** (ticket-service, inside the existing `auth.subsystem` group under `/api/ticketing/ticket`, so the gateway needs nothing new):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/superadmin/customers` (existing create) | POST | existing fields plus `contract_code`?, `contract_start_date`?, `contract_end_date`? (`Y-m-d`) | existing response; `item` now carries the AC-6 fields | bearer, superadmin | 409 `code_taken` (plus existing 409s), 422 |
| `/superadmin/customers/items/{machineId}` new | PATCH | `item_name`?, `brand`?, `serial_number`? (equipment only), `branch_id`?, `contract_code`?, `contract_start_date`?, `contract_end_date`? (send both dates as null to clear the contract) | the updated item row (AC-6 shape) plus `contract_shared_count` | bearer, superadmin | 404, 409 `item_read_only` / `serial_locked` / `serial_taken` / `code_taken`, 422 |
| `/superadmin/customers/items/{machineId}` new | DELETE | | 204 | bearer, superadmin | 404, 409 `item_read_only` / `item_has_tickets` (with `ticket_count`) |
| `/superadmin/customers` (existing list) | GET | unchanged | rows add `source`, `ticket_count`, `contract_start_date` | unchanged | unchanged |
| `/superadmin/customers/organizations/{id}/equipment` (existing) | GET | unchanged | rows add `source`, `ticket_count`, `contract_start_date`, `contract_end_date`, `branch_id` | unchanged | unchanged |

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| Create with dates | contract `contract_code` | input `contract_code`, else `MAN-` + the new `machines.machine_ID` (known inside the transaction after insert) |
| Create with dates | contract `organization_id` | the customer-service lookup the create already runs (`lookup['organization']['id']`, or the provision result for a new account); null when none |
| Create with dates | contract `branch_id` | input `branch_id` (the item's branch) |
| Create / Edit | `machines.source` | constant `manual` in `SuperAdminCustomerService` |
| Live badge in form | status | new `contractStatusFor(start, end, today)` in `frontend/web/src/utils/contractStatus.js`, mirroring spec 0053 AC-7 with `cms_active` null; `today` = browser local date |
| List rows | `contract_status` | `ContractStatus::sql` (spec 0053), `config('app.timezone')` |
| List rows | `ticket_count` | `COUNT(tickets)` grouped by `machine_ID`, in the list query |
| List rows | Source badge text | `source` mapped: `manual` → Manual, `cms` → CMS, `crms` → CRMS, `seed` → System |
| Edit modal | shared warning count N | `contract_shared_count` = machines on the same contract minus this one (from the equipment row's contract, recounted by the PATCH response) |
| Edit / Delete gate | editable or not | `machines.source = 'manual'` |
| Serial lock / delete gate | ticket count | `ticket_count` in the row (UI), recounted inside the lock (server) |
| Sync takeover | new source | the caller: CMS equipment sync passes `cms`, CRMS path passes `crms` (new `$source` argument on `CrmsMachineSyncService::sync`) |
| Directory and picker | seeded or not | `machines.source = 'seed'` |

**Key invariants**:
- Only `source = manual` machines are changed or deleted by Super Admin routes. The server enforces this; hiding buttons is only convenience.
- A machine with tickets is never deleted, and its serial never changes through these routes. The ticket count is rechecked inside the row lock, and a concurrent ticket insert takes a shared lock on the machine row through its foreign key, so the two are serialized.
- A manual item is only ever on a manual contract or none. CMS contracts are still changed only by the CMS sync (0053).
- A manual contract left covering no items by an unlink or a delete is deleted in the same transaction.
- Contract status keeps one definition (0053 AC-7). The frontend helper is a display preview only.
- ticket-service never writes customer-service tables.

**Security model**:
- Super Admin only, checked in the thin controller with the existing `AuthorizesSuperAdmin` trait. Business logic goes in a new `App\Services\CustomerItemService` (edit, delete, contract linking), reused by `SuperAdminCustomerService::create` for the contract part.
- Customers and other staff roles cannot reach these routes (403).
- No new PII. Rate limit `throttle:30,1` on PATCH and DELETE. One `Log::info` line per write, one `Log::warning` per sync takeover.

**Configuration required**: none.

**Critical test scenarios** (backend suites run on an isolated test database, never the shared `ticketing_system`):
- Backfill: rows with `equipment_uid`, a seeded `SW-5-LIS`, a Super Admin `SW-5-OIMCCS7R`, and a plain CRMS row become `cms`, `seed`, `manual`, `crms`. Verifies **AC-1**
- Each writer (Super Admin create, CMS sync, CRMS store, seeding command, lazy seeding) writes its own source, never the default. Verifies **AC-2**
- Create with no dates gives `No Contract`; one date only gives 422; start after end gives 422; both dates with no code gives `MAN-<id>`; `CMS-X` gives 422; a taken code gives 409 and no machine is left behind. Verifies **AC-3**, **AC-4**
- Frontend: typing an end date before today shows `Expired`, a future start shows `Upcoming`, an end in 10 days shows `Expiring`, and save stays enabled. Verifies **AC-5**
- List and Equipment rows carry `source`, `ticket_count` and the contract dates, and the Source badges render in Title Case. Verifies **AC-6**
- Edit a manual item's name, branch and dates; the shared contract warning shows for a contract covering 3 items; clearing both dates unlinks and deletes an empty contract; a branch change moves a single item contract's branch. Verifies **AC-7**, **AC-9**
- Serial change on an item with a ticket gives `409 serial_locked`; on one without tickets it works; a taken serial gives `409 serial_taken`. Verifies **AC-8**
- Delete with zero tickets gives 204 and removes the empty manual contract; with tickets gives `409 item_has_tickets` and the ticket still exists; the button is disabled with the tooltip. Verifies **AC-10**
- PATCH and DELETE on `cms`, `crms` and `seed` items give `409 item_read_only`, and their rows show the matching note. Verifies **AC-11**
- A CMS sync row with the serial of a manual item flips it to `cms`, links the CMS contract, deletes the empty manual contract, and logs a warning. Verifies **AC-12**
- Directory: hospital with Super Admin software counts it in Equipment and health; seeded copies stay excluded; the picker still shows each seed code once. Verifies **AC-13**
- Customer token gets 403, no token gets 401, on both new routes. Verifies **AC-14**

## Build plan

Build approach: none recorded, so this assumes Tracer Bullet. The first slice carries one manual item from form to database to list with its source and contract, then the edit, delete and sync paths thicken it.

1. Migration `add_source_to_machines_table`: add the column with default `crms` and index, then backfill per AC-1 in ordered `UPDATE` statements (down drops the column). Update the `ticketing-reporting` `schema.sql` fixture. Run it in the ticket-service container only after confirming with the engineer, because it touches the shared dev database; never `migrate:fresh` there. Satisfies **AC-1**
2. Set `source` in every writer: `SuperAdminCustomerService::insertMachine` (`manual`), a new `$source` argument on `CrmsMachineSyncService::sync` passed by the CMS sync (`cms`) and `CrmsMachineSyncController` (`crms`), `CustomerAssetService::seedMissing` and `SeedCustomerSoftware` (`seed`), and `FullPlatformMockDataSeeder`. Satisfies **AC-2**
3. Thin thread: `CustomerItemService::attachContract` (create manual contract and link) called inside the create transaction; extend the create validation with the three optional fields and the pair, order and `CMS-` rules; add `source`, `ticket_count` and contract dates to the All Items list and the Equipment tab queries. Satisfies **AC-3**, **AC-4**, **AC-6**
4. Frontend thread: `contractStatusFor` in `contractStatus.js`, the contract fields and live badge in `CreateUserModal.jsx`, and the Source column in `AllItemsTable.jsx` and `EquipmentTab.jsx`. Satisfies **AC-3**, **AC-5**, **AC-6**
5. Seed filter fix: switch `seededSoftwareSql()` and the picker deduplication to `source = 'seed'`. Satisfies **AC-13**
6. Edit backend: `PATCH /superadmin/customers/items/{machineId}` in a thin controller method, `CustomerItemService::update` with the read only, serial lock, serial taken, code taken, link, update, unlink and branch follow rules, in one transaction with `lockForUpdate`. Satisfies **AC-7**, **AC-8**, **AC-9**, **AC-11**, **AC-14**
7. Delete backend: `DELETE /superadmin/customers/items/{machineId}`, `CustomerItemService::delete` with the read only and ticket rules, recounting tickets inside the lock and removing an empty manual contract. Satisfies **AC-10**, **AC-11**, **AC-14**
8. Edit and delete frontend: a shared `EditItemModal.jsx` and delete confirmation, wired from the Equipment tab rows and the All Items detail dialog, with the shared contract warning, serial lock note, disabled delete tooltip, read only notes, `Loader2` on submit, and inline errors. Add `updateItem` and `deleteItem` to `superadminCustomerService.js`. Satisfies **AC-7**, **AC-8**, **AC-9**, **AC-10**, **AC-11**, **AC-14**
9. Sync takeover: in `CrmsMachineSyncService::sync`, when the matched machine is `manual`, set the caller's source, unlink and delete the empty manual contract, and log the warning; the CMS sync then links its own contract as today. Satisfies **AC-12**
10. Gateway check: confirm the new paths sit under the existing ticket-service location in `nginx.conf` and `nginx.prod.conf` (none expected). Satisfies **AC-14**

## Migration plan

**Strategy**: one additive migration with a backfill, shipped together with the code that writes and reads `source`.
**Phases**:
1. Deploy the migration and the writer changes together, so no new row lands with a guessed source.
2. Deploy the edit, delete and frontend changes (can be the same release).
**Rollback**: the migration's `down` drops the column. Revert the code commit with it. Manual contracts created through the form stay valid 0053 contracts.
**Risks**: the backfill marks some older Super Admin created equipment as `crms`, so it becomes read only. A writer missed in step 2 produces read only rows (safe, caught by the AC-2 test). The sync takeover deletes a manual contract the Super Admin may have meant to keep (logged).

## Consequences

**Positive**:
- Coverage can be recorded in the same step as the item, and a wrong date is visible before saving.
- Hand made mistakes can be fixed or removed without touching the database.
- Synced data can no longer be edited into a state the next sync silently reverts.
- Ownership is explicit, and the directory stops hiding real software.

**Negative / tradeoffs**:
- Super Admin equipment created before this change becomes read only (the backfill can't prove it was manual).
- One contract per item means a Super Admin who wants one contract for many items still goes through the Contracts tab.
- Editing dates on a shared manual contract changes every item on it (warned, not prevented).
- Items with tickets can never be deleted, even true duplicates. Fixing those needs a merge tool that doesn't exist.
- The live badge can differ from the saved status by a day around midnight (browser date versus UTC).

**Neutral**:
- One new column and migration in ticket-service, no change in customer-service or messaging-service.
- `CrmsMachineSyncService::sync` gains a `$source` argument.
- Spec 0053's "seeded starter software" rule now rests on `source = 'seed'` instead of the serial pattern.

## Follow-up

- [ ] No scope row tracks this feature. Consider enrolling it with `/scope` so `/develop` can track progress.
- [ ] Spec 0053's AC-21 and AC-25 defect (seed filter) is fixed by AC-13 here. Note it when 0053 is verified again.
- [ ] Spec 0053 still describes a right side drawer and `ui/sheet.jsx`, but the hospital details now open in a modal (`CustomerDetailModal.jsx`). Worth updating 0053.
- [ ] A merge tool for duplicate items that already have tickets is out of scope.
- [ ] `app.timezone` is UTC while users are in the Philippines. Status flips at 8am local time. Worth a separate decision.
