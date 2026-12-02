# 0053. Hospital shared accounts, contracts table, and customer directory

**Date**: 2026-11-29
**Status**: In Progress

## Summary

One hospital can now have many login emails. This spec makes those emails work as one team. Every email of a hospital sees and can act on all of its tickets and equipment, and the timeline and chat say exactly which email did what. Contracts get a real table (one contract covers many items, with start and end dates and an Expiring warning). The contract shows in every ticket modal, and the Super Admin Customers page becomes a one row per hospital directory with a detail drawer. Two cleanups ride along: the `region` column leaves the branches table and every screen, and Export JSON leaves the Customers page.

## Requirements

**User stories**:
- As a Super Admin, I want branches to carry only what the auth module has, so that no screen shows a region nobody maintains.
- As a Super Admin, I want one row per hospital, with its emails, equipment and contract health, so that I see each customer at a glance.
- As a Super Admin, I want a hospital drawer with Equipment, Contracts and Emails / Users tabs, so that I can manage one customer in one place.
- As a Super Admin, I want to create manual contracts and attach items to them, so that coverage exists even when the CMS does not send it.
- As a Super Admin, I want to deactivate one hospital email, so that a person who left loses access without affecting the others.
- As a hospital user, I want to see and follow every ticket my hospital filed, so that I can pick up what a colleague started.
- As CS staff, I want the timeline and chat to show which hospital email acted, so that I know who I am talking to.
- As CS staff, I want the ticket modal to show the item's contract status and details, so that I know at once whether the work is covered.

**Acceptance criteria**:

*Part A: region removal*
- **AC-1**: The `branches` table has no `region` column. A new guarded migration drops it on existing databases. The original create migrations (`2026_10_05_000001`, `2026_10_05_000003`), the SBSI seed migration (`2026_11_12_000001`) and `FullPlatformMockDataSeeder` no longer mention `region`, so a fresh database never creates or fills it.
- **AC-2**: No API response carries `region` for a branch. That covers `BranchPriorityController` (list and auth sync), `BranchPriorityService`, `BranchCategoryController` (including the `All Regions` pseudo row, which is removed), `CrmsMachineSyncController`, `SuperAdminDashboardService`, `TicketDashboardService` and the shared `packages/ticketing-reporting/src/BranchScope.php`. The `Branch` model drops it from `$fillable`. The test fixtures `packages/ticketing-reporting/tests/fixtures/schema.sql` and `parity_seed.sql` drop it too, so analytics and parity tests match production.
- **AC-3**: No screen shows region. The Super Admin dashboard branch table loses its Region column, its sort option and its region search. `BranchScopeSelect` shows only the code under each name. `BranchSelector` (the admin and branch views) shows no region in titles or labels. `BranchContext`, `branchConfig.js` and the `dashboardAnalyticsService.js` branch mappings drop the field.

*Part B: Export JSON*
- **AC-4**: The Customers page (`/ticketing/superadmin/customers`) has no Export JSON button. `handleExportJson` and its toast are removed.

*Part C: contracts*
- **AC-5**: A `contracts` table exists in ticket-service (fields in the data model below), and `machines.contract_id` links each item to at most one contract. The migration backfills one contract per distinct non empty `machines.contract_code` (end date = latest `contract_end_date` among its machines, `cms_active` from `cms_contract_active`, `branch_id` = the most common branch of its machines, `source = cms`). A machine with no code but an end date or a CMS flag gets its own contract coded `CMS-M<machine_ID>`. This runs as two migrations. The first creates the table, backfills and links. The second, separate and guarded, checks that every machine with legacy contract data is linked (it aborts with a clear error if the counts differ) and only then drops `machines.contract_code`, `contract_end_date` and `cms_contract_active` and fixture `schema.sql` lines.
- **AC-6**: An artisan command `contracts:link-organizations` fills `contracts.organization_id` for backfilled contracts by asking customer-service which hospital owns each contract's machines (most machines wins). It is idempotent and safe to rerun.
- **AC-7**: Contract status is derived, checked in this order (today in `config('app.timezone')`): no contract → `none`. `cms_active = false` → `expired`. `end_date` before today → `expired`. `start_date` after today → `upcoming`. `end_date` within 30 days (today through today + 30) → `expiring`. Otherwise `active` (a null `end_date` counts as active). One PHP helper (`ContractStatus::for($contract, $today)`) and one SQL `CASE` built from the same rule are the only places this lives.
- **AC-8**: The CMS equipment sync upserts the contract by `contract_code` and sets the machine's `contract_id`. A row with no `contract_code` but an end date upserts `CMS-M<machine_ID>`. Fields: `cms_active` = the existing approval and lifecycle check from `CmsEquipmentSyncService::contractActive` without its date part (approved and not inactive). Within one run, rows that share a code take `end_date` = the latest and `start_date` = the earliest seen (from the row's `start_date` when present). `branch_id` is set only when empty. `organization_id` comes from the provision result (`CrmsMachineSyncService::provisionCustomer` and `sync()` now return it) and is set only when the contract's value is null and the result is not null; a different non null hospital is logged as a mismatch, never overwritten. `source = cms`. A full CMS read sets `cms_active = false` on every CMS contract whose code it did not see. It never deletes a contract.
- **AC-9**: The customer intake picker stops hiding items with an expired contract. Every pickable item shows, and an item whose contract status is `expired` carries an `Expired contract` note. Seeded starter software (spec 0047, one copy per account) is deduplicated across the hospital by seed code, keeping the copy of the primary member (AC-21 rule). The ticket is created normally, and `tickets.contract_status_at_open` stores the item's status at that moment (null for tickets with no machine).

