# 0056. Superadmin ticket configuration branch scoping and dashboard export fixes

**Date**: 2026-11-29
**Status**: In Progress

## Summary

This spec fixes a batch of superadmin problems that share one root cause: branch scope doesn't work the way the screens suggest. A category you add for one branch (SBSI Makati) shows up for every branch. The branch picker on the config page leaks into every other tab. The ticket number screen asks for a department code that never gets used. You'll fix this with a small pivot table (a link table that says which branches can see a category, where no rows means all branches), a branch picker that is local to one tab, a simpler number format (prefix, then an optional branch code and department code, both filled in automatically from the ticket), and a few UI fixes: a list view, scrolling, a contract branch filter, and a working PDF export without CSV.

## Requirements

**User stories**:
- As a superadmin, I want a category I scope to SBSI Makati to appear only for SBSI Makati tickets, so other branches don't see categories that aren't theirs.
- As a superadmin, I want new categories to default to all branches, with the option to pick specific branches, so I can share a category across some branches but not all.
- As a superadmin, I want the branch I pick in Branch Configuration to stay in that tab, so other config tabs and the dashboards keep their own scope.
- As a superadmin, I want the ticket number settings to be just a prefix plus optional branch and department segments that fill in automatically, so I'm not typing a code the system ignores.
- As a superadmin or branch admin, I want Export to give me a real PDF or Excel of my dashboard, with no CSV option.
- As a superadmin, I want to filter an organization's contracts by SBSI branch.

**Acceptance criteria**:

*Branch picker scope (item 1)*
- **AC-1**: On `/ticketing/superadmin/config/*`, the only branch picker is inside the Branch Configuration tab, and it is held in that page's local state. Changing it does not change `BranchContext` (the app wide branch selection), so the other config tabs, the superadmin dashboard, the admin dashboard and Admin Reports keep whatever branch they had before.
- **AC-2**: Leaving the Branch Configuration tab and coming back within the same page visit keeps the branch you picked. A fresh page load starts at the first active branch, not at "All Branches".

*Dashboard export (items 2, 3)*
- **AC-3**: On the superadmin dashboard (`SuperAdminDashboard.jsx`) and the branch admin dashboard (`AdminDashboard.jsx`), Export → PDF downloads a PDF that is an image of the dashboard as shown (KPIs and charts), not the generic fallback page. It works with Tailwind v4 `oklch()` colors.
- **AC-4**: Export → Excel downloads an `.xlsx` with the rows for the active view on both dashboards (overview, departments, employees, predictive where applicable), labeled with the current branch and date range.
- **AC-5**: The Export menu on both dashboards offers only PDF and Excel. No CSV item remains, and `handleExportCsv` plus the now unused `exportAnalyticsToCsv` and `exportPredictiveToCsv` imports are removed from those pages. If nothing else imports the CSV helpers, they are deleted from `reportExportUtils.js`.
- **AC-6**: If the PDF capture still throws, you see an error toast ("Couldn't create the PDF. Try again or use Excel.") instead of a silently downloaded generic document. The text fallback PDF is removed.

*Contracts branch filter (item 4)*
- **AC-7**: The Contracts tab inside an organization's detail modal has a branch filter above the list with these options: "All branches" (the default), each active SBSI branch, and "No branch". It filters the already loaded contracts on the client by `branch_id`. An empty result shows "No contracts for this branch."

