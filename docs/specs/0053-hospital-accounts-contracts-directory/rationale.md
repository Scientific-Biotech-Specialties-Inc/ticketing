# 0053. Rationale: hospital shared accounts, contracts table, and customer directory

## Context

Spec 0052 gave hospitals a real table (`customer_organizations`) and let one hospital hold many login emails. The rest of the system still treats each email as a separate customer. Tickets are visible only to `tickets.created_by`, and equipment is pickable only by `machines.client_ID`. The timeline names a customer actor by `clients.client_name`, which is the hospital name, so two St. Luke's emails both appear as "St. Luke's". messaging-service applies the same creator only rule to chat, and customer notifications go only to the creator. The scoping by individual account appears in about 15 places across ticket-service, plus messaging-service.

Contracts live as three columns on `machines` (`contract_code`, `contract_end_date`, `cms_contract_active`), written only by the CMS equipment sync. There is no start date, no way for one contract to own many items as a unit, and no way to record a contract the CMS does not send. A passed end date hides the machine from the customer's intake picker entirely, so the customer cannot even report a problem. Staff ticket modals show no contract information at all.

The Super Admin Customers page lists one row per item. With hospitals now owning many emails and many items, that page cannot answer the basic question "how is this customer doing". It also still carries an Export JSON button nobody wants.

Separately, the `branches` table carries a `region` column that the auth module (the source of branch truth, spec 0009) does not have. It's shown on the superadmin dashboard, in the branch scope dropdown and in the admin branch selector, filled from hardcoded seed values nobody maintains.

Constraints: services share one MySQL database by design, but invariant 3 forbids writing another service's tables, and spec 0052 chose REST over direct reads for customer data. The team is small, so the design must reuse the existing internal secret, Redis and provisioning paths rather than add infrastructure.

## Options considered

### Option 1: Read customer tables directly, contracts stay on machines

ticket-service and messaging-service read `clients.organization_id` straight from the shared database to widen scope (as 15 existing client name lookups already do). Contracts stay as machine columns plus a new `contract_start_date`, and the Contracts tab groups machines by `contract_code`. The directory is a single SQL query joining `customer_organizations`, `clients`, `machines` and `branches`.

**Pros**:
- Fastest to build and fastest at runtime (plain joins, no HTTP).
- No new table, no data backfill for contracts.

**Cons**:
- Deepens coupling to customer-service's schema, reversing spec 0052's direction.
- A "contract" is only an implied grouping: no place to create a manual contract with no items yet, and dates can disagree between machines of the same code.
- The directory query reaches into two services' tables at once.

### Option 2: Contracts table in ticket-service, cached REST hospital lookup, composed directory (chosen)

A `contracts` table owned by ticket-service (which owns `machines`), backfilled from the machine columns, which are then dropped. Hospital membership comes from one customer-service internal endpoint, cached in Redis for 300 seconds and failing closed. The directory is assembled by ticket-service from a customer-service hospital page plus a grouped `machines` and `contracts` aggregate.

**Pros**:
- Respects service ownership and matches spec 0052's pattern.
- Contracts become real entities with dates, coverage and a manual path.
- One status rule, one scope service, reused across every customer path.

**Cons**:
- More moving parts: a cache, invalidation and an HTTP hop on customer requests.
- The directory needs two calls and is slower than a join.
- A destructive column drop in the same release.

### Option 3: Hospital as the owner everywhere

Add `organization_id` to `tickets` and `machines` and scope everything by it directly, with contracts as in Option 2.

**Pros**:
- Scope is a simple indexed column, with no lookup per request.
- Clean long term model.

**Cons**:
- Requires backfilling hospital ids into every ticket and machine and keeping them in sync when accounts move between hospitals.
- Touches every ticket creation path and the CRMS, CMS and PRS syncs.
- The engineer chose to keep `client_ID` as "registered by" and widen scope instead.

## Rationale

Option 2 fits the forces best. The ownership boundary is the decisive one. Spec 0052 already chose REST for customer data, and reading `clients` from new code would undo that while the team is still paying it down. A single cached lookup (`HospitalScope`) keeps the cost low: one HTTP call per customer per 5 minutes, and it fails closed, so an outage shrinks access instead of widening it.

Contracts needed to become a real table because the engineer asked for "status, dates, covered items" and manual contracts. Neither can be expressed by grouping machine columns: a manual contract can exist before any item is attached, and a contract's dates belong to the contract, not to each machine. Putting the table in ticket-service keeps it next to `machines`, so the item to contract link is a real foreign key. The engineer chose to drop the legacy columns now rather than keep them for a release. That buys a clean schema at the cost of a loud failure if a reader is missed, which the build plan's full grep and the tests are there to catch.

Option 3 is the better model for day 730, but it requires rewriting every ticket and machine writer and keeping `organization_id` in sync with account moves. The engineer kept `client_ID` as "registered by". Widening scope through `HospitalScope` gets the same user facing behavior with a fraction of the change, and leaves Option 3 open later.

Decisions made by the architect, not asked:
- **Fail closed on lookup failure** (runner up: deny the request with 503). Customers keep working on their own tickets during a customer-service outage.
- **Session revoke by deleting Passport tokens** (runner up: a status check per request). It reuses the code already at `AuthController` line 402 and costs nothing per request.
- **Cache invalidation from ticket-service only.** Every provisioning path (superadmin create, CRMS sync, CMS sync) runs in ticket-service, so it knows when membership changes. The 300 second TTL covers anything else.
- **Region: edit the old migrations and add a guarded drop.** The engineer asked to edit the migrations and seeder and to rerun. Editing keeps fresh databases clean, and the guarded drop handles existing ones without `migrate:fresh`, which would wipe the shared `ticketing_system` database.
- **Primary email = oldest active account.** The engineer said all emails are equal unless deactivated, so primary is derived for display only, with no new column.
- **Contract status: Upcoming sits between Active and No Contract** in the health order. A future contract is better than none but is not coverage today.
- **Cross check fixes (applied on the engineer's approval):** inactive accounts are rejected at every sign in path, because the existing login code never checked `clients.status` and token revoke alone would only log the user out until the next login. The hospital scope list was extended to attachment, CSAT and machine edit guards. Starter software is deduplicated and left out of directory math. The CMS approval check is kept. Hospital ids are set on contracts only when empty, and contracts shared across hospitals are flagged. Cache clearing is limited to real membership changes, with a shorter TTL in messaging-service. Branch scoped lookups use a POST body. The legacy column drop is split into its own guarded migration. The health headline ranks No Contract above Active. Contract writes lock rows.
- **Notification participants differ by source.** ticket-service cannot see chat senders and messaging-service should not read audit logs, so each service uses the participants it owns. Recorded as a follow up.
