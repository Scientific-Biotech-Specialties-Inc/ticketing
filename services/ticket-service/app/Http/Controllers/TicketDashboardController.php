<?php

namespace App\Http\Controllers;

use App\Services\TicketDashboardService;
use Illuminate\Http\Request;

class TicketDashboardController extends Controller
{
    protected TicketDashboardService $dashboardService;

    public function __construct(TicketDashboardService $dashboardService)
    {
        $this->dashboardService = $dashboardService;
    }

    public function customerDashboard(Request $request)
    {
        $authenticatedUser = $request->user();
        $createdBy = (int) ($authenticatedUser->client_ID ?? $authenticatedUser->client_id ?? $authenticatedUser->emp_id ?? $authenticatedUser->id ?? 0);
        if ($createdBy <= 0) {
            return response()->json(['message' => 'Unauthorized: Invalid customer identity'], 401);
        }
        $limit = max(1, min((int) $request->query('limit', 5), 200));

        $filters = [
            'search' => $request->query('search'),
            'status' => $request->query('status'),
            'category' => $request->query('category'),
            'category_id' => $request->query('category_id'),
            'machine_id' => $request->query('machine_id'),
            'priority_id' => $request->query('priority_id'),
            'date_from' => $request->query('date_from'),
            'date_to' => $request->query('date_to'),
        ];

        // Realtime refreshes (websocket / poll) ask for fresh rows instead of the 60s cache.
        $forceRefresh = filter_var($request->query('forceRefresh', $request->query('force_refresh', false)), FILTER_VALIDATE_BOOLEAN);

        $data = app(\App\Actions\Dashboards\GetCustomerDashboardMetricsAction::class)->execute($createdBy, $limit, $filters, $forceRefresh);
        return response()->json($data);
    }

    public function customerFilterOptions(Request $request)
    {
        $authenticatedUser = $request->user();
        $createdBy = (int) ($authenticatedUser->client_ID ?? $authenticatedUser->client_id ?? $authenticatedUser->emp_id ?? $authenticatedUser->id ?? 0);
        $data = $this->dashboardService->getCustomerFilterOptions($createdBy);
        return response()->json($data);
    }

    public function csDashboard(Request $request)
    {
        $limit = max(1, min((int) $request->query('limit', 10), 50));

        $data = app(\App\Actions\Dashboards\GetCsDashboardMetricsAction::class)->execute($limit);
        return response()->json($data);
    }

