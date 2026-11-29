<?php

namespace App\Services;

use Ticketing\Reporting\TicketStatusBuckets;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class SuperAdminDashboardService
{
    protected SLAService $slaService;
    protected TicketCacheService $cacheService;

    public const ALLOWED_SORT_COLUMNS = [
        'total_tickets',
        'active_tickets',
        'escalated_tickets',
        'sla_breaches',
        'sla_compliance_rate',
        'avg_resolution_hours',
        'csat_score',
        'branch_name',
    ];

    public function __construct(SLAService $slaService, TicketCacheService $cacheService)
    {
        $this->slaService = $slaService;
        $this->cacheService = $cacheService;
    }

    /**
     * Retrieve complete system wide dashboard payload with Redis caching and branch comparisons.
     */
    public function getSystemDashboard(
        array $filters = [],
        string $sortBy = 'total_tickets',
        string $sortDir = 'desc',
        bool $forceRefresh = false,
        ?string $branchFilter = null
    ): array {
        // Validate sort parameters
        $sortBy = strtolower(trim($sortBy));
        if (!in_array($sortBy, self::ALLOWED_SORT_COLUMNS, true)) {
            throw ValidationException::withMessages([
                'sort_by' => 'Invalid sort field. Allowed values: ' . implode(', ', self::ALLOWED_SORT_COLUMNS),
            ]);
        }

        $sortDir = strtolower(trim($sortDir));
        $sortDir = in_array($sortDir, ['asc', 'desc'], true) ? $sortDir : 'desc';

        // Resolve date boundaries
        [$dateFrom, $dateTo, $presetName] = $this->resolveDateRange($filters);

        // Null means the whole organization; otherwise the one branches row every KPI is scoped to.
        $branch = $this->resolveBranchFilter($branchFilter);

        // Redis cache key (60 second TTL)
        $cacheKey = 'system_dashboard_' . md5(json_encode([
            'from' => $dateFrom ? $dateFrom->format('Y-m-d H:i:s') : 'all',
            'to' => $dateTo ? $dateTo->format('Y-m-d H:i:s') : 'all',
            'preset' => $presetName,
            'sort_by' => $sortBy,
            'sort_dir' => $sortDir,
            'branch' => $branch ? (int) $branch->id : 'all',
        ]));

        if ($forceRefresh) {
            Cache::forget($cacheKey);
        }

        return Cache::remember($cacheKey, 60, function () use (
            $dateFrom,
            $dateTo,
            $presetName,
            $sortBy,
            $sortDir,
            $branch
        ) {
            return $this->computeSystemDashboardData(
                $dateFrom,
                $dateTo,
                $presetName,
                $sortBy,
                $sortDir,
                $branch
            );
        });
    }

    /**
     * Compute system dashboard dataset.
     */
    protected function computeSystemDashboardData(
        ?Carbon $dateFrom,
        ?Carbon $dateTo,
        string $presetName,
        string $sortBy,
        string $sortDir,
        ?object $branch = null
    ): array {
        $now = Carbon::now();

        // 1. User counts by role (cached aggregate from user replica)
        $userCounts = $this->getUserCountsByRole();

        // 2. Base tickets query bounded by date range
        $ticketsQuery = $this->scopeToBranch(DB::table('tickets'), $branch);
        if ($dateFrom) {
            $ticketsQuery->where('created_at', '>=', $dateFrom);
        }
        if ($dateTo) {
            $ticketsQuery->where('created_at', '<=', $dateTo);
        }

        $totalTickets = (clone $ticketsQuery)->count();

        // Open backlog: tickets raised in the selected window that are still open (open, in progress,
        // on hold). Bounded by the window like every other figure, so no card mixes in unfiltered data.
        $activeQuery = (clone $ticketsQuery)
            ->whereNotIn('ticket_status_ID', TicketStatusBuckets::FINISHED_IDS)
            ->whereNull('resolved_at');
        $activeTickets = (clone $activeQuery)->count();
        $unassignedTickets = (clone $activeQuery)->whereNull('assigned_to')->count();

        // Escalated tickets raised in the window that are not yet closed
        $escalatedTickets = (clone $ticketsQuery)
            ->whereNotNull('escalation_reason')
            ->whereNotIn('ticket_status_ID', TicketStatusBuckets::CLOSED_IDS)
            ->count();

        // Same-length window immediately before the selected one, for the period-over-period change.
        // An open-ended window (all time) has nothing to compare against.
        $previousTotalTickets = null;
        $previousFrom = null;
        $previousTo = null;
        if ($dateFrom && $dateTo) {
            $lengthSeconds = $dateFrom->diffInSeconds($dateTo);
            $previousTo = $dateFrom->copy()->subSecond();
            $previousFrom = $previousTo->copy()->subSeconds($lengthSeconds);
            $previousTotalTickets = $this->scopeToBranch(DB::table('tickets'), $branch)
                ->whereBetween('created_at', [$previousFrom, $previousTo])
                ->count();
        }

        // SLA breaches in range
        $slaBreachesCount = (clone $ticketsQuery)
            ->where(function ($q) {
                $q->where('sla_status', 'Breached')
                    ->orWhere(function ($sub) {
                        $sub->whereNotNull('resolution_due_at')
                            ->where('resolution_due_at', '<', now())
                            ->whereNull('resolved_at');
                    });
            })
            ->count();

        // Invariant: tickets_created_today strictly anchored to current calendar date, ignoring date filters
        $todayStart = Carbon::today()->startOfDay();
        $todayEnd = Carbon::today()->endOfDay();
        $ticketsCreatedToday = $this->scopeToBranch(DB::table('tickets'), $branch)
            ->whereBetween('created_at', [$todayStart, $todayEnd])
            ->count();

        // 3. System wide KPIs
        // SLA compliance rate: percentage of resolved tickets meeting resolution_due_at + active tickets on track
        $compliantTickets = (clone $ticketsQuery)
            ->where(function ($q) {
                $q->where(function ($sub) {
                    $sub->whereNotNull('resolved_at')
                        ->whereNotNull('resolution_due_at')
                        ->whereColumn('resolved_at', '<=', 'resolution_due_at');
                })->orWhere(function ($sub) {
                    $sub->whereNull('resolved_at')
                        ->where(function ($track) {
                            $track->whereNull('resolution_due_at')
                                ->orWhere('resolution_due_at', '>=', now());
                        });
                });
            })
            ->count();

        // No tickets in range means nothing to measure: null (shown as unavailable), never a made up 100%.
        $slaComplianceRate = $totalTickets > 0 ? round(($compliantTickets / $totalTickets) * 100, 1) : null;

        // Average resolution time in hours
        $resolvedRows = (clone $ticketsQuery)
            ->whereNotNull('resolved_at')
            ->select('created_at', 'resolved_at')
            ->get();

        $totalResHours = 0;
        $resolvedCount = $resolvedRows->count();
        foreach ($resolvedRows as $r) {
            $c = Carbon::parse($r->created_at);
            $res = Carbon::parse($r->resolved_at);
            $totalResHours += max(0, $c->diffInMinutes($res) / 60);
        }
        $avgResolutionHours = $resolvedCount > 0 ? round($totalResHours / $resolvedCount, 1) : null;

        // Average first response time in hours, over tickets in the window that have had a first response
        $respondedRows = (clone $ticketsQuery)
            ->whereNotNull('first_response_at')
            ->select('created_at', 'first_response_at')
            ->get();
        $totalFirstResponseHours = 0;
        foreach ($respondedRows as $r) {
            $totalFirstResponseHours += max(0, Carbon::parse($r->created_at)->diffInMinutes(Carbon::parse($r->first_response_at)) / 60);
        }
        $avgFirstResponseHours = $respondedRows->count() > 0
            ? round($totalFirstResponseHours / $respondedRows->count(), 1)
            : null;

        // CSAT comes from analytics-service, which owns customer_feedback (the old ticket_feedback table
        // never existed, so CSAT was always blank). Same 500 ms budgeted source as the Admin dashboard.
        // No ratings or analytics down: null (unavailable), never a made up score.
        $ticketIds = (clone $ticketsQuery)->pluck('ticket_ID')->all();
        $csat = app(CsatSnapshotService::class)->forTickets(
            $ticketIds,
            $dateFrom ?? Carbon::create(2000, 1, 1),
            $dateTo ?? $now->copy()->endOfDay()
        );
        $avgCsat = $csat['average_score'] !== null ? round((float) $csat['average_score'], 1) : null;
        $csatResponses = (int) ($csat['total_reviews'] ?? 0);
        // Surveys go out when a ticket is resolved, so the response rate is ratings per resolved ticket.
        $csatResponseRate = ($csat['available'] && $resolvedCount > 0)
            ? round(min(100, ($csatResponses / $resolvedCount) * 100), 1)
            : null;

        // 4. Branch Comparisons
        $branchComparisons = $this->getBranchComparisons($dateFrom, $dateTo, $sortBy, $sortDir, $csat['ticket_ratings']);

        return [
            'summary' => [
                'total_tickets' => (int) $totalTickets,
                'active_tickets' => (int) $activeTickets,
                'escalated_tickets' => (int) $escalatedTickets,
                'sla_breaches' => (int) $slaBreachesCount,
                'tickets_created_today' => (int) $ticketsCreatedToday,
                'unassigned_tickets' => (int) $unassignedTickets,
                'resolved_tickets' => (int) $resolvedCount,
                'previous_total_tickets' => $previousTotalTickets,
                'users_by_role' => $userCounts,
            ],
            'kpis' => [
                'sla_compliance_rate' => $slaComplianceRate,
                'avg_resolution_hours' => $avgResolutionHours,
                'avg_first_response_hours' => $avgFirstResponseHours,
                'csat_score' => $avgCsat,
                'csat_available' => (bool) $csat['available'],
                'csat_responses' => $csatResponses,
                'csat_response_rate' => $csatResponseRate,
            ],
            'branch_comparisons' => $branchComparisons,
            'meta' => [
                'cached' => true,
                'generated_at' => $now->toIso8601String(),
                'filters_applied' => [
                    'preset' => $presetName,
                    'date_from' => $dateFrom ? $dateFrom->toDateString() : null,
                    'date_to' => $dateTo ? $dateTo->toDateString() : null,
                    'sort_by' => $sortBy,
                    'sort_dir' => $sortDir,
                    'branch' => $branch ? (string) ($branch->slug ?? $branch->id) : 'all',
                ],
                'previous_period' => [
                    'date_from' => $previousFrom ? $previousFrom->toDateString() : null,
                    'date_to' => $previousTo ? $previousTo->toDateString() : null,
                ],
            ],
        ];
    }

    /**
     * Aggregate total active users by role across employees and clients.
     */
    public function getUserCountsByRole(): array
    {
        return Cache::remember('system_dashboard_user_counts', 60, function () {
            $empRoles = DB::table('employees')
                ->where('is_active', 1)
                ->select('role', DB::raw('COUNT(*) as count'))
                ->groupBy('role')
                ->get();

            $superadminCount = 0;
            $adminCount = 0;
            $csCount = 0;
            $employeeCount = 0;

            foreach ($empRoles as $row) {
                $roleNorm = strtolower(str_replace([' ', '_', '-'], '', (string) $row->role));
                $count = (int) $row->count;

                if (str_contains($roleNorm, 'superadmin')) {
                    $superadminCount += $count;
                } elseif (str_contains($roleNorm, 'admin')) {
                    $adminCount += $count;
                } elseif (str_contains($roleNorm, 'customer') || str_contains($roleNorm, 'cs')) {
                    $csCount += $count;
                } else {
                    $employeeCount += $count;
                }
            }

            $customerCount = DB::table('clients')->count();
            $totalUsers = $superadminCount + $adminCount + $csCount + $employeeCount + $customerCount;

            return [
                'superadmin' => $superadminCount,
                'admin' => $adminCount,
                'cs' => $csCount,
                'employee' => $employeeCount,
                'customer' => $customerCount,
                'total' => $totalUsers,
            ];
        });
    }

    /**
     * Compute sortable branch comparison metrics.
     */
    public function getBranchComparisons(
        ?Carbon $dateFrom,
        ?Carbon $dateTo,
        string $sortBy = 'total_tickets',
        string $sortDir = 'desc',
        array $ticketRatings = []
    ): array {
        // Include inactive branches that still own tickets, otherwise their tickets vanish from the comparison.
        $branchesWithTickets = DB::table('tickets')->whereNotNull('branch_id')->select('branch_id');
        $branches = DB::table('branches')
            ->where(function ($q) use ($branchesWithTickets) {
                $q->where('is_active', 1)->orWhereIn('id', $branchesWithTickets);
            })
            ->get();

        $results = [];

        foreach ($branches as $branch) {
            $branchId = (int) $branch->id;
            $branchSlug = $branch->slug ?? (string) $branchId;

            // Tickets query for this branch (matching branch_id or branch slug)
            $bQuery = DB::table('tickets')
                ->where(function ($q) use ($branchId, $branchSlug) {
                    $q->where('branch_id', $branchId)
                        ->orWhere('branch_id', $branchSlug);
                });

            if ($dateFrom) {
                $bQuery->where('created_at', '>=', $dateFrom);
            }
            if ($dateTo) {
                $bQuery->where('created_at', '<=', $dateTo);
            }

            $bTickets = (clone $bQuery)->get();
            $bTotal = $bTickets->count();

            // Active tickets
            $bActive = $bTickets->filter(function ($t) {
                return TicketStatusBuckets::isActive((int) ($t->ticket_status_ID ?? 0)) && empty($t->resolved_at);
            })->count();

            // Escalated tickets
            $bEscalated = $bTickets->filter(function ($t) {
                return (!empty($t->is_escalated) || !empty($t->escalation_reason)) && !in_array((int) ($t->ticket_status_ID ?? 0), TicketStatusBuckets::CLOSED_IDS, true);
            })->count();

            // SLA breaches
            $bBreaches = $bTickets->filter(function ($t) {
                if (($t->sla_status ?? '') === 'Breached' || !empty($t->is_sla_breached)) {
                    return true;
                }
                if (!empty($t->resolution_due_at) && empty($t->resolved_at)) {
                    return Carbon::parse($t->resolution_due_at)->isPast();
                }
                return false;
            })->count();

            // SLA compliance rate
            $bCompliant = $bTickets->filter(function ($t) {
                if (!empty($t->resolved_at) && !empty($t->resolution_due_at)) {
                    return Carbon::parse($t->resolved_at)->lte(Carbon::parse($t->resolution_due_at));
                }
                if (empty($t->resolved_at)) {
                    return empty($t->resolution_due_at) || Carbon::parse($t->resolution_due_at)->gte(now());
                }
                return true;
            })->count();

            $bComplianceRate = $bTotal > 0 ? round(($bCompliant / $bTotal) * 100, 1) : null;

            // Resolution hours
            $resTickets = $bTickets->filter(fn ($t) => !empty($t->resolved_at));
            $resHoursSum = 0;
            foreach ($resTickets as $rt) {
                $resHoursSum += max(0, Carbon::parse($rt->created_at)->diffInMinutes(Carbon::parse($rt->resolved_at)) / 60);
            }
            $bAvgResHours = $resTickets->count() > 0 ? round($resHoursSum / $resTickets->count(), 1) : null;
            $bResolved = $resTickets->count();

            // Branch CSAT: average of the analytics-service ratings for this branch's tickets; null when none.
            $bRatings = $bTickets
                ->map(fn ($t) => $ticketRatings[(int) $t->ticket_ID] ?? null)
                ->filter(fn ($r) => $r !== null);
            $bCsat = $bRatings->isNotEmpty() ? round((float) $bRatings->avg(), 1) : null;

            $results[] = [
                'branch_id' => $branchId,
                'branch_slug' => $branchSlug,
                'branch_name' => $branch->name,
                'branch_code' => $branch->code ?? strtoupper(substr($branch->name, 0, 3)),
                'total_tickets' => (int) $bTotal,
                'resolved_tickets' => (int) $bResolved,
                'active_tickets' => (int) $bActive,
                'escalated_tickets' => (int) $bEscalated,
                'sla_breaches' => (int) $bBreaches,
                'sla_compliance_rate' => $bComplianceRate,
                'avg_resolution_hours' => $bAvgResHours,
                'csat_score' => $bCsat,
            ];
        }

        // Sort branch comparisons collection
        usort($results, function ($a, $b) use ($sortBy, $sortDir) {
            $valA = $a[$sortBy] ?? null;
            $valB = $b[$sortBy] ?? null;

            // Branches with no data (null) always sort last, so "no tickets" never reads as 0% or 0 h.
            if ($valA === null || $valB === null) {
                return ($valA === null) <=> ($valB === null);
            }

            if ($valA == $valB) {
                return 0;
            }

            if ($sortDir === 'asc') {
                return ($valA < $valB) ? -1 : 1;
            }
            return ($valA > $valB) ? -1 : 1;
        });

        return $results;
    }

    /**
     * Resolve the branch filter (a branch slug, as the branches API returns it, or a numeric id).
     * Empty or "all" means the whole organization.
     */
    protected function resolveBranchFilter(?string $branchFilter): ?object
    {
        $value = trim((string) $branchFilter);
        if ($value === '' || strtolower($value) === 'all') {
            return null;
        }

        $branch = DB::table('branches')
            ->where('slug', $value)
            ->when(ctype_digit($value), fn ($q) => $q->orWhere('id', (int) $value))
            ->first();

        if (!$branch) {
            throw ValidationException::withMessages([
                'branch' => 'Unknown branch.',
            ]);
        }

        return $branch;
    }

    /**
     * Limit a tickets query to one branch. Tickets store either the numeric id or the slug in branch_id.
     */
    protected function scopeToBranch($query, ?object $branch)
    {
        if (!$branch) {
            return $query;
        }

        $branchId = (int) $branch->id;
        $branchSlug = $branch->slug ?? (string) $branchId;

        return $query->where(function ($q) use ($branchId, $branchSlug) {
            $q->where('branch_id', $branchId)->orWhere('branch_id', $branchSlug);
        });
    }

    /**
     * Resolve date range from preset or custom date filters.
     */
    protected function resolveDateRange(array $filters): array
    {
        $now = Carbon::now();
        $preset = $filters['preset'] ?? null;

        if (!empty($filters['date_from']) || !empty($filters['date_to'])) {
            $from = !empty($filters['date_from']) ? Carbon::parse($filters['date_from'])->startOfDay() : null;
            $to = !empty($filters['date_to']) ? Carbon::parse($filters['date_to'])->endOfDay() : $now->copy()->endOfDay();
            return [$from, $to, 'custom'];
        }

        if (empty($preset)) {
            $preset = 'last_7_days';
        }

        $presetLower = strtolower(str_replace([' ', '-'], '_', $preset));

        switch ($presetLower) {
            case 'today':
                return [$now->copy()->startOfDay(), $now->copy()->endOfDay(), 'today'];
            case 'yesterday':
                return [$now->copy()->subDay()->startOfDay(), $now->copy()->subDay()->endOfDay(), 'yesterday'];
            case 'this_week':
                return [$now->copy()->startOfWeek(), $now->copy()->endOfWeek(), 'this_week'];
            case 'last_7_days':
                return [$now->copy()->subDays(6)->startOfDay(), $now->copy()->endOfDay(), 'last_7_days'];
            case 'this_month':
                return [$now->copy()->startOfMonth(), $now->copy()->endOfMonth(), 'this_month'];
            case 'last_30_days':
                return [$now->copy()->subDays(29)->startOfDay(), $now->copy()->endOfDay(), 'last_30_days'];
            // The dashboard offers "Last 90 Days"; without this case it silently fell back to 7 days.
            case 'last_90_days':
                return [$now->copy()->subDays(89)->startOfDay(), $now->copy()->endOfDay(), 'last_90_days'];
            case 'all_time':
            case 'all':
                return [null, null, 'all_time'];
            default:
                return [$now->copy()->subDays(6)->startOfDay(), $now->copy()->endOfDay(), 'last_7_days'];
        }
    }
}
