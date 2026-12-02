# 0055. SuperAdmin Dashboard Shows a Chosen Subset of the Branch Admin Charts

**Date**: 2026-11-29
**Status**: Accepted

## Summary

The SuperAdmin dashboard (`/superadmin/dashboard`) shows three things, top to bottom: the KPI cards, the branch comparison table, and four of the six Branch Admin charts (Ticket Trends, SLA Compliance, Customer Satisfaction, Recurring Issues). The live activity feed and the branch volume chart were removed, because the feed listed ticket events a SuperAdmin does not act on and the chart repeated the numbers in the branch table. Showing all six made the page cluttered, and the two charts left out (Employee Performance, Workload Distribution) are per technician views that already live on `/superadmin/employees` and `/superadmin/departments`. Both dashboards draw these charts from one shared component, so the formulas and visuals cannot drift apart. This amends spec 0024 (child 1) and spec 0025 (AC-12) for the dashboard page only.

**Update (2026-11-29):** the activity feed (with its Inspect modal) and the Branch Volume vs SLA chart are removed from the page. See AC-9 and *Update: removing the activity feed and branch volume chart* under Rationale.

## Context

Two earlier specs disagree about what the SuperAdmin dashboard is. Spec 0024 (child 1) defines a separate system wide endpoint, `GET /api/ticketing/ticket/superadmin/system-dashboard`, built for branch comparison: user counts, system KPIs, a sortable branch table, and a recent activity feed. Spec 0025 (AC-12 and its rationale) says the opposite: mount the Branch Admin page, `AdminDashboard.jsx`, at `/superadmin/dashboard` so both roles "see the exact same charts", and it rejects keeping two dashboard components because they drift. The code followed 0024. `/superadmin/dashboard` renders `SuperAdminDashboard.jsx`, while `/superadmin/departments`, `/superadmin/employees`, and `/superadmin/predictive` still render `AdminDashboard.jsx`.

The visible result was that the top role saw less operational detail than the role below it. A branch admin got six charts (SLA, employee performance, ticket trends, CSAT, workload, recurring issues). The SuperAdmin got one chart (branch volume against the SLA target) plus a table. The engineer asked why the dashboards differ and what the usual approach is.

A first fix in this session added all six Branch Admin charts under the SuperAdmin view. The engineer then judged the page too cluttered: it already carries five KPI cards, a branch ranking table, a branch volume chart, and an activity feed. Per technician charts are also a poor fit across all branches combined, because they list dozens of technicians in one bar chart.

Constraints: the frontend is the React 19 SPA in `frontend/web/` with Chart.js through `react-chartjs-2`. The backend is `ticket-service` (Laravel). No new endpoint or schema is wanted. The admin dashboard endpoint (`GET /api/ticketing/ticket/admin/dashboard`) already accepts a SuperAdmin's scope (`branch` slug or id, or no branch for all branches) and the same `preset` values (`today`, `last_7_days`, `last_30_days`, `last_90_days`, `custom` with `date_from`/`date_to`) that the SuperAdmin page sends, through `BranchScope::resolve` and `ReportPeriod::resolve`.

## Requirements

**User stories**:
- As a SuperAdmin, I want the trend, SLA, satisfaction, and recurring issue charts for the whole organization or one branch, so that I can see operational health without switching to a branch admin view.
- As a SuperAdmin, I want the dashboard to stay readable, so that the charts that matter at organization level are not buried among per technician detail.
- As a Branch Admin, I want my dashboard unchanged, with all six charts.

**Acceptance criteria**:
- **AC-1**: `/superadmin/dashboard` shows an "Operational Analytics" section directly below the branch comparison table, containing exactly four charts: Ticket Trends, SLA Compliance, Customer Satisfaction, Recurring Issues, each with the same view dropdown options as on the Branch Admin dashboard.
- **AC-2**: The SuperAdmin page does not show the Employee Performance or Workload Distribution charts. Those stay reachable on `/superadmin/employees` and `/superadmin/departments`.
- **AC-3**: The four charts use the page's current range and branch filter. "All Branches" combines every branch; picking one branch narrows the charts to it. The request sent is the same `preset` / `date_from` / `date_to` / `branch` parameters the page sends to the system dashboard endpoint.
- **AC-4**: On wide screens the four charts sit in a two column grid (two rows of two); on narrow screens they stack in one column.
- **AC-5**: The Branch Admin dashboard (`/admin/dashboard`) still shows all six charts, with unchanged formulas, labels, empty states, and view options.
- **AC-6**: Both dashboards render these charts from the one shared component (`OperationalChartsGrid`); no chart code is duplicated between the two pages.
- **AC-7**: While the operational data loads, the section shows skeleton placeholders. If only the operational request fails, the section shows "Data unavailable. This section could not be loaded." and the KPI cards, branch table, and activity feed stay on screen.
- **AC-8**: When the range or branch changes quickly, the charts show the answer for the most recent selection, never a late answer for an earlier one.
- **AC-9**: The page has no "Live Recent Activity Feed", no ticket Inspect modal, and no "Branch Volume vs. SLA Target" chart. The full event history stays on the Audit Logs page; per branch volume and SLA stay in the branch comparison table. If the system dashboard request fails, the KPI strip and the branch comparison each show their own unavailable state with Retry.

