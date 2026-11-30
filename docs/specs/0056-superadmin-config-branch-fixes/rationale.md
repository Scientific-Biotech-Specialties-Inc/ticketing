# 0056. Rationale: superadmin config branch scoping and export fixes

## Context

The superadmin Ticket Configuration page lets you scope categories to one branch, but that scope only exists on the config screen. `problem_categories.branch_id` holds a single nullable branch slug. `BranchCategoryService` respects it when it lists categories for a branch, but `TicketService::getFormOptions()` (the source for the intake category dropdown) selects every active category with no branch filter at all, and caches that list once for everyone (`ticket_form_options_cache_v2`). So a category made only for SBSI Makati shows up on every branch's intake form, and ticket create accepts it from anyone. The global Ticket Categories tab also lists every row, whatever its branch.

The column can only say "one branch" or "all branches". You want a category to default to all branches with the option to pick several, and a single column can't express that.

The branch picker on the config page is the app wide `BranchContext` selector (`<BranchSelector variant="banner" />`), so a pick made there changes the selection for every other screen that reads the context: the other config tabs, the admin dashboard, and Admin Reports. That's the "it switches every tab" behavior.

The number format tab shows a free text "department code" box. The server never stores it: `CreateTicketAction` already passes the ticket's real `departments.code` into the generator. The box only drives the preview, which is why it reads as confusing. Departments are global (they have no branch link), while branches have their own `code`.

Dashboard PDF export captures the DOM with html2canvas 1.4.1. Tailwind v4 compiles colors to `oklch()`, which that version can't parse, so the capture throws and the code quietly downloads a generic text PDF (`generateFallbackPdf`). You confirmed that's what you see.

The remaining items are pure UI: there's no branch filter on an organization's contracts, the branch category view uses cards with a description, and the config page won't scroll. The scroll root cause wasn't visible from a static read, so the build plan makes reproducing it the first step.

## Options considered

### Category visibility storage

**Option 1: Pivot table, empty means all (chosen).** A `problem_category_branches` row per (category, branch).
Pros: supports several branches, gives clean SQL filtering and FK integrity, and branches added later automatically see global categories. Cons: one more table, a backfill migration, and every reader of the old column has to change.

**Option 2: Keep the single `branch_id`.** Only fix the intake filter.
Pros: no migration, smallest diff. Cons: it can't express "Makati and Cebu but not Davao", which you explicitly asked for, so you'd have to duplicate categories per branch.

**Option 3: JSON `branch_ids` column.**
Pros: no new table. Cons: awkward to filter (`JSON_CONTAINS`), no FK, and the shared MySQL tooling and the analytics read guard handle plain tables more easily.

### Intake enforcement

**Option 1: Client filter plus server validation (chosen).** Return `branch_ids` with each category and validate at create.
Pros: the cache stays a single key, no extra request when the equipment changes, and the server is the real guard. Cons: the browser receives category names for other branches (low sensitivity).

**Option 2: Server filter by `?branch_id`.** Pros: the browser gets only relevant names. Cons: a refetch on every equipment change, plus a cache entry per branch.

**Option 3: Client filter only.** Pros: least code. Cons: a crafted request bypasses it.

### Number format shape

**Option 1: `PREFIX[-BRANCH][-DEPT]` filled in automatically from the ticket (chosen).** Pros: matches how the generator already works, with no data entry that the system ignores. Cons: no per branch prefix.

**Option 2: Per branch prefix plus a fixed dept code per branch.** Pros: matches a literal reading of your message. Cons: every ticket from a branch carries the same dept code even when routed elsewhere, which undoes the department segment the generator already fills in from the ticket's real department.

**Option 3: `PREFIX-BRANCH-SEQ`.** Pros: simplest. Cons: drops the department segment that's already in use.

### PDF export

**Option 1: html2canvas-pro (chosen).** Pros: one import swap, keeps a visual match with the dashboard, supports oklch. Cons: depends on a fork.
**Option 2: Data driven PDF with jsPDF.** Pros: immune to CSS changes. Cons: loses the charts and means much more code.
**Option 3: Browser print.** Pros: no library. Cons: a dialog instead of a download, and print CSS work.

### Branch picker scope

**Option 1: Local state in the Branch Configuration tab (chosen).** Pros: smallest fix, and the other screens keep their scope. Cons: the config page no longer reflects a branch picked elsewhere.
**Option 2: Shared across the Classification group.** Cons: every Classification tab would need branch behavior it doesn't have.
**Option 3: Hide the picker but keep the context.** Cons: the pick still leaks into the dashboards.

## Rationale

The category leak is a data model problem showing up as a UI bug. A single nullable column can't hold "these branches", and the one path that matters most (intake) never read it. Patching only the intake filter (Option 2) would fix today's symptom and leave "pick several branches" impossible. The pivot with "empty means all" keeps today's global categories valid with no data change (they simply have no rows), turns the existing single branch rows into exactly one pivot row each, and makes "visible to X" a plain indexed join. Putting the check in `CreateTicketAction`, after `TicketBranchResolver`, means the rule holds for every client, including ones that skip the form.

Dropping the old column instead of keeping it for a release is deliberate: two sources of truth for visibility would let the config tabs and intake drift apart, and that's exactly the class of bug being fixed. The cost is test and seeder churn, which the build plan names up front.

For the number format, the generator already pulls the department code from the ticket. The confusing box was preview only, so the honest UI reflects how the system actually works: a prefix plus toggles for segments that fill in automatically, with sample dropdowns that are clearly preview only. Adding the branch code the same way covers what you asked for (prefix and branch, then the department) without inventing a per branch department mapping that would be wrong for tickets routed across departments. It ships off so nobody's ticket numbers change on deploy.

The PDF fix targets the confirmed root cause with the smallest change. Removing the silent fallback matters as much as the library swap: the fallback is why this looked like "export doesn't work" instead of an obvious error.
