<?php

namespace App\Http\Controllers;

use App\Models\ForecastJobRun;
use App\Services\PredictiveConfigService;
use App\Services\ReportCacheService;
use App\Services\TicketForecastService;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Ticketing\Reporting\BranchScope;

/**
 * Synchronous ETL sync, moved from ticket-service's
 * TicketDashboardController::triggerEtl with the same role checks, branch rules, messages and response.
 *
 * It clears only analytics-service's report caches. The pages that call it reload their dashboards with
 * their own force refresh option afterwards, so no call back to ticket-service is needed.
 */
class EtlSyncController extends Controller
{
    /** Job name every ETL run (scheduled or on demand) logs under in forecast_job_runs. */
    public const JOB_NAME = 'tickets:calculate-forecasts';

    /**
     * The scheduler runs the ETL once a day; data counts as stale once the last good run is older than
     * that interval plus a grace period for a slow or late run.
     */
    public const EXPECTED_INTERVAL_HOURS = 24;
    public const STALE_GRACE_HOURS = 2;

    /**
     * GET /api/ticketing/analytics/etl/status
     *
     * When the data behind the dashboards was last synced, and whether the newest run failed.
     * state: healthy (synced within the expected interval), stale (older, or never synced),
     * failed (the newest run failed after the last good one).
     */
    public function status(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $role = strtolower(trim((string) ($user->role ?? '')));
        if (!in_array($role, ['admin', 'superadmin', 'super admin'], true)) {
            return response()->json(['message' => 'Access denied: Admin or SuperAdmin role required.'], 403);
        }

        $isSuperAdmin = in_array($role, ['superadmin', 'super admin'], true);
        $runs = fn () => ForecastJobRun::query()
            ->where('job_name', self::JOB_NAME)
            ->when(!$isSuperAdmin, fn ($q) => $q->where('branch_id', $user->branch_id ?? null))
            ->orderByDesc('completed_at')
            ->orderByDesc('id');

        // "insufficient_data" is a run that completed but had too little history to forecast: the data is
        // still current, so it counts as a good sync.
        $lastGood = $runs()->whereIn('status', ['success', 'insufficient_data'])->first();
        $lastFailure = $runs()->where('status', 'failed')->first();

        $lastSyncedAt = $lastGood?->completed_at;
        $failedAfterGood = $lastFailure && (!$lastSyncedAt || $lastFailure->completed_at->gt($lastSyncedAt));
        $staleBefore = Carbon::now()->subHours(self::EXPECTED_INTERVAL_HOURS + self::STALE_GRACE_HOURS);

        $state = match (true) {
            $failedAfterGood => 'failed',
            !$lastSyncedAt || $lastSyncedAt->lt($staleBefore) => 'stale',
            default => 'healthy',
        };

        $predictiveEnabled = app(PredictiveConfigService::class)->isEnabled();

        return response()->json([
            'status' => 'success',
            'state' => $state,
            'predictive_enabled' => $predictiveEnabled,
            'last_synced_at' => $lastSyncedAt?->toIso8601String(),
            'last_failed_at' => $lastFailure?->completed_at?->toIso8601String(),
            'last_error' => $failedAfterGood ? $lastFailure->error_message : null,
            'expected_interval_hours' => self::EXPECTED_INTERVAL_HOURS,
            'checked_at' => Carbon::now()->toIso8601String(),
        ]);
    }

    /**
     * POST /api/ticketing/analytics/etl/sync
     */
    public function sync(
        Request $request,
        TicketForecastService $forecastService,
        ReportCacheService $cacheService
    ) {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $role = strtolower(trim((string) ($user->role ?? '')));
        if (!in_array($role, ['admin', 'superadmin', 'super admin'], true)) {
            return response()->json(['message' => 'Access denied: Admin or SuperAdmin role required.'], 403);
        }

        $isSuperAdmin = in_array($role, ['superadmin', 'super admin'], true);
        $fullSync = filter_var($request->input('full_sync', false), FILTER_VALIDATE_BOOLEAN);
        $requestedBranchId = $request->input('branch_id');

        // Non-superadmin cannot trigger ETL for other branches
        if (!$isSuperAdmin && !empty($requestedBranchId)) {
            $userBranchId = (string) ($user->branch_id ?? '');
            if ((string) $requestedBranchId !== $userBranchId && strtolower((string) $requestedBranchId) !== 'current' && strtolower((string) $requestedBranchId) !== 'assigned') {
                return response()->json(['message' => 'Access denied: You are restricted to your assigned branch scope.'], 403);
            }
        }

        $predictiveConfig = app(PredictiveConfigService::class);
        if (!$predictiveConfig->isEnabled()) {
            return $predictiveConfig->disabledResponse();
        }

        $startTime = microtime(true);

        $recordsProcessed = 0;
        if ($isSuperAdmin && ($fullSync || empty($requestedBranchId) || strtolower((string) $requestedBranchId) === 'all')) {
            $forecastResults = $forecastService->calculateAndPersistAllBranches(7);
            foreach ($forecastResults as $branchResult) {
                $recordsProcessed += (int) ($branchResult['records_processed'] ?? 0);
            }
        } else {
            $branch = BranchScope::resolve($user, ['branch_id' => $requestedBranchId]);
            $forecastResult = $forecastService->calculateAndPersistBranchForecasts($branch, 7);
            $recordsProcessed = (int) ($forecastResult['records_processed'] ?? 0);
        }

        // Invalidate analytics report caches (ticket-service caches are refreshed by the callers)
        $cacheService->clearReportCaches();

        $durationMs = (int) round((microtime(true) - $startTime) * 1000);

        return response()->json([
            'status' => 'success',
            'message' => 'ETL synchronization completed successfully.',
            'records_processed' => $recordsProcessed,
            'duration_ms' => $durationMs,
            'timestamp' => Carbon::now()->toIso8601String(),
        ]);
    }
}