*Category branch visibility (items 5, 8)*
- **AC-8**: Each ticket category has a visibility set. No rows in `problem_category_branches` means every branch can see it. One or more rows means only those branches can.
- **AC-9**: The Add Category modal and the Edit Category modal have a "Visible in" control: an "All branches" toggle (on by default), and when it's off, a checkbox list of active branches where at least one must be chosen. From the Ticket Categories tab the modal opens with All branches on. From Branch Configuration, with branch X selected, it opens with All branches off and only X checked. You can change it either way.
- **AC-10**: `GET /api/ticket-form-options` returns every active category with a `branch_ids` array (empty means all), in both `problem_categories` and `category_options`, plus `default_branch_id` (the configured default branch, as a slug) and, for a logged in employee, `effective_branch_id` (that employee's branch, normalized to a slug on the server, else `default_branch_id`). The staff internal ticket form (and the CS create modal) shows only categories whose `branch_ids` is empty or contains `effective_branch_id`. When the selected category isn't visible, it resets to empty and the field shows "Pick a category available for this branch." The customer form has no category picker (the server picks Service or Software from the asset type), so it gets no client filter.
- **AC-10a**: System default categories (`is_system_default = true`, which includes the Service and Software categories the customer path picks) are always visible to every branch. In the modals the "Visible in" control is disabled for them, showing "Always all branches", and the API rejects `branch_ids` for them (422 `branch_ids: "System categories are always visible to every branch."`).
- **AC-11**: Every ticket create path checks visibility after branch resolution, through one shared `CategoryVisibilityService::assertVisible($categoryId, $branchSlug)`: `CreateTicketAction` (customer and AI escalation), `TicketService::createExternalTicket`, and `TicketService::createInternalTicket` (staff form). It fails with 422 `problem_category_ID: "This category is not available for the selected branch."` when the category has visibility rows and none match the branch from `TicketBranchResolver`. The PRS integration (`PrsTicketService::create`) turns the same failure into `PrsRequestException` with code `CATEGORY_NOT_AVAILABLE`.
- **AC-11a**: Staff reclassification (`TicketController` reclassify/update, when `problem_category_ID` changes) runs the same check against the ticket's stored `branch_id` and returns the same 422.
- **AC-12**: Narrowing a category's visibility never touches existing tickets. Tickets that already use the category keep it, show it, and still count in reports.
- **AC-13**: The Branch Configuration category view for branch X lists exactly the categories visible to X (the ones visible to all, plus those whose rows include X). Categories scoped only to other branches never appear.
- **AC-14**: Category names are unique by lowercase name across the whole table, checked on every create and rename: both category tabs, plus the category row that creating a machine category inserts (`SuperAdminConfigController` around line 265, which creates a global row with no visibility rows). The error is 422 `category_name: "A category with this name already exists."`. Duplicates already in the data are left as they are.
- **AC-15**: A dedicated `TicketCacheService::forgetFormOptions()` runs after every category or visibility write. The cache key becomes `ticket_form_options_cache_v3` in ticket-service (reader and forget) and in `employee-service/app/Services/TicketCacheService.php`, so a new or rescoped category shows on the intake form on the next request.

*Branch category list (items 6, 9 description)*
- **AC-16**: Branch Configuration shows categories as a table (list), not cards, with the columns Name, Visible in ("All branches" or the comma separated branch names), Status (an Active/Inactive badge in Title Case), Tickets (the count for the selected branch), and Actions (edit, activate or deactivate, delete).
- **AC-17**: The description field is removed from the UI everywhere: no list column, no field in the add/edit modals on either tab, and the API no longer requires it. The DB column stays and is left alone.

*Scrolling (item 7)*
- **AC-16a**: The Tickets count is for the selected branch only, even when the category is visible to several branches.
- **AC-18**: Every Ticket Configuration tab scrolls vertically when its content is taller than the viewport, using the mouse wheel, trackpad and keyboard (PageDown, Space). This holds after opening and closing any modal on the page.

*Ticket number format (item 9)*
- **AC-19**: The Number Format tab has these settings: Prefix (required, letters and digits, 1 to 10 characters), "Include branch code" toggle, "Include department code" toggle, Date segment, and Digit length. The free text department code input is gone.
- **AC-20**: The generated number is `PREFIX[-BRANCHCODE][-DEPTCODE][-DATE]-SEQ`. BRANCHCODE is the uppercase `branches.code` of the ticket's resolved branch. DEPTCODE is `departments.code` of the ticket's department (unchanged from today). Any segment whose value is missing is left out. In all three create paths (`CreateTicketAction`, `createExternalTicket`, `createInternalTicket`), branch resolution and the visibility check move above number generation. The caller looks up `branches.code` for the resolved slug and passes it as a new last param: `generateNextTicketNumber(?string $departmentCode, ?DateTimeInterface $date = null, ?string $branchCode = null)`.
- **AC-21**: `includeBranchCode` defaults to `false`, so ticket numbers don't change on deploy until you turn it on.
- **AC-22**: The live preview has two sample dropdowns, "Sample branch" (active branches with a code) and "Sample department" (departments with a code). Their only job is to render the preview, and they are never saved. Each one is disabled when its segment toggle is off.

## Decision

**Chosen option**: Fix in place on each surface, with a `problem_category_branches` pivot table (an empty set means all branches) as the single source of category visibility, enforced on the server at ticket create.

You keep the existing endpoints and screens. You make branch scope real in the data layer and the intake path, and you take the global `BranchContext` off the config page.

**Implementation skills**: `laravel-microservice` (`.claude/skills/laravel-microservice/`) · `react-frontend` (`.claude/skills/react-frontend/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

**Data model sketch** (target, confirmed):

| Table | Change | Fields |
|---|---|---|
| `problem_category_branches` (new, written only by ticket-service) | Pivot. No rows for a category means all branches | `id` bigIncrements PK · `problem_category_id` unsignedBigInteger, FK → `problem_categories.problem_category_ID`, cascade on delete · `branch_id` string(64) NOT NULL, the branch slug (same convention as `tickets.branch_id`) · timestamps · unique (`problem_category_id`, `branch_id`) · index (`branch_id`) |
| `problem_categories` | Copy every non null `branch_id` into the pivot, normalizing it to a real `branches.slug` (match on slug, id, code or name, the same rules as `TicketBranchResolver`). Log and skip any value that matches no branch. Then drop the column. `down()` adds the column back and restores the lowest slug per category from the pivot, logging every category that had several branches | `description` stays, unused by the UI |
| Number format setting (existing JSON config in `TicketConfigurationService`) | Add `includeBranchCode` bool, default `false`. Remove `deptCode` from the frontend cache and payload (the server never stored it) | `prefix`, `includeBranchCode`, `includeDeptCode`, `dateSegment`, `digitLength` |

`problem_categories.problem_category_ID` is `bigIncrements` (unsigned bigint), so the FK is `unsignedBigInteger`. Name uniqueness lives in application code only: the existing duplicates rule out a DB unique index, and a race between two simultaneous creates is accepted (superadmin only, low volume).

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/superadmin/config` | GET | none | `ticket_categories[]` now includes `branch_ids: string[]` and no longer needs `description` | superadmin | 401, 403 |
| `/api/superadmin/ticket-categories` | POST | `name` (req), `branch_ids: string[]` (optional, empty or omitted means all; each must exist in `branches.slug` and be active), `is_active` | created category with `branch_ids` | superadmin | 422 duplicate name, 422 unknown branch |
| `/api/superadmin/ticket-categories/{id}` | PUT | `name`, `branch_ids` (when present, replaces the set inside one transaction), `is_active` | updated category with `branch_ids` | superadmin | 404, 422 |
| `/api/superadmin/branches/{branchId}/categories` | GET | path `branchId` (slug) | categories visible to that branch, each with `branchIds`, `visibleIn` names, `ticketCount` for that branch | superadmin | 404 unknown branch |
| `/api/superadmin/branches/{branchId}/categories` | POST | `category_name` (req), `branch_ids` (optional, defaults to `[branchId]` when omitted), `is_active` | created category plus the refreshed branch list | superadmin | 422 |
| `/api/superadmin/branches/{branchId}/categories/{id}` | PUT/PATCH | `category_name`, `branch_ids`, `is_active` | updated plus list | superadmin | 404, 422 |
| `/api/ticket-form-options` | GET | none | `problem_categories` and `category_options` each with `branch_ids`, plus `default_branch_id`; `effective_branch_id` when the caller is an employee (added after the cached block, never cached) | optional subsystem auth (unchanged) | none |
| ticket create (customer, internal, PRS, existing routes) | POST | unchanged (the customer route still derives the category on the server) | unchanged | unchanged | new 422 on `problem_category_ID` when the category isn't visible for the resolved branch; PRS gets `CATEGORY_NOT_AVAILABLE` |
| ticket reclassify/update (existing) | PUT/PATCH | `problem_category_ID` | unchanged | unchanged | new 422 when the new category isn't visible for the ticket's branch |
| number format config (existing get/update routes) | GET/PUT | adds `includeBranchCode: bool` | echoes it back | superadmin | 422 bad prefix |

`description` becomes `nullable` and is ignored on both category endpoints. Old clients that still send it don't fail.

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| Config page branch picker | selected branch | local `useState` in `SuperAdminTicketConfig.jsx`, seeded from the first entry of `GET /api/superadmin/branches` |
| Branch category list | Visible in names | pivot rows joined to `branches.name`; "All branches" when no rows |
| Branch category list | Tickets count | existing `categoryTicketCounts($ids, $branchSlug)` |
| Customer create category | category | `CustomerAssetService::categoryIdFor(asset_type)` (unchanged); prefers the system default row; always visible per AC-10a |
| Internal form category filter | effective branch | `effective_branch_id` from form options: the employee's `branch_id ?? branch` run through `TicketBranchResolver`'s slug normalization (make `toSlug` public), else `default_branch_id` |
| `default_branch_id` | slug | `config('services.tickets.default_branch')` through the same normalization |
| Create validation | final branch | `TicketBranchResolver::resolve()` output, now computed before number generation in all three create paths |
| Reclassify validation | branch | the ticket's stored `tickets.branch_id` |
| Ticket number BRANCHCODE | branch code | `branches.code` where `slug` = resolved branch, looked up by the caller and passed as the new last param `$branchCode` |
| Ticket number DEPTCODE | dept code | `departments.code` of the ticket's department (unchanged) |
| Number format preview | sample branch / dept codes | `GET /api/superadmin/branches` (`code`) and the departments list already loaded on the page (`code`); never saved |
| Contracts filter options | branches | the `branches` prop already passed to `ContractsTab` |
| Dashboard Excel/PDF | data and labels | `dashboardData` / `analyticsData` already in page state; `exportLabel` (range plus branch name) |

**Key invariants**:
- A category with zero pivot rows is visible to every branch, including branches created later.
- A category with pivot rows is accepted at ticket create only when the resolved branch slug is one of them. This is enforced on the server, so the client filter is a convenience, not the guard.
- Pivot rows only ever reference active branch slugs at write time. Deactivating a branch later leaves its rows in place, which is harmless.
- Replacing a category's visibility set is atomic (one DB transaction for delete plus insert).
- The config page never calls `setSelectedBranchId` / `selectBranch` from `BranchContext`.
- Ticket number generation stays inside the existing global sequence and collision retry loop. The branch segment only adds a part.

**Security model**: All category and number format writes stay superadmin only (the existing `checkSuperAdmin`). Form options stays readable as it is today and leaks nothing new (category names were already public to the intake form; `branch_ids` are slugs). Create validation closes the gap where a crafted request could file a ticket under a category hidden for that branch. No PII, no compliance scope.

**Configuration required**: none new. It reuses `services.tickets.default_branch`.

**Critical test scenarios**:
- Happy path: create category "Makati Only" with `branch_ids: ["sbsi-makati"]`. Form options shows it with that set. A Makati employee can file an internal ticket under it, a Cebu employee gets a 422, and PRS gets `CATEGORY_NOT_AVAILABLE`. Verifies **AC-8**, **AC-10**, **AC-11**.
- System default: `branch_ids` sent for the Service category gets a 422, and a Cebu customer equipment ticket still files under Service. Verifies **AC-10a**.
- Reclassify: moving a Cebu ticket to "Makati Only" gets a 422. Verifies **AC-11a**.
- Order: with `includeBranchCode` on, the number's branch code matches the resolved branch (equipment branch, not the default). Verifies **AC-20**.
- Default all: create without `branch_ids`, and every branch sees it in Branch Configuration and in intake. Verifies **AC-8**, **AC-9**, **AC-13**.
- Narrowing: an existing Cebu ticket under a category, after the category is narrowed to Makati, still shows the category and still counts. Verifies **AC-12**.
- Cache: rescope a category, and the next form options call reflects it. Verifies **AC-15**.
- Migration: seed a category with legacy `branch_id = 'sbsi-makati'`, migrate, and it ends up with exactly one pivot row; a NULL one ends up with none. Verifies **AC-8**.
- Duplicate name across branches gets a 422. Verifies **AC-14**.
- Number: with `includeBranchCode` on, a Makati ticket in the Service dept gets `TKT-MKT-SVC-0042`; a branch without a code gets `TKT-SVC-0043`; with it off, numbers are unchanged. Verifies **AC-20**, **AC-21**.
- Frontend: switching the branch in Branch Configuration leaves `BranchContext.selectedBranchId` unchanged (the test asserts the context value). Verifies **AC-1**.
- Frontend: the Export menu renders PDF and Excel only, and the PDF handler calls the html2canvas-pro based capture. Verifies **AC-3**, **AC-5**.
- Frontend: ContractsTab filter "No branch" shows only contracts with a null `branch_id`. Verifies **AC-7**.
- Auth: a non superadmin calling POST `/superadmin/ticket-categories` with `branch_ids` gets a 403. Verifies **AC-9**.

## Build plan

No build approach is recorded for this feature, so this assumes end to end slices (Tracer Bullet). Each slice ships on its own, and the riskiest one (category visibility) goes first.

**Slice A: category visibility, end to end**
1. Migration: create `problem_category_branches`, backfill from `problem_categories.branch_id`, drop the column, write a reversible `down()`. Log any lowercase name duplicates that already exist. Satisfies **AC-8**, **AC-14**
2. Add a `CategoryVisibilityService` (in `app/Services/`) with `branchIdsFor($ids)`, `visibleTo($categoryId, $branchSlug)`, `replace($categoryId, array $slugs)`, plus a scope helper for "visible to branch X" queries. This keeps the controllers thin. Satisfies **AC-8**, **AC-13**
3. Rewrite every reader of `problem_categories.branch_id`: `BranchCategoryService` (list, create, update, delete, the name checks around lines 194 and 257, saveSlaPolicy, resetBranchToDefaults, categoryTicketCounts), `CustomerAssetService::categoryIdFor` (prefer the system default row), `database/seeders` (`TicketReferenceSeeder`, `FullPlatformMockDataSeeder`) and the tests that insert `branch_id` (for example `BranchCategoryTest`). `grep -rn "branch_id" services/*/tests services/*/database/seeders` after the migration should leave no `problem_categories` hits. Check that older migrations' `down()` methods still guard with `hasColumn`. No other service reads this column (verified). Satisfies **AC-13**
4. Extend `SuperAdminConfigController` create/update/list (including the machine category sync insert and the name checks at lines 84 and 144) and `BranchCategoryController` store/update to accept and return `branch_ids`. Validate against active `branches.slug`, reject `branch_ids` for system defaults, apply lowercase global name uniqueness, make `description` nullable and ignored. Satisfies **AC-9**, **AC-10a**, **AC-14**, **AC-17**
5. `TicketService::getFormOptions`: add `branch_ids` to `problem_categories` and `category_options`, plus `default_branch_id`. Add `effective_branch_id` in `TicketController::formOptions` after the cached block. Rename the key to `ticket_form_options_cache_v3` in ticket-service and employee-service, and add `forgetFormOptions()`, called from every category or visibility write. Satisfies **AC-10**, **AC-15**
6. All create paths: in `CreateTicketAction`, `createExternalTicket` and `createInternalTicket`, move branch resolution above number generation and call `assertVisible`. Map the failure to `PrsRequestException('CATEGORY_NOT_AVAILABLE')` in `PrsTicketService`. Add the same check to reclassify/update. Satisfies **AC-11**, **AC-11a**, **AC-12**
7. Frontend staff internal form and CS create modal: filter by `effective_branch_id` and reset a stale selection (check which of `problem_categories` / `category_options` each form reads). Satisfies **AC-10**
8. Shared `CategoryFormModal` used by both tabs: "Visible in" control with All on by default (or the current branch preselected from Branch Config), and no description field. Satisfies **AC-9**, **AC-17**
9. Feature tests (`BranchCategoryTest`, plus a new `CategoryVisibilityTest`) and frontend tests for the scenarios above. Run them only against an isolated test DB, never the shared `ticketing_system`. Satisfies **AC-8** to **AC-15**

**Slice B: config page UI**
10. Replace `useBranch()` and `<BranchSelector variant="banner" />` on `SuperAdminTicketConfig.jsx` with a local branch state plus a local select fed by `GET /api/superadmin/branches`, defaulting to the first active branch. Remove the global scope banner, then retest every `isGlobalBranchScope` path. Satisfies **AC-1**, **AC-2**
11. Branch Configuration categories: replace the card grid (around line 10066) with a table using the AC-16 columns, built on the existing table primitives and design tokens. Satisfies **AC-16**, **AC-17**
12. Scrolling (time boxed investigation, no root cause known yet; if it runs past half a day, stop and hand it to `/debug`): reproduce on each tab (check the layout's main container for `overflow-hidden` or a fixed height, and any modal that leaves `body` scroll locked). Fix the root cause at the layout or page container, not with per tab patches. Add a regression test where you can, otherwise a `/check verify` step. Satisfies **AC-18**

**Slice C: number format**
13. Backend: add `includeBranchCode` to `TicketConfigurationService` get/update/defaults, add the last param `?string $branchCode = null` to `generateNextTicketNumber()`, and pass the resolved branch's code from all three create paths (resolution already moved up in step 6). Satisfies **AC-20**, **AC-21**
14. Frontend: rebuild the Number Format tab with the AC-19 fields and the AC-22 sample dropdowns. Remove `deptCode` from the defaults, the localStorage cache, validation and the payload. Satisfies **AC-19**, **AC-22**
15. Tests: generator unit cases (both segments, missing branch code, toggle off), plus a frontend preview test. Satisfies **AC-20** to **AC-22**

**Slice D: dashboards and contracts**
16. `npm i html2canvas-pro`, switch the import in `reportExportUtils.js`, and remove `html2pdf.js` from `package.json` (nothing imports it). Replace `generateFallbackPdf` with a thrown error that both dashboards catch and show as a toast. Satisfies **AC-3**, **AC-6**
17. Remove the CSV menu items, handlers and imports from both dashboards, and delete the CSV helpers if nothing else uses them. Check that Excel works for each tab on both dashboards and fix any data shape mismatch you find. Satisfies **AC-4**, **AC-5**
18. `ContractsTab.jsx`: add the branch filter select and the empty state, plus a test. Satisfies **AC-7**

## Consequences

**Positive**:
- Branch scoped categories actually stay scoped, and the server enforces it, so a crafted request can't bypass it.
- One visibility model serves both config tabs, so the Ticket Categories tab and Branch Configuration can't disagree.
- The config page stops changing the dashboards' branch behind your back.
- The number format screen only asks for things that actually affect the number.

**Negative / tradeoffs**:
- Dropping `problem_categories.branch_id` touches several services' tests and seeders. Any reader you miss breaks loudly (SQL error), not silently, which is the better failure, but it's real churn.
- Global name uniqueness means two branches can no longer each have their own "Network" category. They share one and scope it to both.
- System default categories (Service, Software) can't be branch scoped. That's deliberate, because the customer path depends on them.
- Moving branch resolution above number generation touches three create paths at once. This is the riskiest code change here, so the tests have to cover every path.
- A new frontend dependency (html2canvas-pro) replaces a widely used one. It's a fork, so watch its maintenance.
- `SuperAdminTicketConfig.jsx` is about 11.8k lines. These edits add risk to an already oversized file.

**Neutral**:
- `problem_categories.description` remains in the DB, unused.
- `includeBranchCode` ships off, so the number changes only when you turn it on.

## Migration plan

**Strategy**: single deploy, reversible migration.
**Phases**:
1. Deploy the migration plus Slice A code together (the code reads the pivot only, and the migration backfills before dropping).
2. Slices B, C and D have no schema change and can ship in any order.

**Rollback**: `php artisan migrate:rollback` restores `branch_id` from the pivot. Categories scoped to several branches keep only their lowest slug (`down()` logs each one). Revert the Slice A code in the same rollback.
**Risks**: an old ticket-service instance still running during the deploy reads the dropped column (no other service reads it). Legacy `branch_id` values that aren't valid slugs get skipped during backfill (logged). Run the full `laravel.yml` matrix before merging.

## Follow-up

- [ ] `SuperAdminTicketConfig.jsx` is around 11.8k lines. Consider splitting each tab into its own component in a separate refactor spec, which would also make bugs like the scroll and branch leak easier to find.
- [ ] Decide later whether Admin Reports should get the same local branch scope treatment (it currently shares `BranchContext` with the dashboards on purpose).