## Options considered

### Option 1: Mount `AdminDashboard` at `/superadmin/dashboard` (what spec 0025 described)

One page for both roles, with the SuperAdmin defaulting to All Branches and getting a branch comparison table at the bottom.

**Pros**:
- One dashboard page to maintain; parity is automatic.

**Cons**:
- Drops the system KPIs, the branch ranking with health badges, the branch volume chart, and the live activity feed that spec 0024 built for organization oversight.
- Shows all six charts, including per technician charts that are unreadable across every branch.

### Option 2: Keep the SuperAdmin page as it was

Only the KPI strip, the branch table, one branch volume chart, and the activity feed.

**Pros**:
- Shortest page; no extra request.

**Cons**:
- The top role sees less than the branch admin: no trend over time, no SLA by department, no CSAT trend, no recurring issues view.

### Option 3: Keep the SuperAdmin page and add all six Branch Admin charts

The first fix built in this session.

**Pros**:
- Full parity with the branch view, through one shared component.

**Cons**:
- Cluttered, as judged by the engineer. Employee Performance and Workload list every technician in the organization in one chart, and both already have dedicated SuperAdmin routes.

### Option 4: Keep the SuperAdmin page and add a chosen subset of four charts through the shared component

**Pros**:
- Keeps the organization oversight sections from 0024 and adds the organization level charts the page lacked.
- One shared chart component still prevents drift (the concern that drove 0025).
- Leaves out the per technician charts, which have their own pages.

**Cons**:
- Two requests per filter change (system dashboard plus admin dashboard).
- The KPI strip and the charts come from different endpoints, so a figure like SLA compliance could disagree if either formula changes alone.

## Decision

**Chosen option**: Option 4: Keep the SuperAdmin page and add a chosen subset of four charts through the shared component.

The SuperAdmin dashboard shows its own oversight sections first, then Ticket Trends, SLA Compliance, Customer Satisfaction, and Recurring Issues from `OperationalChartsGrid`, fed by the existing admin dashboard endpoint with the page's own range and branch filter.

**Implementation skills**: `react-frontend` (`.claude/skills/react-frontend/`)

**Rule scope**: "a higher role sees a chosen subset of the lower role's charts, combined, plus its own extras" applies to SuperAdmin against Branch Admin only. Other role pairs (for example a team lead against a CS agent) decide their own case when it comes up.

## Rationale

The SuperAdmin is accountable for the whole organization, so the dashboard has to answer two questions: which branches need attention (the 0024 sections answer this) and how operations are trending across the organization (the page could not answer this). Option 4 answers both. Option 1 answers only the second and throws away working oversight features. Option 2 answers only the first.

The subset follows from what each chart adds that the page lacks. Ticket Trends is the only time series of volume. SLA Compliance adds the trend, breaches, and per department split that the single KPI percentage hides. Recurring Issues shows equipment and category patterns across branches, which only the organization view can see. Customer Satisfaction was kept by the engineer's choice, even though the Avg CSAT card shows the score, because the trend tells whether it is moving. Employee Performance and Workload were left out: across all branches they become long technician lists, and the SuperAdmin already reaches them on `/superadmin/employees` and `/superadmin/departments`.

Spec 0025's real concern was drift between two copies of the same charts. Rendering every chart from `OperationalChartsGrid` keeps that guarantee without forcing both roles onto one identical page. Reusing the admin dashboard endpoint rather than extending the system dashboard endpoint means no backend change and one place where chart figures are computed. The cost is a second request per filter change; at a 60 second server cache and a handful of SuperAdmin users, that cost is negligible, so merging the endpoints is a follow up, not a prerequisite.