    /**
     * GET /cs-dashboard-summary: the signed in CS agent's own queue, monitored tickets, workload and attention items.
     * Read only. Customers and other staff roles are rejected.
     */
    public function csDashboardSummary(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['status' => 'error', 'message' => 'Unauthenticated.'], 401);
        }

        $role = strtolower(trim((string) ($user->role ?? '')));
        $allowed = in_array($role, ['customer service', 'customer support', 'cs', 'admin', 'superadmin', 'super admin', 'systemadministrator', 'itadmin'], true);
        if (!$allowed) {
            return response()->json(['status' => 'error', 'message' => 'Access denied: Customer Service role required.'], 403);
        }

        $limit = max(1, min((int) $request->query('limit', 10), 50));

        return response()->json(app(\App\Services\CsDashboardSummaryService::class)->getSummary($user, $limit));
    }

    public function csIncoming(Request $request)
    {
        $perPage = max(1, min((int) $request->query('limit', 50), 200));
        $typeFilter = $request->query('type') ?? 'all';
        $page = (int) $request->query('page', 1);

        $filters = [
            'search' => $request->query('search'),
            'status' => $request->query('status'),
            'department' => $request->query('department'),
            'department_id' => $request->query('department_id'),
            'machine' => $request->query('machine'),
            'machine_id' => $request->query('machine_id'),
            'customer' => $request->query('customer'),
            'customer_id' => $request->query('customer_id'),
            'sla_status' => $request->query('sla_status') ?? $request->query('sla'),
            'sort_by' => $request->query('sort_by'),
            'sort_dir' => $request->query('sort_dir', 'desc'),
            // Spec 0037: server side CS queue tabs and filters. No scope means every ticket.
            'scope' => $request->query('scope'),
            'tab' => $request->query('tab'),
            'category' => $request->query('category'),
            'customer_name' => $request->query('customer_name'),
            'assignment' => $request->query('assignment'),
        ];

        if ($filters['scope'] !== null && $filters['scope'] !== '' && !in_array($filters['scope'], ['incoming', 'assigned'], true)) {
            return response()->json([
                'message' => 'The scope must be incoming or assigned.',
                'errors' => ['scope' => ['The scope must be incoming or assigned.']],
            ], 422);
        }
        if ($filters['scope'] === '') {
            $filters['scope'] = null;
        }

        if (\App\Services\SLAService::normalizeSlaFilterKey($filters['sla_status']) === 'invalid') {
            return response()->json([
                'message' => 'Unknown SLA status filter.',
                'errors' => ['sla_status' => ['Use breached, at_risk, on_track, paused, compliant, no_sla, or unavailable.']],
            ], 422);
        }

        $forceRefresh = filter_var($request->query('forceRefresh', $request->query('force_refresh', false)), FILTER_VALIDATE_BOOLEAN);

        // CS staff only see tickets of their own branch (the branch of the ticket's equipment).
        // Part of the filters, so the cached rows are kept per branch.
        $filters['branch_scope'] = app(\App\Services\CsBranchScope::class)->forViewer($request->user());

        $data = $this->dashboardService->getCsIncoming($perPage, $typeFilter, $page, $filters, $forceRefresh);

        // The rows are cached for every viewer, so the viewer's own escalation flags and live triage locks go on afterwards.
        $chain = app(\App\Services\EscalationChain::class);
        $annotated = $chain->annotateRowsForViewer($data['data'] ?? $data['incoming_tickets'] ?? [], $request->user());
        $triageLocks = app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)
            ->activeLocksFor(array_column($annotated, 'ticket_ID'));
        foreach ($annotated as &$row) {
            $row['triage_lock'] = $triageLocks[(int) ($row['ticket_ID'] ?? 0)] ?? null;
        }
        unset($row);
        $data['data'] = $annotated;
        $data['incoming_tickets'] = $annotated;

        return response()->json($data);
    }

    public function csFilterOptions(Request $request)
    {
        $data = $this->dashboardService->getCsFilterOptions();
        return response()->json($data);
    }

    public function adminDashboard(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        // Branch dashboard is Admin and Super Admin only (same allow list as adminReports).
        $role = strtolower(trim((string) ($user->role ?? '')));
        $allowedRoles = ['superadmin', 'super admin', 'admin', 'branch admin', 'branchadmin', 'branch_admin', 'systemadministrator', 'itadmin', 'it admin'];
        if (!in_array($role, $allowedRoles, true)) {
            return response()->json([
                'status' => 'error',
                'message' => 'Access denied: Admin role required to view the branch dashboard.',
            ], 403);
        }

        $filters = [
            'preset' => $request->query('preset') ?? $request->query('filter') ?? $request->query('period') ?? $request->query('date_range'),
            'date_from' => $request->query('date_from'),
            'date_to' => $request->query('date_to'),
            'branch' => $request->query('branch'),
            'branch_id' => $request->query('branch_id'),
        ];

        $forceRefresh = filter_var($request->query('forceRefresh', $request->query('force_refresh', false)), FILTER_VALIDATE_BOOLEAN);

        $data = app(\App\Actions\Dashboards\GetAdminDashboardMetricsAction::class)->execute($user, $filters, $forceRefresh);
        return response()->json($data);
    }

    public function adminReports(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $role = strtolower(trim((string) ($user->role ?? '')));
        $allowedRoles = ['superadmin', 'super admin', 'admin', 'branch admin', 'branchadmin', 'branch_admin', 'systemadministrator', 'itadmin', 'it admin'];
        if (!in_array($role, $allowedRoles, true)) {
            return response()->json([
                'status' => 'error',
                'message' => 'Access denied: Admin role required to view operational reports.',
            ], 403);
        }

        $filters = [
            'report_type' => $request->query('report_type'),
            'department' => $request->query('department'),
            'priority' => $request->query('priority'),
            'preset' => $request->query('preset') ?? $request->query('filter') ?? $request->query('period') ?? $request->query('date_range'),
            'date_from' => $request->query('date_from'),
            'date_to' => $request->query('date_to'),
            'branch' => $request->query('branch'),
            'branch_id' => $request->query('branch_id'),
            'sort_by' => $request->query('sort_by'),
            'sort_dir' => $request->query('sort_dir'),
        ];

        $forceRefresh = filter_var($request->query('forceRefresh', $request->query('force_refresh', false)), FILTER_VALIDATE_BOOLEAN);

        $reportType = trim((string) ($filters['report_type'] ?? ''));
        if ($reportType !== '' && !in_array($reportType, \App\Services\ReportExportService::REPORT_TYPES, true)) {
            return response()->json([
                'status' => 'error',
                'message' => 'Invalid report_type. Allowed: ' . implode(', ', \App\Services\ReportExportService::REPORT_TYPES) . '.',
            ], 422);
        }

        if ($reportType === 'predictive_risk' && !\App\Services\TicketConfigurationService::isPredictiveAnalyticsEnabled()) {
            return response()->json([
                'status' => 'disabled',
                'code' => 'predictive_analytics_disabled',
                'message' => 'Predictive analytics is currently disabled by the system administrator.',
            ], 403);
        }

        $data = $this->dashboardService->getAdminReports($user, $filters, $forceRefresh);
        return response()->json($data);
    }
}