*Part D: contract in the ticket modal*
- **AC-10**: Staff ticket modals (the CS modal in `CSModals.jsx`, `employee/TicketDetailModal.jsx`, `employee/TicketInfoModal.jsx`) show a Contract section for tickets with a machine: a Title Case status badge (`Active`, `Expiring`, `Expired`, `Upcoming`, `No Contract`), contract code, start date, end date, days left (or `Ended N days ago`), branch, and, when it differs from today's status, `At ticket open: <status>`.
- **AC-11**: The customer ticket modal (`CustomerTicketDetailModal.jsx`) shows only the status badge and end date.
- **AC-12**: A ticket whose `contract_status_at_open` is `expired` shows an `Expired contract` badge on its row in the CS ticket list and at the top of the staff modal.

*Part E: hospital shared tickets, timeline, chat, notifications*
- **AC-13**: A customer sees, in the dashboard, the ticket list, the ticket detail, the timeline and the chat, every ticket whose `created_by` is any account (active or inactive) of the same hospital, and can do every customer action on it (reply, confirm resolution, reopen, cancel, submit CSAT feedback, download attachments, edit the ticket's machine) that the creator could. That includes the guards in `TicketAccessService` (attachment access for attachment-service), `TicketOwnershipController` (CSAT and feedback for analytics-service) and the machine edit checks in `TicketService` (`client_ID = created_by` becomes `client_ID IN memberIds`). A customer with no hospital link sees only their own tickets, as today.
- **AC-14**: The intake picker lists every pickable machine whose `client_ID` belongs to any account of the customer's hospital. `machines.client_ID` keeps meaning "registered by".
- **AC-15**: Every customer event on the timeline names the acting email: `<hospital name> (<email>)`, for example `Created by St. Luke's (nurse1@stlukes.ph)`. The timeline API adds `actor.email`. Old events show the email too, because it comes from the actor join, not the stored text.
- **AC-16**: Customer chat messages store `sender_email` (a new field on the messaging-service `messages` collection, set server side from the token), and chat bubbles from customers render `<hospital name> (<email>)`. Older messages without `sender_email` render `sender_name` as today. Any account of the hospital may post in the ticket chat.
- **AC-17**: Customer notifications from ticket-service (bell and email) go to the ticket creator plus every account of the hospital that has a customer event in `ticket_audit_logs` for that ticket, skipping inactive accounts and the actor. Chat notifications from messaging-service go to the creator plus every customer account that has posted in that ticket's chat, skipping inactive accounts and the sender.
- **AC-18**: The hospital lookup (`organization_id` plus member client ids and statuses) comes from a customer-service internal endpoint, cached in Redis per client id in each calling service: 300 seconds in ticket-service, 60 seconds in messaging-service. Each service has its own cache prefix, so ticket-service cannot clear messaging-service keys; messaging-service relies on its short TTL. ticket-service clears its keys for every member of a hospital only when a provision returns `status = created` or an account's status changes, using a fresh `customers/{id}/hospital` member list (provision calls that return `exists`, the common case in syncs, clear nothing). `TicketCacheService`, which clears customer dashboard caches on every ticket write, clears both the creator's `client_{id}` key and the hospital's `org_{organization_id}` key.
- **AC-19**: If customer-service is unreachable when the hospital lookup is needed, the customer is scoped to their own client id only (fail closed), a warning is logged, and the fallback is not cached.

*Part F: Customers directory and drawer*
- **AC-20**: The Customers page has a top toggle, **Customers** (default) and **All Items**. All Items is today's flat item table, with its Contract Status filter changed to `Active`, `Expiring`, `Expired`, `Upcoming`, `No Contract`, read from `contracts`. Type filter and serial search stay.
- **AC-21**: The Customers tab lists one row per hospital, sorted by name: Hospital / Account (hospital name plus primary email, the oldest active account, falling back to the oldest account), SBSI Branch (the branch holding most of its items, plus `+N more` when items span branches, with the full list in a tooltip), Users (account count, e.g. `3 emails`), Equipment (item count), Contract Health, and a View details action. Search matches hospital name or any account email. Pagination is server side. Seeded starter software (`asset_type = software` rows created by `CustomerAssetService` seeding) is left out of the Equipment count, the branch math and Contract Health. Accounts with no hospital link (`organization_id` null) do not appear in the directory; they show only under All Items.
- **AC-22**: Contract Health shows one headline badge for the most urgent state present (order `Expired` > `Expiring` > `No Contract` > `Upcoming` > `Active`), followed by counts of the other states over the hospital's items, e.g. `Expired · 9 Active · 1 No Contract`. A hospital with no items shows `No Contract` only.
- **AC-23**: The header branch selector scopes the directory. Under a specific branch, a hospital shows only if at least one of its items is on that branch, and counts still cover all its items. Under All Branches every hospital shows, including ones with no items.
- **AC-24**: Clicking a row (or View details) opens a right side drawer. Its header shows the hospital name, the branch (same rule as AC-21) and a **+ Create User** button that opens today's Create User modal with the hospital locked to this one (an item is still required, and the existing duplicate email, same hospital and serial checks still apply). After a create, the drawer and the directory reload.
- **AC-25**: The drawer **Equipment** tab lists every item of the hospital: Item, Brand, Type (`Service` or `Software`), Serial Number, Contract Status badge, plus the registering email.
- **AC-26**: The drawer **Contracts** tab lists every contract whose `organization_id` is this hospital or that covers any of its items (the second kind flagged `Shared with another hospital`): code, status badge, start date, end date, branch, source (`CMS` or `Manual`), and covered items (count, expandable to the item names and serials). Manual contracts can be created (code, branch, start date, end date, all required except branch; a manual code may not start with `CMS-`, which is reserved for the CMS), edited, deleted (behind a confirmation naming how many items will be left with no contract) and given items via a picker limited to this hospital's items. CMS contracts are read only, with a `Managed by CMS` note.
- **AC-27**: The drawer **Emails / Users** tab lists every account of the hospital: email, Active or Inactive badge, created date and ticket count. Each row has **Deactivate** (or **Reactivate** when inactive) behind a confirmation modal. Deactivating sets the account inactive and revokes its Passport access tokens and its custom `RefreshToken` rows at once (as `AuthController` already does near line 402). An inactive account cannot get back in: customer login (`AuthService::loginCustomer`), `/auth/refresh`, forgot password, reset and OTP all reject `clients.status = false` with the same generic `Wrong username or password` (or the normal neutral forgot password reply), so the response never reveals that the account exists. Reactivating restores login. Deactivating the last active account is allowed, and the confirmation then reads `This is the last active email for <hospital>. Nobody from this hospital will be able to sign in.`
- **AC-28**: Loading and errors follow `DESIGN.md`: skeleton rows for the directory and each drawer tab, a `Loader2` spinner only on submit and confirm buttons. If customer-service is down, the directory and the Users tab show an error state with Retry, and the Equipment and Contracts tabs still load with `Unavailable` in the email cells.

*Cross cutting*
- **AC-29**: Every new ticket-service superadmin route answers `401` without a token and `403` to any role other than superadmin. Every new customer-service route accepts only a valid `X-Internal-Secret`. Contract write routes reject a contract or item belonging to another hospital with `422`, and edits to a CMS contract with `409 cms_contract_read_only`.

## Decision

**Chosen option**: Option 2: contracts as a ticket-service table, hospital scope resolved through one cached customer-service lookup, and a hospital directory composed by ticket-service (which owns items and contracts) over customer-service (which owns hospitals and accounts).

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`) · `docker-runbook` (`.claude/skills/docker-runbook/`) · `api-testing` (`.claude/skills/api-testing/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

**Data model sketch** (target):

| Table (owner) | Column | Type | Rules |
|---|---|---|---|
| `contracts` new (ticket-service) | `id` | bigint PK | |
| | `contract_code` | varchar(64) | required, UNIQUE |
| | `organization_id` | unsigned bigint | nullable, indexed, no FK (the hospital lives in customer-service's `customer_organizations`) |
| | `branch_id` | varchar | nullable, auth branch slug, indexed |
| | `start_date`, `end_date` | date | nullable; when both are set, `start_date <= end_date` (validated) |
| | `source` | varchar(16) | `cms` or `manual`, required |
| | `cms_active` | boolean | null for manual; false = the CMS stopped listing it |
| | `created_at`, `updated_at` | timestamps | |
| `machines` (existing) | `contract_id` new | unsigned bigint | nullable, indexed, FK `contracts.id` ON DELETE SET NULL |
| | `contract_code`, `contract_end_date`, `cms_contract_active` | | dropped after backfill |
| `tickets` (existing) | `contract_status_at_open` new | varchar(16) | nullable |
| `branches` (existing) | `region` | | dropped |
| `messages` (messaging-service, MongoDB) | `sender_email` new | string | nullable; set server side for customer senders. Schemaless, so no migration needed for writes; old documents simply lack it |
| `clients`, `customer_organizations` (customer-service) | | | no change |

Relationships: hospital 1:N accounts, hospital 1:N contracts, contract 1:N machines, account 1:N machines (registering account), hospital (through its accounts) 1:N tickets.

**Contract status** (derived, never stored except the ticket snapshot): see AC-7. The SQL form, used for list filters and health counts:

```sql
CASE
  WHEN c.id IS NULL THEN 'none'
  WHEN c.cms_active = 0 THEN 'expired'
  WHEN c.end_date < :today THEN 'expired'
  WHEN c.start_date > :today THEN 'upcoming'
  WHEN c.end_date <= :today_plus_30 THEN 'expiring'
  ELSE 'active'
END
```

**API surface** (ticket-service routes sit in the existing `auth.subsystem` group under the gateway prefix `/api/ticketing/ticket`, so the gateway needs nothing new; customer-service routes are internal only):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/superadmin/customers/directory` | GET | `search`?, `branch_id`?, `page`, `per_page` (max 100) | `data`: `organization_id`, `name`, `primary_email`, `branch` (`slug`, `name`), `other_branches` (list), `user_count`, `equipment_count`, `health` (`worst`, `counts` per status); `meta` | bearer, superadmin | 401, 403, 422, 502 |
| `/superadmin/customers/organizations/{id}` | GET | | `id`, `name`, `branch`, `other_branches`, `user_count`, `equipment_count`, `health` | bearer, superadmin | 401, 403, 404, 502 |
| `/superadmin/customers/organizations/{id}/equipment` | GET | | `data`: `machine_id`, `item_name`, `brand`, `type`, `serial_number`, `contract_id`, `contract_code`, `contract_status`, `registered_by_email` | bearer, superadmin | 401, 403, 404 |
| `/superadmin/customers/organizations/{id}/contracts` | GET | | `data`: `id`, `contract_code`, `status`, `start_date`, `end_date`, `branch_id`, `branch_name`, `source`, `items` (`machine_id`, `item_name`, `serial_number`) | bearer, superadmin | 401, 403, 404 |
| `/superadmin/customers/organizations/{id}/users` | GET | | `data`: `client_id`, `email`, `status`, `created_at`, `ticket_count` | bearer, superadmin | 401, 403, 404, 502 |
| `/superadmin/contracts` | POST | `organization_id` (req), `contract_code` (req), `branch_id`?, `start_date` (req), `end_date` (req), `machine_ids`? | 201 contract | bearer, superadmin | 409 `code_taken`, 422 |
| `/superadmin/contracts/{id}` | PATCH | `contract_code`?, `branch_id`?, `start_date`?, `end_date`? | contract | bearer, superadmin | 404, 409 `cms_contract_read_only` / `code_taken`, 422 |
| `/superadmin/contracts/{id}` | DELETE | | 204 | bearer, superadmin | 404, 409 `cms_contract_read_only` |
| `/superadmin/contracts/{id}/items` | PUT | `machine_ids` (array, the full covered set) | contract with items | bearer, superadmin | 404, 409 `cms_contract_read_only` / `item_on_cms_contract`, 422 `item_not_in_hospital` |
| `/superadmin/customers/accounts/{clientId}/status` | PATCH | `active` (bool) | `client_id`, `status`, `is_last_active` | bearer, superadmin | 401, 403, 404, 502 |
| `/superadmin/customers` (existing, All Items) | GET | `contract_status` now accepts `active`/`expiring`/`expired`/`upcoming`/`none` | rows now carry `contract_id`, `contract_status` from `contracts` | unchanged | unchanged |
| `/superadmin/customers` (existing, create) | POST | unchanged; the drawer sends `organization_id` and `mode = new` | unchanged | unchanged | unchanged |
| ticket detail (existing staff and customer payloads) | GET | | adds `contract`: staff gets `code`, `status`, `start_date`, `end_date`, `days_left`, `branch_name`, `status_at_open`; customer gets `status`, `end_date` | unchanged | unchanged |
| timeline (existing) | GET | | `actor.email` added for customer actors | unchanged, scope widened per AC-13 | unchanged |
| customer-service `/api/internal/customers/{id}/hospital` new | GET | | `organization_id`, `organization_name`, `members`: `client_id`, `email`, `status`, `created_at` (empty `members` and null ids when unlinked) | `X-Internal-Secret` | 401, 404 |
| customer-service `/api/internal/organizations/for-clients` new | POST | `client_ids` (JSON array, no cap) | `data`: `client_id`, `organization_id` | `X-Internal-Secret` | 401, 422 |
| customer-service `/api/internal/organizations/directory` new | POST | `search`?, `ids`? (JSON array of hospital ids, no cap), `page`, `per_page` | `data`: `id`, `name`, `primary_email`, `user_count`, `client_ids`; `meta` | `X-Internal-Secret` | 401, 422 |
| customer-service `/api/internal/customers/{id}/status` new | PATCH | `active` (bool) | `client_id`, `status`, `organization_id`, `is_last_active` | `X-Internal-Secret` | 401, 404, 422 |
| customer-service `/api/customers/provision` (existing) | POST | unchanged | unchanged (already returns `organization_id`) | unchanged | unchanged |

**Directory read** (how ticket-service composes it without reading customer-service tables):
1. Under a specific branch, ticket-service collects the distinct `client_ID`s of non seeded machines on that branch, maps them to hospital ids through `POST /api/internal/organizations/for-clients` (a POST body, because a branch can hold more ids than the 100 id and query string limits of `by-ids` allow), and passes those as `ids` in the POST body. Under All Branches it passes no `ids`.
2. customer-service pages the hospitals (with `search` over name and account emails), returning each one's `client_ids`.
3. ticket-service aggregates `machines` left joined to `contracts` for those client ids in one grouped query (counts per status, per branch), and assembles the rows.

**Hospital scope service** (ticket-service `App\Services\HospitalScope`, mirrored in messaging-service): `memberIds(int $clientId): array` returns all member client ids (active and inactive), and `activeMemberIds()` returns active ones only. Cache key `hospital_scope:{clientId}`, TTL 300 s in ticket-service and 60 s in messaging-service. On HTTP failure it returns `[$clientId]` uncached. In ticket-service, `forget(array $clientIds)` runs only after a provision that returns `status = created` (superadmin create, CRMS and CMS syncs) and after a status change, with the member list fetched fresh from `customers/{id}/hospital`.

Places that switch from `created_by = me` to `created_by IN memberIds(me)` (non exhaustive starting list for `/develop`; grep `created_by` for customer paths): `TicketDashboardService::getCustomerDashboard` and `getCustomerFilterOptions` (cache keys change from `{createdBy}` to `org_{organization_id}` or `client_{id}` when unlinked), the customer ticket detail and action guards in `TicketService` and `TicketStateMachine`, `AuditTimelineService::getTicketTimeline`, `CustomerAssetService::pickableQuery` (`client_ID IN memberIds`, plus starter software deduplication), `TicketAccessService` (line near 46), `TicketOwnershipController` (line near 40), the machine checks in `TicketService` (lines near 1528 and 2983), `TicketCacheService` (lines near 99 to 103), and messaging-service `MessageController` (access guards near lines 187, 516 and 527; chat recipient building near lines 672, 743, 804 and 993).

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| Directory row | `name`, `primary_email`, `user_count` | customer-service `organizations/directory` (`primary_email` = oldest active account by `created_at`, else oldest) |
| Directory row | `equipment_count`, `health.counts` | `machines` left join `contracts`, grouped by status CASE, over the hospital's `client_ids` |
| Directory row | `health.worst` | derived from `counts` with the AC-22 order |
| Directory row | `branch`, `other_branches` | `machines.branch_id` most frequent (ties: alphabetical by branch name), names from `branches.name` |
| Directory scope | branch filter | `branch_id` query param from `BranchContext.selectedBranchId` |
| Equipment tab | `registered_by_email` | `/api/internal/customers/by-ids` for the machines' `client_ID`s |
| Contracts tab | `status` | AC-7 helper over `contracts` |
| Contracts tab | `branch_name` | `branches.name` on `contracts.branch_id = branches.slug` |
| Users tab | `email`, `status`, `created_at` | customer-service `customers/{id}/hospital` members |
| Users tab | `ticket_count` | `tickets` count grouped by `created_by` for member ids |
| Deactivate modal | last active warning | `members` where `status = true`, count = 1 and it is this account |
| Manual contract create | `organization_id` | drawer's hospital id (path context), sent in the body |
| Contract items PUT | allowed items | machines whose `client_ID` is in the hospital's member ids |
| CMS sync | contract `organization_id` | provision response `organization_id` |
| CMS sync | contract `start_date` | CMS row `start_date` (or `equipment.start_date`), else unchanged / null |
| Ticket create | `contract_status_at_open` | AC-7 helper on the picked machine's contract at insert time |
| Ticket modal | `days_left` | `end_date` minus today (app timezone), negative shown as `Ended N days ago` |
| Timeline | actor label, `actor.email` | `clients.client_name` and `clients.email` from the existing actor join in `AuditTimelineService` |
| Chat | `sender_email` | the authenticated customer's `email` claim, set server side in messaging-service (never trusted from the request body) |
| Notifications | client recipients | creator plus distinct `ticket_audit_logs.action_by_ID` where `actor_type` is customer for the ticket (ticket-service); creator plus distinct customer `sender_id`s in the ticket's messages (messaging-service); both filtered by `activeMemberIds` |
| Customer scope | member ids | `HospitalScope` (customer-service `customers/{id}/hospital`, cached) |
| Contract status "today" | date | `config('app.timezone')` |

**Key invariants**:
- An item belongs to at most one contract. A contract and every item it covers belong to the same hospital (enforced on write; backfilled CMS contracts may predate this and are only reported).
- CMS contracts are changed only by the CMS sync. Superadmin routes refuse to edit, delete, or move items off a CMS contract. The `CMS-` code prefix belongs to the CMS only.
- Contract delete and items PUT run in a transaction that takes `lockForUpdate` on the contract and on the affected machine rows, and recheck that no item sits on a CMS contract inside the lock, so two superadmins editing at once cannot leave an item on two contracts or steal one from the CMS.
- Contract status has one definition (AC-7), in one helper and one SQL builder.
- ticket-service never writes customer-service tables. Account status changes go through the internal endpoint.
- Hospital scope fails closed to the caller's own id.
- The timeline still reads the actor from `ticket_audit_logs` plus the existing actor join. No new audit columns.
- Ticket cache invalidation keeps using Redis `SCAN` chunking.

**Security model**:
- All new ticket-service routes are superadmin only, checked in a thin controller (`SuperAdminCustomerDirectoryController`, `SuperAdminContractController`) the same way `SuperAdminCustomerController` does. Business logic lives in `app/Services/` (`CustomerDirectoryService`, `ContractService`, `HospitalScope`).
- Customer access widens from the individual to the hospital. That's intentional. A customer of hospital A can never see hospital B's tickets, because the scope is computed server side from the token's client id, never from a request parameter.
- Deactivation revokes tokens immediately. A deactivated account still appears as a member for visibility (its old tickets stay visible to colleagues), but receives no notifications and cannot sign in.
- PII: emails now appear in the timeline and chat to other users of the same hospital and to staff. No cross hospital exposure.
- Rate limits: `throttle:30,1` on contract writes and the status PATCH, `throttle:120,1` on directory reads.
- Audit: contract writes and status changes each write one `Log::info` line (actor id, target id, action).

**Configuration required**: reuses `services.customer.url`, `services.internal.secret` (ticket-service) and `INTERNAL_SERVICE_SECRET` (customer-service). messaging-service has no customer-service URL today, so it gains:
- `CUSTOMER_SERVICE_URL` in messaging-service `.env.example` and `config/services.php` as `services.customer.url` (plus `services.customer.timeout`, default 5): base URL for the hospital lookup.
- messaging-service also needs `services.internal.secret` if it does not already send `X-Internal-Secret`.

**Frontend shape**:
- `SuperAdminCMSIntegration.jsx` becomes a shell with the Customers / All Items toggle (reuse `OriginPillToggle` styling). The existing table moves into `components/superadmin/customers/AllItemsTable.jsx`. A new `HospitalDirectoryTable.jsx` and `CustomerDetailDrawer.jsx` (tabs `EquipmentTab`, `ContractsTab`, `UsersTab`) sit beside it.
- New `components/ui/sheet.jsx` (right side drawer) built on the same primitive as `ui/dialog.jsx`, with focus trap, Escape to close and `aria-labelledby`.
- Shared `components/ticket-modal/ContractInfoCard.jsx` (props: `contract`, `variant` `staff` or `customer`), used by the three staff modals and the customer modal.
- `superadminCustomerService.js` gains `listDirectory`, `getOrganization`, `getOrganizationEquipment`, `getOrganizationContracts`, `getOrganizationUsers`, `createContract`, `updateContract`, `deleteContract`, `setContractItems`, `setAccountStatus`.
- The Create User modal accepts a `lockedOrganization` prop (hospital combobox replaced by a read only field).
- All spacing on the 8px grid, tokens from `DESIGN.md`, Lucide icons, badges in Title Case.

**Critical test scenarios** (backend suites run on an isolated test database, never the shared `ticketing_system`):
- Fresh migrate on the test database creates `branches` without `region`. The drop migration on a database that has it removes it, and rerunning is a no op. Branch endpoints return no `region` key. Verifies **AC-1**, **AC-2**
- Frontend: dashboard branch table, `BranchScopeSelect` and `BranchSelector` render no region. The Customers page has no Export JSON. Verifies **AC-3**, **AC-4**
- Backfill: two machines sharing `contract_code` become one contract with both linked. A machine with only an end date gets `CMS-M<id>`. The drop migration aborts when a machine with legacy data is unlinked, and otherwise removes the columns. Verifies **AC-5**
- Inactive account: login, refresh and forgot password all fail generically after Deactivate and work again after Reactivate. Verifies **AC-27**
- Attachment download and CSAT submit by email 2 on email 1's ticket succeed. Verifies **AC-13**
- Hospital with 3 emails sees each starter software item once in the picker, and seeded software does not count in directory Equipment or health. Verifies **AC-9**, **AC-21**
- CMS sync: an unapproved row gives `cms_active = false`. Two rows with one code keep the latest end and earliest start. A null provision hospital does not clear a contract's hospital. Verifies **AC-8**
- A contract shared by two hospitals shows in both Contracts tabs, flagged in the minority one. Verifies **AC-26**
- Two concurrent items PUTs with overlapping machines leave each machine on exactly one contract. A manual code starting `CMS-` gets 422. Verifies **AC-26**, **AC-29**
- `contracts:link-organizations` with customer-service faked sets the hospital, and a rerun changes nothing. Verifies **AC-6**
- Status helper table test: none, cms_active false, past end, future start, end in 10 days, end in 31 days, null end. SQL CASE returns the same for each. Verifies **AC-7**
- CMS sync upserts the contract, sets `start_date` when sent, links the machine, and marks unlisted contracts `cms_active = false`. Verifies **AC-8**
- Expired item is pickable with the note, and the ticket stores `contract_status_at_open = expired`. Verifies **AC-9**, **AC-12**
- Staff and customer ticket payloads carry the right `contract` shape, and modal tests render each badge and `At ticket open`. Verifies **AC-10**, **AC-11**
- Hospital scope: email 2 lists, opens, replies to and confirms email 1's ticket. A hospital B user gets 404 or 403. An unlinked customer sees only their own tickets. Verifies **AC-13**
- Picker for email 2 includes machines registered by email 1. Verifies **AC-14**
- Timeline shows `St. Luke's (email1)` for create and `St. Luke's (email2)` for a reply, including for a pre existing event. Verifies **AC-15**
- messaging-service stores `sender_email` from the token even when the body sends another, and lets a sibling post. Verifies **AC-16**
- Notifications: staff reply notifies the creator and an email 2 who acted, not email 3 who never acted, not an inactive one. Verifies **AC-17**
- Cache: second lookup hits Redis, and provision or status change clears member keys. customer-service down falls back to own id and is not cached. Verifies **AC-18**, **AC-19**
- Directory: one row per hospital, primary email rule, branch plus `+N more`, health worst and counts, branch scope hides hospitals with no item there, search by a secondary email finds the hospital. Verifies **AC-20**, **AC-21**, **AC-22**, **AC-23**
- Drawer create user with locked hospital creates the account linked to it. Verifies **AC-24**
- Equipment and contracts tabs return the right rows. Manual contract CRUD and items PUT work. A CMS contract edit gets 409, an item from another hospital gets 422, and an item on a CMS contract gets 409. Verifies **AC-25**, **AC-26**, **AC-29**
- Deactivate revokes tokens (an old token then gets 401), Reactivate restores login, and the last active warning appears. Verifies **AC-27**
- Admin role gets 403 on every new route, no token gets 401, and an internal route without the secret gets 401. Verifies **AC-29**
- Skeletons on load, spinner on confirm, customer-service down shows error with Retry and `Unavailable` cells. Verifies **AC-28**

## Build plan

Build approach: none recorded in `AGENTS.md` or the scope, so this assumes Tracer Bullet (a thin end to end thread first, then thicken). The two cleanups go first because they are small, independent and unblock nothing else.

1. Region removal backend: new migration `drop_region_from_branches_table` (guarded with `Schema::hasColumn`, down re adds a nullable string), strip `region` from the two create migrations, the SBSI seed migration and `FullPlatformMockDataSeeder`, the `Branch` model, every controller and service listed in AC-2, the shared `ticketing-reporting` package and its `schema.sql` and `parity_seed.sql` fixtures, then update their tests. Satisfies **AC-1**, **AC-2**
2. Region removal frontend plus Export JSON removal: AC-3 files and their tests, and the AC-4 button and handler. Satisfies **AC-3**, **AC-4**
3. Run the region migration: `php artisan migrate` in the ticket-service container. The engineer asked for this rerun, but it touches the shared dev database, so `/develop` confirms with the engineer right before running it and never runs `migrate:fresh` there. Satisfies **AC-1**
4. Contracts schema: migration one creates `contracts`, adds `machines.contract_id` and `tickets.contract_status_at_open`, and backfills and links. Migration two (separate, guarded) verifies every machine with legacy data is linked and then drops the three legacy columns (down re adds them and repopulates from `contracts`). Update the `ticketing-reporting` `schema.sql` fixture to match. Plus the `Contract` model, the `ContractStatus` helper and SQL builder, and `contracts:link-organizations`. Satisfies **AC-5**, **AC-6**, **AC-7**
5. Switch contract readers and writers: CMS sync upsert with the AC-8 rules (approval check, code merge within a run, `CMS-M` for codeless rows, hospital set only when null), `CrmsMachineSyncService::provisionCustomer` and `sync()` returning `organization_id`, the `CustomerAssetService` picker (no expired filter, note, starter software deduplication), the ticket create snapshot, `SuperAdminCustomerService` list derivation and the new filter values, and every other reader of the dropped columns (grep `contract_code`, `contract_end_date`, `cms_contract_active` across services, packages and frontend). Satisfies **AC-8**, **AC-9**, **AC-20**
6. Ticket modal contract: add `contract` to the staff and customer ticket payloads, build `ContractInfoCard`, mount it in the three staff modals and the customer modal, and add the expired badge in the CS list. Satisfies **AC-10**, **AC-11**, **AC-12**
7. Hospital scope thread: the customer-service `customers/{id}/hospital` endpoint, then `HospitalScope` in ticket-service, wired first into the customer ticket list and detail end to end so email 2 sees email 1's ticket. Satisfies **AC-13**, **AC-18**, **AC-19**
8. Thicken scope: customer actions, `TicketAccessService`, `TicketOwnershipController`, the machine edit checks, timeline (scope plus `actor.email` and the label), picker, dashboard cache keys and `TicketCacheService`, cache forget rules, and notification recipients in ticket-service. Satisfies **AC-13**, **AC-14**, **AC-15**, **AC-17**, **AC-18**
9. messaging-service: `CUSTOMER_SERVICE_URL` config, `HospitalScope` mirror (60 s TTL), sibling access at every guard, server side `sender_email`, chat recipients at all four recipient sites, and frontend chat bubble label. Satisfies **AC-13**, **AC-16**, **AC-17**, **AC-18**
10. Directory backend: customer-service `organizations/for-clients`, `organizations/directory` and `customers/{id}/status` (token and refresh token revoke), and the inactive account rejection in login, refresh, forgot password, reset and OTP; then ticket-service `CustomerDirectoryService` with the directory, organization detail, equipment, contracts and users reads, and the account status PATCH with cache forget. Satisfies **AC-21**, **AC-22**, **AC-23**, **AC-25**, **AC-27**, **AC-29**
11. Contract management backend: `ContractService` plus `SuperAdminContractController` (create, patch, delete, items PUT) with the hospital and CMS guards, the reserved `CMS-` prefix, the shared contract listing rule, and the locking transaction. Satisfies **AC-26**, **AC-29**
12. Directory frontend: `ui/sheet.jsx`, page toggle shell, `AllItemsTable` move, `HospitalDirectoryTable`, `CustomerDetailDrawer` with the three tabs, the locked hospital Create User, the contract form and items picker, deactivate and reactivate confirmations, and the skeleton and error states. Satisfies **AC-20**, **AC-21**, **AC-22**, **AC-24**, **AC-25**, **AC-26**, **AC-27**, **AC-28**
13. Gateway check: confirm every new path sits under the existing ticket-service location in `nginx.conf` and `nginx.prod.conf` (none expected), and add nothing for internal routes. Satisfies **AC-29**

## Migration plan

**Strategy**: additive deploys in order, with one destructive step (the legacy contract column drop, its own guarded migration that verifies the backfill first) that ships together with the code that stops reading those columns.
**Phases**:
1. ticket-service region drop migration plus the backend and frontend without region (one deploy, since code no longer reads the column).
2. ticket-service contracts migration (backfill plus drop) together with every switched reader and writer and the CMS sync change. Then run `contracts:link-organizations`.
3. customer-service new internal endpoints, then ticket-service and messaging-service hospital scope, then the frontend directory and drawer.
**Rollback**: phase 1 and 2 migrations each have a working `down` (re add `region` empty, or re add the contract columns repopulated from `contracts`). Revert the code commit with its migration. Phase 3 is additive: reverting the code returns scoping to the creator only.
**Risks**: a reader of the dropped contract columns that grep missed breaks at runtime (mitigated by the step 5 grep across all services and the frontend, and by tests). Hospitals wrongly merged by spec 0052's backfill now also share tickets, which makes that merge visible to customers. The region `down` cannot restore old values.

## Consequences

**Positive**:
- Colleagues at one hospital share tickets and equipment, and every action is attributable to the exact email.
- Contracts become first class: one contract covers many items, with real dates, an Expiring warning, and manual contracts when the CMS has none.
- Staff see coverage in the ticket modal, and expired coverage is flagged instead of hiding the customer's equipment.
- The Customers page reads like a customer directory, not an item dump.
- The branches table matches the auth module.

**Negative / tradeoffs**:
- Customer access widens. Any wrongly merged hospital now leaks tickets between two real customers, so spec 0052's merge risk is more serious.
- Every customer request may need a hospital lookup. It's cached for 300 seconds, so a newly added sibling can take up to 5 minutes to see shared tickets if a cache key is missed.
- Two notification rules (status events from audit actors, chat from chat posters) can surprise someone who only chatted and then missed a status change.
- Dropping the legacy contract columns in the same release leaves no read fallback, so a missed reader fails loudly.
- The directory composes data across two services, which is slower than a join and adds a customer-service dependency to the main view.
- Deleting a manual contract silently leaves its items with no contract.

**Neutral**:
- New `contracts` table and four migrations in ticket-service (region drop, contracts create and backfill, legacy column drop, plus edits to old ones), no schema change in customer-service.
- messaging-service gains a customer-service dependency and a new config value.
- Inactive customer accounts are now truly locked out at every sign in path, which was not true before this spec.
- The `All Regions` pseudo branch in `BranchCategoryController` disappears.

## Follow-up

- [ ] No scope row tracks this feature yet. Consider enrolling it with `/scope` so `/develop` can track progress.
- [ ] Chat only participants do not get status notifications. Revisit if hospitals complain.
- [ ] Hospital split and merge UI (wrong merges from spec 0052's backfill matter more now that tickets are shared).
- [ ] Contract history (an item moving between contracts over time) is not kept.
- [ ] `DESIGN.md` and `AGENTS.md` mention Vue, shadcn-vue and Tailwind 3.4 for `web-interface/`, while this frontend is React 19 with Tailwind v4 in `frontend/web/`. Worth reconciling with `/sync` so builders are not confused.