**Update: removing the activity feed and branch volume chart.** A SuperAdmin does not work tickets; the escalation chain ends at the branch admin. A feed of the latest ticket events therefore showed work that belongs to someone else and gave the SuperAdmin nothing to act on (and in practice it was filled with system alert bursts). A "Needs Attention" panel of branch and system alerts was considered and set aside for now: the branch table's health ranking already flags struggling branches, and system issues have their own pages. The Branch Volume vs SLA chart drew the same per branch totals, resolved counts, and SLA percentages as the table above it. Removing both leaves each section answering a different question: the KPI cards (how are we doing), the branch table (which branch needs attention), and the four charts (how things are trending).

Layout (decided here): four charts in two rows of two, rather than three across. Three across leaves an orphan fourth chart, and Chart.js line charts at a third of the width are too narrow to read their date labels.

## Feature design

**Data model sketch**: no change. No migration.

**API surface** (existing endpoints, no change):
| Endpoint | Method | Key inputs | Key outputs used | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/ticketing/ticket/superadmin/system-dashboard` | GET | `preset`, `date_from`, `date_to`, `branch`, `force_refresh` | KPI cards, branch comparison (`recent_activity` and the `activity_limit` input were removed) | Bearer, SuperAdmin | 401, 403 |
| `/api/ticketing/ticket/admin/dashboard` | GET | the same `preset`, `date_from`, `date_to`, `branch`, `force_refresh` | `has_data`, `kpis`, `trends`, `status_distribution`, `sla`, `csat`, `recurring_issues` | Bearer, Admin or SuperAdmin | 401, 403 (Branch Admin naming another branch) |

**Component surface**:
- `OperationalChartsGrid({ dashboardData, sections, children })` in `frontend/web/src/components/admin/OperationalChartsGrid.jsx`. New prop `sections`: an array of chart keys from `sla`, `employees`, `trends`, `csat`, `workload`, `recurring`. Omitted means all six in the current order (the Branch Admin default). Given, it renders only those keys, in the order listed. Each chart keeps its own view dropdown state.
- `SuperAdminDashboard.jsx` passes `sections={['trends', 'sla', 'csat', 'recurring']}`.
- `AdminDashboard.jsx` passes no `sections`.

**Value sourcing**:
| Action | Value displayed | Source |
|---|---|---|
| Load operational charts | range | URL `range` param read by `readDashboardParams`, sent through `toDashboardApiParams` as `preset` (or `date_from`/`date_to` for custom) |
| Load operational charts | branch scope | URL `branch` param, sent as `branch`; absent means all branches (`BranchScope::resolve` returns all branches for a SuperAdmin) |
| Ticket Trends | new and resolved per bucket, status counts | `trends.labels`, `trends.new`, `trends.resolved`, `status_distribution` |
| SLA Compliance | compliance trend, breaches, resolution time, by department | `sla.compliance_trend`, `sla.breaches_trend`, `sla.sla_breached`, `sla.resolution_time_trend`, `sla.by_department`, `kpis.sla_compliance_rate`, `kpis.avg_resolution_hours` |
| Customer Satisfaction | CSAT trend, average, review count, availability | `csat.trend`, `csat.labels`, `csat.average_score`, `csat.total_reviews`, `csat.available` |
| Recurring Issues | top categories and equipment with counts and shares | `recurring_issues.top_categories`, `recurring_issues.top_equipment` |
| Empty state choice | whether any chart has data | `has_data` and `kpis.total_tickets` |

**Key invariants**:
- Chart formulas live only in `TicketDashboardService` (backend) and `OperationalChartsGrid` (frontend). Neither dashboard page computes chart values itself.
- The operational request carries exactly the parameters of the system dashboard request for the same render.
- A failed operational request never clears the system dashboard sections, and the reverse.

**Security model**: unchanged. `/superadmin/dashboard` is inside the SuperAdmin route guard. The admin dashboard endpoint allows Admin and SuperAdmin roles; `BranchScope::resolve` locks a non SuperAdmin to their own branch and returns 403 for any other branch.

**Critical test scenarios**:
- Happy path: SuperAdmin opens `/superadmin/dashboard?branch=cebu&range=30d`; the admin endpoint is called with `{ preset: 'last_30_days', branch: 'cebu' }` and exactly the four chart headings render. Verifies **AC-1**, **AC-3**.
- Exclusion: on the same page, no "Employee Performance" or "Workload Distribution" heading is present. Verifies **AC-2**.
- Branch Admin parity: `/admin/dashboard` still renders all six chart headings and its existing tests pass. Verifies **AC-5**, **AC-6**.
- Partial failure: the admin endpoint rejects; the section shows the unavailable message while the KPI value is still visible. Verifies **AC-7**.
- Race: two filter changes in a row, the first response resolving last; the charts show the second response. Verifies **AC-8**.

## Build plan

Most of this is already in the working tree from this session (the shared `OperationalChartsGrid`, the slimmed `AdminDashboard`, the Operational Analytics section with skeleton, error state, and stale response guard on `SuperAdminDashboard`). The remaining tasks:

1. Add the `sections` prop to `OperationalChartsGrid`: a map from key to section card, rendering all six when omitted and only the listed keys, in order, when given. Every chart card in a subset is half width; the Branch Admin default keeps Workload and Recurring Issues full width. Satisfies **AC-1**, **AC-2**, **AC-4**, **AC-6**.
2. Pass `sections={['trends', 'sla', 'csat', 'recurring']}` from `SuperAdminDashboard.jsx`, and make the loading skeleton four half width cards in the same two column grid. Satisfies **AC-1**, **AC-4**, **AC-7**.
3. Update `SuperAdminDashboard.test.jsx`: assert the four headings present and the two absent; keep the existing partial failure test. Satisfies **AC-2**, **AC-7**.
4. Add a race test on `SuperAdminDashboard.test.jsx`: the first admin dashboard promise resolves after the second; the charts show the second payload. Satisfies **AC-8**.
5. Run `AdminDashboard.test.jsx` unchanged to prove the Branch Admin page still renders all six. Satisfies **AC-5**.
6. Add an "Amended by [0055](../0055-superadmin-dashboard-chart-subset.md) for the `/superadmin/dashboard` composition" line under the status of `0025-superadmin-admin-dashboards-and-live-reports/index.md` and of `0024-system-dashboards-and-ticket-timeline/0024-superadmin-system-dashboard-and-branch-comparison.md`, without changing their status. Satisfies **AC-6** (records the single source of truth).
7. Remove the activity feed, its Inspect modal and scroll lock, and the Branch Volume vs SLA chart (with its Chart.js setup) from `SuperAdminDashboard.jsx`; replace the modal test with one asserting all three are absent, and expect two unavailable sections on failure. Satisfies **AC-9**.

## Consequences

**Positive**:
- The SuperAdmin sees organization wide trend, SLA, satisfaction, and recurring issue detail without leaving the dashboard.
- The page stays focused; per technician detail stays on its own routes, and nothing on it repeats another section.
- One chart component for both roles, so a formula or visual change lands in both at once.
- No backend or schema change.

**Negative / tradeoffs**:
- Two requests per filter change and per auto refresh tick on the SuperAdmin page.
- The KPI strip (system endpoint) and the charts (admin endpoint) compute overlapping figures separately; if one formula changes without the other, SLA compliance or CSAT could disagree on the same screen.
- `OperationalChartsGrid` gains a configuration prop, a small amount of extra surface to keep tested.
- The SuperAdmin no longer sees individual ticket events on the dashboard; they open Audit Logs for that.

**Neutral**:
- `/superadmin/departments`, `/superadmin/employees`, and `/superadmin/predictive` keep rendering `AdminDashboard` with its tabs.
- Exports on the SuperAdmin page (PDF, CSV, Excel) still cover the system dashboard data only, not the four charts.

## Follow-up

- [ ] Consider folding the four chart payloads into `GET /superadmin/system-dashboard` (or having it reuse `TicketDashboardService` for its KPIs) so the page makes one request and the KPI strip and charts share one formula. Do this only if the double request or a figure mismatch becomes a real problem.
- [ ] Decide whether SuperAdmin exports should include the four charts.
- [x] Dropped `recent_activity` (and the `activity_limit` query input) from the `GET /superadmin/system-dashboard` response, removing the audit log query from every refresh.
- [ ] Revisit a "Needs Attention" panel of branch and system alerts (branch SLA under target, unassigned piling up, stuck escalations, security incidents, failed syncs) if the branch table and the separate system pages prove too easy to miss.
- [ ] `docs/scope/` has no row for the SuperAdmin dashboard; consider enrolling one with `/scope` so this spec's status can follow a feature.
