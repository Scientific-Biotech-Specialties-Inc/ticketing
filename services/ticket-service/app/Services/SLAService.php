<?php

namespace App\Services;

use App\Repositories\SLARepositoryInterface;
use App\Services\BranchPriorityService;
use App\Services\TicketConfigurationService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Ticketing\Reporting\SlaMetrics;

class SLAService
{
    /**
     * Reopen SLA calculation mode flag:
     * - 'reset': Start fresh resolution window from the moment of reopen (now() + rule resolution minutes).
     * - 'remaining': Continue remaining time based on previous deadline.
     */
    public const REOPEN_SLA_MODE_RESET = 'reset';
    public const REOPEN_SLA_MODE_REMAINING = 'remaining';
    public const REOPEN_SLA_MODE = self::REOPEN_SLA_MODE_RESET;

    protected $slaRepository;

    public function __construct(SLARepositoryInterface $slaRepository)
    {
        $this->slaRepository = $slaRepository;
    }

    /** The four columns that record where a ticket's SLA came from (spec 0037). */
    public const SLA_SOURCE_COLUMNS = SlaMetrics::SLA_SOURCE_COLUMNS;

    /** The SLA checker's alert bookkeeping columns, kept in ticket_sla_alerts (spec 0049). */
    private const SLA_ALERT_COLUMNS = ['sla_risk_notified_at', 'sla_breach_notified_at', 'last_sla_breach_alert_at'];

    /**
     * Source column values for a resolveSlaPolicy() result: the resolved source is set
     * and the other three are null, so at most one is ever non null (spec 0037, AC-8, AC-9).
     */
    public function slaSourceColumns(array $resolved): array
    {
        $columns = [];
        foreach (self::SLA_SOURCE_COLUMNS as $column) {
            $columns[$column] = $resolved[$column] ?? null;
        }
        return $columns;
    }

    /** True when resolveSlaPolicy() found no SLA source at all. */
    public function hasNoSlaSource(array $resolved): bool
    {
        foreach (self::SLA_SOURCE_COLUMNS as $column) {
            if (!empty($resolved[$column])) {
                return false;
            }
        }
        return true;
    }

    /**
     * Shared helper to determine the department ID for SLA rule lookup.
     * Mirrors creation logic:
     * - Customer tickets (is_internal == 0) -> department 2 (Service).
     * - Internal tickets (is_internal == 1) -> department of the requester (requested_by), fallback 2.
     */
    public function resolveDepartmentForTicket($ticket): int
    {
        if (is_numeric($ticket)) {
            $ticket = DB::table('tickets')->where('ticket_ID', (int) $ticket)->first();
        }

        if (!$ticket) {
            return 2;
        }

        if (empty($ticket->is_internal)) {
            // Spec 0043: a classified customer ticket belongs to its category's department.
            if (!empty($ticket->problem_category_ID)) {
                $resolvedDept = app(CategoryDepartmentResolver::class)->resolve((int) $ticket->problem_category_ID);
                if ($resolvedDept) {
                    return $resolvedDept['id'];
                }
            }

            // Customer tickets are created against the department sent by the client
            // (e.g. Service = 1), which is not stored on the ticket. Reuse the department
            // of the SLA rule assigned at creation so recalculation stays consistent.
            if (!empty($ticket->sla_rule_id)) {
                $ruleDeptId = DB::table('sla_rules')->where('id', $ticket->sla_rule_id)->value('department_id');
                if (!empty($ruleDeptId)) {
                    return (int) $ruleDeptId;
                }
            }
            return 2;
        }

        if (!empty($ticket->requested_by)) {
            $deptName = DB::table('employees')->where('emp_id', $ticket->requested_by)->value('department');
            if (!empty($deptName)) {
                $deptId = DB::table('departments')->whereRaw('LOWER(name) = ?', [strtolower(trim($deptName))])->value('id');
                if (!empty($deptId)) {
                    return (int) $deptId;
                }
            }
        }

        return 2;
    }

    /**
     * Shared rule-resolution logic used by both initial assignment and recalculation:
     * 1. Branch Category SLA Policy (highest precedence for branch when category is matched)
     * 2. Branch Priority Override
     * 3. SLARule (department + category + priority)
     * 4. Priority SLA limits (ticket_priorities), then the Default SLA Policy for a
     *    priority with no limits of its own
     */
    public function resolveSlaPolicy(
        int $departmentId,
        ?int $categoryId,
        string $priority,
        ?string $branchId = null,
        ?string $defaultSlaPolicy = null
    ): array {
        // 1. Branch Category SLA Policy & Branch Priority Override
        if ($branchId) {
            $categoryName = $categoryId
                ? DB::table('problem_categories')->where('problem_category_ID', $categoryId)->value('category_name')
                : null;

            if ($categoryId !== null || !empty($categoryName)) {
                $branchCategorySla = DB::table('branch_sla_policies')
                    ->where('branch_id', $branchId)
                    ->where(function ($q) use ($categoryId, $categoryName) {
                        if ($categoryId) {
                            $q->where('category_id', $categoryId);
                        }
                        if ($categoryName) {
                            $q->orWhereRaw('LOWER(category_name) = ?', [strtolower(trim($categoryName))]);
                        }
                    })
                    ->whereRaw('LOWER(priority) = ?', [strtolower(trim($priority))])
                    ->first();

                if ($branchCategorySla) {
                    $priorityDefaults = $this->resolvePriorityDefaultSla($priority);
                    $responseTimeLimit = (int) ($branchCategorySla->response_time_limit ?: ($priorityDefaults['response_time_limit'] ?? 30));
                    $resolutionTimeLimit = (int) $branchCategorySla->resolution_time_limit;

                    return [
                        'sla_rule_id' => null,
                        'sla_ID' => null,
                        'branch_sla_policy_id' => $branchCategorySla->id,
                        'branch_priority_override_id' => null,
                        'response_time_limit' => $responseTimeLimit,
                        'resolution_time_limit' => $resolutionTimeLimit,
                        'is_fallback' => false,
                        'is_branch_override' => true,
                    ];
                }
            }

            // 2. Branch Priority Override
            $basePriorityId = DB::table('ticket_priorities')
                ->whereRaw('LOWER(priority_name) = ?', [strtolower(trim($priority))])
                ->value('priority_ID');
            $override = $basePriorityId
                ? app(BranchPriorityService::class)->resolveOverride($branchId, (int) $basePriorityId)
                : null;

            if ($override) {
                return [
                    'sla_rule_id' => null,
                    'sla_ID' => null,
                    'branch_sla_policy_id' => null,
                    'branch_priority_override_id' => $override->id,
                    'response_time_limit' => (int) $override->response_time_limit,
                    'resolution_time_limit' => (int) $override->resolution_time_limit,
                    'is_fallback' => false,
                    'is_branch_override' => true,
                ];
            }
        }

        // 3. System-wide SLA Rules (Department + Category + Priority)
        $rule = $this->slaRepository->findMatchingRule($departmentId, $categoryId, $priority);
        if ($rule) {
            return [
                'sla_rule_id' => $rule->id,
                'sla_ID' => null,
                'branch_sla_policy_id' => null,
                'branch_priority_override_id' => null,
                'response_time_limit' => (int) $rule->response_time_limit,
                'resolution_time_limit' => (int) $rule->resolution_time_limit,
                'is_fallback' => false,
                'is_branch_override' => false,
            ];
        }

        // 4. Default SLA Policy fallback
        $policy = $defaultSlaPolicy ?? TicketConfigurationService::getDefaultsConfig()['slaPolicy'] ?? 'dynamic';
        $slaRecord = null;
        if ($policy !== 'dynamic' && !empty($policy)) {
            $slaRecord = DB::table('slas')
                ->where('is_active', true)
                ->where(function ($q) use ($policy) {
                    $q->where('sla_ID', $policy)
                      ->orWhereRaw('LOWER(sla_name) = ?', [strtolower(trim($policy))]);
                })
                ->first();
        }

        if (!$slaRecord) {
            $slaRecord = DB::table('slas')->where('is_active', true)->orderBy('sla_ID')->first();
        }

        $slaId = $slaRecord ? $slaRecord->sla_ID : null;
        $responseTimeLimit = $slaRecord ? ($slaRecord->response_time_minutes ?? 1440) : 1440;
        $resolutionTimeLimit = $slaRecord ? ($slaRecord->resolution_time_minutes ?? 2880) : 2880;

        // The per-priority limits set on the Priority SLA screen are the system-wide
        // defaults, so they win over the single flat Default SLA Policy. The policy only
        // applies to a priority that has no limits of its own.
        $priorityDefaults = $this->resolvePriorityDefaultSla($priority);
        if ($priorityDefaults !== null) {
            $responseTimeLimit = $priorityDefaults['response_time_limit'];
            $resolutionTimeLimit = $priorityDefaults['resolution_time_limit'];
        }

        return [
            'sla_rule_id' => null,
            'sla_ID' => $slaId,
            'branch_sla_policy_id' => null,
            'branch_priority_override_id' => null,
            'response_time_limit' => (int) $responseTimeLimit,
            'resolution_time_limit' => (int) $resolutionTimeLimit,
            'is_fallback' => true,
            'is_branch_override' => false,
        ];
    }

    /**
     * Resolve system-wide Priority SLA limits from ticket_priorities when configured.
     *
     * @return array{response_time_limit: int, resolution_time_limit: int}|null
     */
    private function resolvePriorityDefaultSla(string $priority): ?array
    {
        $trimmed = strtolower(trim($priority));
        if ($trimmed === '') {
            return null;
        }

        if (
            !\Illuminate\Support\Facades\Schema::hasColumn('ticket_priorities', 'response_time_limit')
            || !\Illuminate\Support\Facades\Schema::hasColumn('ticket_priorities', 'resolution_time_limit')
        ) {
            return null;
        }

        $row = DB::table('ticket_priorities')
            ->whereRaw('LOWER(priority_name) = ?', [$trimmed])
            ->first(['response_time_limit', 'resolution_time_limit']);

        if (!$row) {
            return null;
        }

        $resp = (int) ($row->response_time_limit ?? 0);
        $res = (int) ($row->resolution_time_limit ?? 0);
        if ($resp <= 0 || $res <= 0) {
            return null;
        }

        return [
            'response_time_limit' => $resp,
            'resolution_time_limit' => $res,
        ];
    }

    /**
     * Recalculate SLA deadlines for every open ticket using the current SLA rules
     * and business hours. Used after a superadmin changes business hours or limits,
     * since those changes otherwise only affect deadlines calculated afterwards.
     *
     * @return array{recalculated:int, failed:int}
     */
    public function recalculateOpenTickets(): array
    {
        $ids = DB::table('tickets as t')
            ->leftJoin('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->where(function ($q) {
                $q->whereNull('ts.status_name')
                  ->orWhereNotIn(DB::raw('LOWER(ts.status_name)'), ['closed', 'resolved', 'discarded', 'cancelled']);
            })
            ->pluck('t.ticket_ID');

        $recalculated = 0;
        $failed = 0;
        foreach ($ids as $id) {
            try {
                $this->recalculateForReclassification((int) $id);
                $recalculated++;
            } catch (\Throwable $e) {
                $failed++;
                \Illuminate\Support\Facades\Log::warning("SLA bulk recalculation failed for ticket {$id}: " . $e->getMessage());
            }
        }

        return ['recalculated' => $recalculated, 'failed' => $failed];
    }

    /**
     * Calculate a future due date that only counts configured working hours.
     *
     * Working hours come from the superadmin "business_hours" configuration
     * (timezone, start/end time, working days). Counting happens in that local
     * timezone so "08:00 to 17:00" means the business's own clock, and the result
     * is returned in the original timezone. When business hours are disabled
     * the limit is counted around the clock (24/7).
     *
     * @param array $config Optional override (same shape as getBusinessHoursConfig()).
     *                      The legacy key 'businessHoursEnabled' is still honoured.
     */
    public function addBusinessHours(Carbon $start, int $minutes, array $config = []): Carbon
    {
        if ($minutes <= 0) {
            return $start->copy();
        }

        $hours = $this->normalizeBusinessHours(!empty($config) ? $config : TicketConfigurationService::getBusinessHoursConfig());

        if (!$hours['enabled']) {
            return $start->copy()->addMinutes($minutes);
        }

        $originalTimezone = $start->getTimezone();
        $current = $this->advanceToNextBusinessWindow($start->copy()->setTimezone($hours['timezone']), $hours);
        $remainingMinutes = $minutes;

        while ($remainingMinutes > 0) {
            $endOfDay = $current->copy()->setTime($hours['endHour'], $hours['endMinute'], 0);
            $availableToday = intdiv(max(0, $endOfDay->getTimestamp() - $current->getTimestamp()), 60);

            if ($remainingMinutes <= $availableToday) {
                return $current->addMinutes($remainingMinutes)->setTimezone($originalTimezone);
            }

            $remainingMinutes -= $availableToday;
            $current = $this->advanceToNextBusinessWindow(
                $current->addDay()->setTime($hours['startHour'], $hours['startMinute'], 0),
                $hours
            );
        }

        return $current->setTimezone($originalTimezone);
    }

    /**
     * Business minutes from $from to $to: the inverse of addBusinessHours(), so
     * addBusinessHours($from, businessMinutesBetween($from, $to)) lands on $to whenever $to is
     * inside business time, DST days included. Counted in the business timezone; time outside
     * working hours counts as zero. With business hours disabled it is elapsed minutes.
     */
    public function businessMinutesBetween(Carbon $from, Carbon $to, array $config = []): int
    {
        if ($to->lte($from)) {
            return 0;
        }

        $hours = $this->normalizeBusinessHours(!empty($config) ? $config : TicketConfigurationService::getBusinessHoursConfig());
        if (!$hours['enabled']) {
            return intdiv($to->getTimestamp() - $from->getTimestamp(), 60);
        }

        $end = $to->copy()->setTimezone($hours['timezone']);
        $current = $this->advanceToNextBusinessWindow($from->copy()->setTimezone($hours['timezone']), $hours);
        $total = 0;

        // Bounded: one pass per business day, far beyond any step up window or hold. Mirrors
        // addBusinessHours(): a whole day counts elapsed time to its end, and the last partial day
        // counts wall clock minutes (as addMinutes() lands there), so the two stay exact inverses.
        for ($i = 0; $i < 5000 && $current->lt($end); $i++) {
            $endOfDay = $current->copy()->setTime($hours['endHour'], $hours['endMinute'], 0);
            if ($end->lt($endOfDay)) {
                $wall = fn (Carbon $at) => Carbon::parse($at->format('Y-m-d H:i:s'), 'UTC')->getTimestamp();
                $total += intdiv(max(0, $wall($end) - $wall($current)), 60);
                break;
            }
            $total += intdiv(max(0, $endOfDay->getTimestamp() - $current->getTimestamp()), 60);

            $current = $this->advanceToNextBusinessWindow(
                $current->copy()->addDay()->setTime($hours['startHour'], $hours['startMinute'], 0),
                $hours
            );
        }

        return $total;
    }

    /**
     * Advance a timestamp (already in the business timezone) to the next working moment.
     */
    protected function advanceToNextBusinessWindow(Carbon $time, ?array $hours = null): Carbon
    {
        $hours = $hours ?? $this->normalizeBusinessHours(TicketConfigurationService::getBusinessHoursConfig());
        $current = $time->copy();

        // Bounded loop: skips weekends, holidays, and after-hours safely.
        for ($i = 0; $i < 60; $i++) {
            $startOfDay = $current->copy()->setTime($hours['startHour'], $hours['startMinute'], 0);
            $endOfDay = $current->copy()->setTime($hours['endHour'], $hours['endMinute'], 0);

            if (
                !in_array($current->dayOfWeekIso, $hours['workingDays'], true)
                || $this->isHoliday($current, $hours)
                || $current->gte($endOfDay)
            ) {
                $current = $current->addDay()->setTime($hours['startHour'], $hours['startMinute'], 0);
                continue;
            }

            return $current->lt($startOfDay) ? $startOfDay : $current;
        }

        return $current;
    }

    /**
     * Whether a date (already in the business timezone) falls on an enabled holiday.
     */
    protected function isHoliday(Carbon $time, array $hours): bool
    {
        if (empty($hours['exactHolidays']) && empty($hours['recurringHolidays'])) {
            return false;
        }

        return isset($hours['exactHolidays'][$time->format('Y-m-d')])
            || isset($hours['recurringHolidays'][$time->format('m-d')]);
    }

    /**
     * Normalise a business hours config into parsed hour/minute parts.
     */
    protected function normalizeBusinessHours(array $config): array
    {
        $defaults = TicketConfigurationService::DEFAULT_BUSINESS_HOURS;
        $enabled = array_key_exists('enabled', $config)
            ? (bool) $config['enabled']
            : (bool) ($config['businessHoursEnabled'] ?? $defaults['enabled']);

        $timezone = (string) ($config['timezone'] ?? $defaults['timezone']);
        if (!in_array($timezone, \DateTimeZone::listIdentifiers(), true)) {
            $timezone = $defaults['timezone'];
        }

        [$startHour, $startMinute] = array_map('intval', explode(':', (string) ($config['startTime'] ?? $defaults['startTime'])) + [0, 0]);
        [$endHour, $endMinute] = array_map('intval', explode(':', (string) ($config['endTime'] ?? $defaults['endTime'])) + [0, 0]);
        if ($endHour * 60 + $endMinute <= $startHour * 60 + $startMinute) {
            [$startHour, $startMinute, $endHour, $endMinute] = [8, 0, 17, 0];
        }

        $days = array_values(array_filter(
            array_map('intval', (array) ($config['workingDays'] ?? $defaults['workingDays'])),
            fn ($d) => $d >= 1 && $d <= 7
        ));

        $exactHolidays = [];
        $recurringHolidays = [];
        foreach ((array) ($config['holidays'] ?? $defaults['holidays'] ?? []) as $holiday) {
            if (is_string($holiday) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $holiday)) {
                $exactHolidays[$holiday] = true;
                continue;
            }
            if (!is_array($holiday)) {
                continue;
            }
            if (array_key_exists('enabled', $holiday) && !$holiday['enabled']) {
                continue;
            }
            $date = trim((string) ($holiday['date'] ?? ''));
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
                continue;
            }
            if (!empty($holiday['recurring'])) {
                $recurringHolidays[substr($date, 5, 5)] = true;
            } else {
                $exactHolidays[$date] = true;
            }
        }

        return [
            'enabled' => $enabled,
            'timezone' => $timezone,
            'startHour' => $startHour,
            'startMinute' => $startMinute,
            'endHour' => $endHour,
            'endMinute' => $endMinute,
            'workingDays' => $days ?: [1, 2, 3, 4, 5],
            'exactHolidays' => $exactHolidays,
            'recurringHolidays' => $recurringHolidays,
        ];
    }

    /**
     * Dynamically determine and assign matching SLA rule and deadlines to a newly created ticket.
     */
    public function assignSlaToTicket(
        int $ticketId,
        int $departmentId,
        ?int $categoryId,
        string $priority,
        $createdAt = null,
        ?string $defaultSlaPolicy = null,
        ?string $branchId = null
    ) {
        $createdAtObj = $createdAt ? (is_string($createdAt) ? Carbon::parse($createdAt) : $createdAt) : now();

        $resolved = $this->resolveSlaPolicy($departmentId, $categoryId, $priority, $branchId, $defaultSlaPolicy);

        // Spec 0037 (AC-8): due dates only exist when an SLA source resolved. With no
        // source, the ticket is honestly "No SLA Configured" rather than given made up dates.
        $noSource = $this->hasNoSlaSource($resolved);
        $responseDueAt = $noSource ? null : $this->addBusinessHours($createdAtObj, (int) $resolved['response_time_limit']);
        $resolutionDueAt = $noSource ? null : $this->addBusinessHours($createdAtObj, (int) $resolved['resolution_time_limit']);

        $slaStatus = $noSource ? 'No SLA Configured' : 'On Track';

        $update = [
            'branch_id' => $branchId,
        ] + $this->slaSourceColumns($resolved) + [
            'sla_started_at' => $createdAtObj,
            'sla_paused_at' => null,
            'sla_paused_total_seconds' => 0,
            'response_due_at' => $responseDueAt,
            'resolution_due_at' => $resolutionDueAt,
            'sla_status' => $slaStatus,
            'updated_at' => now(),
        ];

        DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);

        $result = [
            'sla_rule_id' => $resolved['sla_rule_id'],
            'sla_ID' => $resolved['sla_ID'],
            'branch_sla_policy_id' => $resolved['branch_sla_policy_id'],
            'branch_priority_override_id' => $resolved['branch_priority_override_id'],
            'response_due_at' => $responseDueAt?->toDateTimeString(),
            'resolution_due_at' => $resolutionDueAt?->toDateTimeString(),
            'response_time_limit' => $resolved['response_time_limit'],
            'resolution_time_limit' => $resolved['resolution_time_limit'],
            'is_fallback' => $resolved['is_fallback'],
            'sla_status' => $slaStatus,
        ];

        if (!empty($resolved['is_branch_override'])) {
            $result['is_branch_override'] = true;
        }

        return $result;
    }

    /**
     * Pause the SLA clock for a ticket entering On Hold.
     * Sets sla_paused_at = now() if null.
     */
    public function pauseClock(int $ticketId): bool
    {
        // Spec 0039 (AC-4): pause every open assignment period. Runs even when the ticket clock was
        // already paused, so period history never misses a hold; the recorder is idempotent.
        (new AssignmentPeriodRecorder($this))->pause($ticketId);

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket || $ticket->sla_paused_at !== null) {
            return false;
        }

        DB::table('tickets')->where('ticket_ID', $ticketId)->update([
            'sla_paused_at' => now(),
            'sla_status' => 'Paused',
            'updated_at' => now(),
        ]);

        return true;
    }

    /**
     * Resume the SLA clock for a ticket leaving On Hold.
     * In a transaction with lockForUpdate:
     * - Adds paused seconds to sla_paused_total_seconds.
     * - Shifts resolution_due_at (only if resolved_at is null) forward by that amount.
     * - Shifts response_due_at (only if first_response_at is null) forward by that amount.
     * - Clears sla_paused_at.
     * No-op if not paused.
     */
    public function resumeClock(int $ticketId): bool
    {
        return DB::transaction(function () use ($ticketId) {
            // Spec 0039 (AC-4): resume paused assignment periods (idempotent, see pauseClock).
            (new AssignmentPeriodRecorder($this))->resume($ticketId);

            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
            if (!$ticket || empty($ticket->sla_paused_at)) {
                return false;
            }

            $pausedAt = Carbon::parse($ticket->sla_paused_at);
            $now = now();
            $pausedSeconds = max(0, $now->diffInSeconds($pausedAt));
            $totalPausedSeconds = (int) ($ticket->sla_paused_total_seconds ?? 0) + $pausedSeconds;

            $update = [
                'sla_paused_at' => null,
                'sla_paused_total_seconds' => $totalPausedSeconds,
                'updated_at' => $now,
            ];

            // Shift resolution_due_at forward by paused seconds only if not yet resolved
            $resDueAt = null;
            if ($ticket->resolution_due_at && empty($ticket->resolved_at)) {
                $resDueAt = Carbon::parse($ticket->resolution_due_at)->addSeconds($pausedSeconds);
                $update['resolution_due_at'] = $resDueAt;
            }

            // Shift response_due_at forward by paused seconds only if first response not yet recorded
            if ($ticket->response_due_at && empty($ticket->first_response_at)) {
                $update['response_due_at'] = Carbon::parse($ticket->response_due_at)->addSeconds($pausedSeconds);
            }

            // Re-evaluate SLA status
            $slaStatus = 'On Track';
            if ($resDueAt) {
                if ($now->gt($resDueAt)) {
                    $slaStatus = 'Breached';
                } elseif ($now->diffInMinutes($resDueAt, false) <= 240) {
                    $slaStatus = 'At Risk';
                }
            }
            $update['sla_status'] = $slaStatus;

            DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);

            return true;
        });
    }

    /**
     * Recalculate SLA deadlines when category, priority, or branch changes.
     * Based on COALESCE(sla_started_at, created_at) + rule minutes + sla_paused_total_seconds.
     * Updates sla_ID and sla_rule_id to the newly resolved policy.
     * Returns old and new deadlines.
     */
    public function recalculateForReclassification(
        int $ticketId,
        ?int $newCategoryId = null,
        ?int $newPriorityId = null,
        ?string $branchId = null
    ): array {
        return DB::transaction(function () use ($ticketId, $newCategoryId, $newPriorityId, $branchId) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
            if (!$ticket) {
                throw new \InvalidArgumentException("Ticket {$ticketId} not found");
            }

            $oldResponseDueAt = $ticket->response_due_at;
            $oldResolutionDueAt = $ticket->resolution_due_at;

            $categoryId = $newCategoryId !== null ? $newCategoryId : $ticket->problem_category_ID;
            $priorityId = $newPriorityId !== null ? $newPriorityId : $ticket->priority_ID;
            $branch = $branchId !== null ? $branchId : $ticket->branch_id;

            $priorityName = DB::table('ticket_priorities')->where('priority_ID', $priorityId)->value('priority_name') ?? 'Low';
            $departmentId = $this->resolveDepartmentForTicket($ticket);

            $resolvedPolicy = $this->resolveSlaPolicy($departmentId, $categoryId, $priorityName, $branch);

            $baseTime = $ticket->sla_started_at
                ? Carbon::parse($ticket->sla_started_at)
                : ($ticket->created_at ? Carbon::parse($ticket->created_at) : now());

            $pausedSeconds = (int) ($ticket->sla_paused_total_seconds ?? 0);

            $newResolutionDueAt = $this->addBusinessHours($baseTime, (int) $resolvedPolicy['resolution_time_limit'])
                ->addSeconds($pausedSeconds);

            $now = now();
            $slaStatus = 'On Track';
            if ($this->hasNoSlaSource($resolvedPolicy)) {
                $slaStatus = 'No SLA Configured';
            } elseif ($now->gt($newResolutionDueAt)) {
                $slaStatus = 'Breached';
            } elseif ($now->diffInMinutes($newResolutionDueAt, false) <= 240) {
                $slaStatus = 'At Risk';
            }

            // A ticket on hold keeps its clock paused; resume() extends the deadline later.
            if (!empty($ticket->sla_paused_at)) {
                $slaStatus = 'Paused';
            }

            $update = [
                'problem_category_ID' => $categoryId,
                'priority_ID' => $priorityId,
                'branch_id' => $branch,
            ] + $this->slaSourceColumns($resolvedPolicy) + [
                'resolution_due_at' => $newResolutionDueAt,
                'sla_status' => $slaStatus,
                'updated_at' => now(),
            ];

            // Only update response_due_at if first_response_at is null
            $newResponseDueAt = $oldResponseDueAt;
            if (empty($ticket->first_response_at)) {
                $newResponseDueAt = $this->addBusinessHours($baseTime, (int) $resolvedPolicy['response_time_limit'])
                    ->addSeconds($pausedSeconds);
                $update['response_due_at'] = $newResponseDueAt;
            }

            // Update live resolution SLA status if not resolved
            if (empty($ticket->resolved_at)) {
                $update['resolution_sla_status'] = $now->gt($newResolutionDueAt) ? 'BREACHED' : 'PENDING';
            }

            // Spec 0037: no SLA source means no due dates (No SLA Configured, never a guessed deadline).
            if ($this->hasNoSlaSource($resolvedPolicy)) {
                $update['resolution_due_at'] = null;
                $update['response_due_at'] = null;
                $update['resolution_sla_status'] = null;
                $newResponseDueAt = null;
            }

            DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);

            return [
                'ticket_ID' => $ticketId,
                'old_response_due_at' => $oldResponseDueAt,
                'new_response_due_at' => is_string($newResponseDueAt) ? $newResponseDueAt : ($newResponseDueAt ? $newResponseDueAt->toDateTimeString() : null),
                'old_resolution_due_at' => $oldResolutionDueAt,
                'new_resolution_due_at' => $update['resolution_due_at'] ? $newResolutionDueAt->toDateTimeString() : null,
                'resolved_policy' => $resolvedPolicy,
                'sla_status' => $slaStatus,
            ];
        });
    }

    /**
     * Recalculate SLA for reopened ticket:
     * - Clears resolved_at, closed_at.
     * - Sets resolution_sla_status = 'PENDING'.
     * - Sets sla_started_at = now() and sla_paused_total_seconds = 0 so subsequent reclassifications do not backdate deadlines.
     * - Sets resolution_due_at = now() + rule resolution minutes.
     * - Updates sla_ID and sla_rule_id to the newly resolved policy.
     */
    public function recalculateForReopen(int $ticketId): array
    {
        return DB::transaction(function () use ($ticketId) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
            if (!$ticket) {
                throw new \InvalidArgumentException("Ticket {$ticketId} not found");
            }

            $priorityName = DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID)->value('priority_name') ?? 'Low';
            $departmentId = $this->resolveDepartmentForTicket($ticket);

            $resolvedPolicy = $this->resolveSlaPolicy($departmentId, $ticket->problem_category_ID, $priorityName, $ticket->branch_id);

            $now = now();
            $newResolutionDueAt = $now->copy()->addMinutes($resolvedPolicy['resolution_time_limit']);

            $update = [
                'resolved_at' => null,
                'closed_at' => null,
                'resolution_sla_status' => 'PENDING',
                'sla_started_at' => $now,
                'sla_paused_at' => null,
                'sla_paused_total_seconds' => 0,
                'resolution_due_at' => $newResolutionDueAt,
                'updated_at' => $now,
            ] + $this->slaSourceColumns($resolvedPolicy);

            if ($this->hasNoSlaSource($resolvedPolicy)) {
                $update['resolution_due_at'] = null;
                $newResolutionDueAt = null;
            }

            DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);

            return [
                'ticket_ID' => $ticketId,
                'resolution_due_at' => $newResolutionDueAt?->toDateTimeString(),
                'resolution_sla_status' => 'PENDING',
                'resolved_policy' => $resolvedPolicy,
            ];
        });
    }

    /**
     * Record first employee response timestamp and evaluate Response SLA status.
     */
    public function recordFirstResponse(int $ticketId, $timestamp = null)
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return null;
        }

        // If first response already recorded, retain original response timestamp & status
        if ($ticket->first_response_at) {
            return [
                'first_response_at' => $ticket->first_response_at,
                'response_sla_status' => $ticket->response_sla_status,
            ];
        }

        $respTime = $timestamp ? (is_string($timestamp) ? Carbon::parse($timestamp) : $timestamp) : now();
        $status = null;

        if ($ticket->response_due_at) {
            $dueAt = Carbon::parse($ticket->response_due_at);
            $status = $respTime->lte($dueAt) ? 'MET' : 'BREACHED';
        }

        DB::table('tickets')
            ->where('ticket_ID', $ticketId)
            ->update([
                'first_response_at' => $respTime,
                'response_sla_status' => $status,
                'updated_at' => now(),
            ]);

        return [
            'first_response_at' => $respTime->toDateTimeString(),
            'response_sla_status' => $status,
        ];
    }

    /**
     * Record resolution timestamp and evaluate Resolution SLA status.
     * Fix: Do not overwrite an existing MET/BREACHED result when a ticket goes Resolved -> Closed.
     */
    public function recordResolution(int $ticketId, $timestamp = null)
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return null;
        }

        // Retain existing evaluation if already evaluated
        if ($ticket->resolution_sla_status && in_array($ticket->resolution_sla_status, ['MET', 'BREACHED'], true)) {
            return [
                'resolved_at' => $ticket->resolved_at,
                'resolution_sla_status' => $ticket->resolution_sla_status,
            ];
        }

        $resTime = $timestamp ? (is_string($timestamp) ? Carbon::parse($timestamp) : $timestamp) : now();
        $status = null;

        if ($ticket->resolution_due_at) {
            $dueAt = Carbon::parse($ticket->resolution_due_at);
            $status = $resTime->lte($dueAt) ? 'MET' : 'BREACHED';
        }

        $finalResolvedAt = $ticket->resolved_at ?: $resTime;

        DB::table('tickets')
            ->where('ticket_ID', $ticketId)
            ->update([
                'resolved_at' => $finalResolvedAt,
                'resolution_sla_status' => $status,
                'updated_at' => now(),
            ]);

        return [
            'resolved_at' => is_string($finalResolvedAt) ? $finalResolvedAt : Carbon::parse($finalResolvedAt)->toDateTimeString(),
            'resolution_sla_status' => $status,
        ];
    }

    /**
     * Backward-compatible fallback applicator.
     */
    public function applyDefaultSlaPolicy(int $ticketId, string $defaultSlaPolicy, Carbon $createdAtObj)
    {
        return $this->assignSlaToTicket($ticketId, 2, null, 'Low', $createdAtObj, $defaultSlaPolicy);
    }

    /**
     * Evaluate live SLA status for reporting / display purposes.
     */
    public function evaluateSlaStatusForTicket($ticket)
    {
        if (!$ticket) {
            return null;
        }

        $now = now();

        // Response SLA status
        $responseStatus = $ticket->response_sla_status;
        if (!$responseStatus && $ticket->response_due_at) {
            if ($ticket->first_response_at) {
                $responseStatus = Carbon::parse($ticket->first_response_at)->lte(Carbon::parse($ticket->response_due_at)) ? 'MET' : 'BREACHED';
            } elseif ($now->gt(Carbon::parse($ticket->response_due_at))) {
                $responseStatus = 'BREACHED';
            } else {
                $responseStatus = 'PENDING';
            }
        }

        // Resolution SLA status
        $resolutionStatus = $ticket->resolution_sla_status;
        if (!$resolutionStatus && $ticket->resolution_due_at) {
            if ($ticket->resolved_at) {
                $resolutionStatus = Carbon::parse($ticket->resolved_at)->lte(Carbon::parse($ticket->resolution_due_at)) ? 'MET' : 'BREACHED';
            } elseif ($now->gt(Carbon::parse($ticket->resolution_due_at))) {
                $resolutionStatus = 'BREACHED';
            } else {
                $resolutionStatus = 'PENDING';
            }
        }

        return [
            'response_sla_status' => $responseStatus,
            'resolution_sla_status' => $resolutionStatus,
        ];
    }

    /** Minutes before resolution_due_at when an open ticket counts as At Risk (AC-13 step 6). */
    public const AT_RISK_MINUTES = SlaMetrics::AT_RISK_MINUTES;

    /**
     * Compute comprehensive SLA metrics (status, due date, minutes remaining) for ticket monitoring.
     * Consistently used by CS queue and ticket detail view.
     *
     * Spec 0037 (AC-13) precedence, shared with slaStatusKeySql() so row badges, summary
     * cards, and SQL filters always agree:
     *   1. sla_status 'SLA Unavailable' stays Unavailable
     *   2. No SLA Configured: no source column and no resolution_due_at
     *   3. Paused: the ticket is On Hold
     *   4. Closed or Resolved: Breached if resolved after resolution_due_at, else Compliant
     *   5. Breached: now is past resolution_due_at
     *   6. At Risk: within 4 hours of resolution_due_at
     *   7. On Track
     * Tickets with no due date never get a guessed (24 or 48 hour) status.
     */
    public function computeTicketSlaMetrics($ticket): array
    {
        return SlaMetrics::compute($ticket);
    }

    /**
     * SQL form of computeTicketSlaMetrics() (spec 0037, AC-13, AC-14). Returns a CASE
     * expression and its bindings that yield one key per ticket row:
     * unavailable, no_sla, paused, compliant, breached, at_risk, on_track.
     *
     * @param string $t  tickets alias
     * @param string $ts ticket_statuses alias (must be joined)
     * @return array{0: string, 1: array}
     */
    public function slaStatusKeySql(string $t = 't', string $ts = 'ts', ?Carbon $now = null): array
    {
        $now = ($now ?? now())->copy();
        $nowStr = $now->toDateTimeString();
        $riskStr = $now->copy()->addMinutes(self::AT_RISK_MINUTES)->toDateTimeString();

        $noSource = implode(' AND ', array_map(fn ($c) => "{$t}.{$c} IS NULL", self::SLA_SOURCE_COLUMNS));
        $due = "{$t}.resolution_due_at";
        $status = "LOWER(COALESCE({$ts}.status_name, ''))";

        $sql = "(CASE"
            . " WHEN {$t}.sla_status = 'SLA Unavailable' THEN 'unavailable'"
            . " WHEN ({$noSource}) AND {$due} IS NULL THEN 'no_sla'"
            . " WHEN {$status} IN ('on hold', 'on-hold', 'paused') OR {$t}.ticket_status_ID = 11 OR {$t}.sla_paused_by_maintenance = 1 THEN 'paused'"
            . " WHEN {$status} IN ('closed', 'resolved') THEN"
            . "   (CASE WHEN {$due} IS NOT NULL AND COALESCE({$t}.resolved_at, {$t}.closed_at, ?) > {$due} THEN 'breached' ELSE 'compliant' END)"
            . " WHEN {$due} IS NULL THEN 'on_track'"
            . " WHEN {$due} < ? THEN 'breached'"
            . " WHEN {$due} <= ? THEN 'at_risk'"
            . " ELSE 'on_track' END)";

        return [$sql, [$nowStr, $nowStr, $riskStr]];
    }

    /** Map a UI or API SLA filter value to a slaStatusKeySql() key, or null for "all". */
    public static function normalizeSlaFilterKey(?string $value): ?string
    {
        $v = strtolower(trim((string) $value));
        $v = str_replace([' ', '-'], '_', $v);
        return match ($v) {
            '', 'all', 'all_sla', 'all_sla_statuses' => null,
            'breached' => 'breached',
            'at_risk', 'atrisk' => 'at_risk',
            'on_track', 'ontrack' => 'on_track',
            'paused' => 'paused',
            'compliant' => 'compliant',
            'no_sla', 'no_sla_configured', 'nosla' => 'no_sla',
            'unavailable', 'sla_unavailable' => 'unavailable',
            default => 'invalid',
        };
    }

    /**
     * Classify ticket risk into standard categories: 'breached', 'near_breach', 'within_sla'.
     * Used by SuperAdmin, Admin, and Employee personal dashboards.
     */
    public function classifyTicketRisk($ticket): string
    {
        $metrics = $this->computeTicketSlaMetrics($ticket);
        if (!empty($metrics['is_breached']) || ($metrics['status'] ?? '') === 'Breached') {
            return 'breached';
        }
        if (!empty($metrics['is_at_risk']) || ($metrics['status'] ?? '') === 'At Risk') {
            return 'near_breach';
        }
        return 'within_sla';
    }

    /**
     * Inspect all active tickets for SLA breach or at risk conditions.
     * Dispatches notifications to CS and assigned employees with deduplication.
     */
    public function checkAndNotifySlaAlerts(): array
    {
        $now = now();
        $notificationService = app(TicketNotificationService::class);

        // Fetch unresolved tickets (excluding Closed, Resolved, Discarded, Cancelled)
        $activeTickets = DB::table('tickets as t')
            ->leftJoin('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->where(function ($q) {
                $q->whereNull('ts.status_name')
                  ->orWhereNotIn(DB::raw('LOWER(ts.status_name)'), ['closed', 'resolved', 'discarded', 'cancelled']);
            })
            ->leftJoin('ticket_sla_alerts as a', 'a.ticket_id', '=', 't.ticket_ID')
            ->select(
                't.*',
                'ts.status_name',
                'c.client_name',
                // Alert bookkeeping lives only in ticket_sla_alerts (spec 0049, release 2). Aliased so it can
                // never clash with a same named column on tickets; assigned back under the original names below.
                'a.sla_risk_notified_at as alert_sla_risk_notified_at',
                'a.sla_breach_notified_at as alert_sla_breach_notified_at',
                'a.last_sla_breach_alert_at as alert_last_sla_breach_alert_at'
            )
            ->get();

        $breachNotifiedCount = 0;
        $riskNotifiedCount = 0;
        $evaluatedCount = 0;
        $cadenceMinutes = $this->getSlaBreachRealertInterval();

        foreach ($activeTickets as $ticket) {
            $evaluatedCount++;
            $ticketId = (int) $ticket->ticket_ID;
            $ticket->sla_risk_notified_at = $ticket->alert_sla_risk_notified_at;
            $ticket->sla_breach_notified_at = $ticket->alert_sla_breach_notified_at;
            $ticket->last_sla_breach_alert_at = $ticket->alert_last_sla_breach_alert_at;
            $metrics = $this->computeTicketSlaMetrics($ticket);
            $status = $metrics['status'];

            // 1. Check Breached
            if ($status === 'Breached') {
                $lastAlert = $ticket->last_sla_breach_alert_at ?: $ticket->sla_breach_notified_at;
                $shouldAlert = empty($ticket->sla_breach_notified_at);
                if (!$shouldAlert && $lastAlert && Carbon::parse($lastAlert)->diffInMinutes($now) >= $cadenceMinutes) {
                    $shouldAlert = true;
                }

                if ($shouldAlert) {
                    $this->dispatchSlaBreachAlert($ticket, $metrics, $notificationService);
                    DB::transaction(function () use ($ticketId, $ticket, $now) {
                        DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                            'sla_status' => 'Breached',
                            'updated_at' => $now,
                        ]);
                        // The first breach time is "existing value, else now": filled only when the row has none.
                        $this->upsertSlaAlert($ticketId, $ticket, ['last_sla_breach_alert_at' => $now], $now, [
                            'sla_breach_notified_at' => $ticket->sla_breach_notified_at ?: $now,
                        ]);
                    });
                    $breachNotifiedCount++;
                } elseif (($ticket->sla_status ?? '') !== 'Breached') {
                    DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                        'sla_status' => 'Breached',
                        'updated_at' => $now,
                    ]);
                }
                continue;
            }

            // 2. Check At Risk
            if ($status === 'At Risk') {
                if (empty($ticket->sla_risk_notified_at)) {
                    $this->dispatchSlaRiskAlert($ticket, $metrics, $notificationService);
                    DB::transaction(function () use ($ticketId, $ticket, $now) {
                        DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                            'sla_status' => 'At Risk',
                            'updated_at' => $now,
                        ]);
                        $this->upsertSlaAlert($ticketId, $ticket, ['sla_risk_notified_at' => $now], $now);
                    });
                    $riskNotifiedCount++;
                } elseif (($ticket->sla_status ?? '') !== 'At Risk') {
                    DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                        'sla_status' => 'At Risk',
                        'updated_at' => $now,
                    ]);
                }
                continue;
            }

            // 3. Status is On Track, Paused, or No SLA Configured
            if (($ticket->sla_status ?? '') !== $status) {
                DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                    'sla_status' => $status,
                    'updated_at' => $now,
                ]);
            }
        }

        return [
            'evaluated_tickets' => $evaluatedCount,
            'breach_notifications_sent' => $breachNotifiedCount,
            'risk_notifications_sent' => $riskNotifiedCount,
        ];
    }

    /**
     * Record SLA alert bookkeeping in ticket_sla_alerts (one row per ticket, keyed by ticket_id).
     *
     * $set columns are written as given. Every other alert column is carried over (spec 0049, AC-10):
     * a new row takes the value the checker loaded for the ticket (or the $fill override), and an existing row
     * keeps its own value when it has one, else takes that same value ("fill if empty"). So a write never clears
     * another run's timestamp. Since release 2 the loaded value is the row's own value, so for an existing row
     * the carry over is a no op; it is kept as a guard against overlapping checker runs.
     */
    private function upsertSlaAlert(int $ticketId, object $ticket, array $set, $now, array $fill = []): void
    {
        $useAlias = (bool) DB::connection()->getConfig('use_upsert_alias');
        $row = ['ticket_id' => $ticketId];
        $update = [];

        foreach (self::SLA_ALERT_COLUMNS as $column) {
            if (array_key_exists($column, $set)) {
                $row[$column] = $set[$column];
                $update[] = $column;
                continue;
            }

            $row[$column] = array_key_exists($column, $fill) ? $fill[$column] : ($ticket->{$column} ?? null);
            // The incoming (inserted) value is the carried value, referenced the same way Laravel's MySQL grammar does.
            $incoming = $useAlias ? "`laravel_upsert_alias`.`{$column}`" : "VALUES(`{$column}`)";
            $update[$column] = DB::raw("COALESCE(`ticket_sla_alerts`.`{$column}`, {$incoming})");
        }

        $row['created_at'] = $now;
        $row['updated_at'] = $now;
        $update[] = 'updated_at';

        DB::table('ticket_sla_alerts')->upsert([$row], ['ticket_id'], $update);
    }

    /**
     * Get the cadence interval in minutes for recurring breach alerts from configuration.
     */
    public function getSlaBreachRealertInterval(): int
    {
        try {
            $configService = app(TicketConfigurationService::class);
            $interval = $configService->get('sla_breach_realert_interval_minutes');
            if ($interval && is_numeric($interval) && (int) $interval > 0) {
                return (int) $interval;
            }
        } catch (\Throwable $e) {
            // fallback if configuration service is unavailable
        }
        return 240; // Default 4 hours cadence
    }

    /**
     * Dispatch alert notifications to CS and assigned employees for an SLA breach.
     */
    protected function dispatchSlaBreachAlert($ticket, array $metrics, TicketNotificationService $notificationService): void
    {
        $ticketId = (int) $ticket->ticket_ID;
        $ticketRef = 'TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT);
        $ticketTitle = $ticket->title ?: 'Ticket #' . $ticketId;
        $dueAt = $metrics['due_at'] ?? $ticket->resolution_due_at;

        // Fetch Category name
        $categoryName = !empty($ticket->problem_category_ID)
            ? DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name')
            : 'General';

        // Fetch Priority name
        $priorityName = !empty($ticket->priority_ID)
            ? DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID)->value('priority_name')
            : 'Medium';

        // Fetch Customer name
        $customerName = $ticket->client_name ?: (
            !empty($ticket->created_by) ? DB::table('clients')->where('id', $ticket->created_by)->value('client_name') : 'Valued Customer'
        );

        // Compute overdue duration
        $overdueMinutes = $dueAt ? max(1, (int) Carbon::parse($dueAt)->diffInMinutes(now())) : 0;
        $overdueDuration = $overdueMinutes >= 60
            ? round($overdueMinutes / 60, 1) . ' hours overdue'
            : "{$overdueMinutes} minutes overdue";

        // Collect assigned employee IDs
        $assignedEmpIds = DB::table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->whereNull('completed_at')
            ->pluck('employee_ID')
            ->map(fn($id) => (int) $id)
            ->all();

        if (!empty($ticket->assigned_to)) {
            $assignedEmpIds[] = (int) $ticket->assigned_to;
        }
        $assignedEmpIds = array_values(array_unique(array_filter($assignedEmpIds)));

        $notificationData = [
            'type' => 'overdue_sla_breach',
            'ticket_id' => $ticketId,
            'ticket_ref' => $ticketRef,
            'title' => $ticketTitle,
            'summary' => $ticketTitle,
            'customer' => $customerName,
            'category' => $categoryName,
            'priority' => $priorityName,
            'overdue_duration' => $overdueDuration,
            'sla_status' => 'Breached',
            'due_at' => $dueAt,
            'link' => "/ticketing/employee/machine",
            'deep_link' => "/ticketing/employee/machine",
        ];

        $csTitle = "SLA Alert: Ticket {$ticketRef} Breached";
        $csMessage = "Ticket {$ticketRef}: \"{$ticketTitle}\" has breached its resolution SLA deadline ({$overdueDuration}).";
        $notificationService->notifyCS($csTitle, $csMessage, $ticketId, $notificationData, null, 'overdue_sla_breach');

        $empTitle = "SLA Alert: Assigned Ticket {$ticketRef} Breached";
        $empMessage = "Urgent: Assigned Ticket {$ticketRef}: \"{$ticketTitle}\" has breached its resolution SLA deadline ({$overdueDuration}). Immediate action required.";
        foreach ($assignedEmpIds as $empId) {
            $notificationService->notifyRecipient(
                $empId,
                'employee',
                $empTitle,
                $empMessage,
                $ticketId,
                $notificationData,
                'overdue_sla_breach'
            );

            // Also send email alert respecting preferences and retry logic
            $notificationService->sendTicketEmail(
                $empId,
                $empTitle,
                $empMessage,
                $ticketId,
                $ticketTitle,
                $categoryName,
                $priorityName,
                'overdue_sla_breach',
                [
                    'customer_name' => $customerName,
                    'sla_deadline' => $dueAt,
                    'overdue_duration' => $overdueDuration,
                ]
            );
        }

        // Notify designated Department Manager(s) for this ticket (AC-9)
        $managers = $this->resolveDepartmentManagersForTicket($ticket);
        foreach ($managers as $manager) {
            if ($manager && !in_array((int) $manager->emp_id, $assignedEmpIds, true)) {
                $mgrTitle = "Department SLA Breach Alert: {$ticketRef}";
                $mgrMessage = "Manager Alert: Ticket {$ticketRef}: \"{$ticketTitle}\" has breached its resolution SLA deadline ({$overdueDuration}). Immediate departmental intervention required.";
                $notificationService->notifyRecipient(
                    (int) $manager->emp_id,
                    'employee',
                    $mgrTitle,
                    $mgrMessage,
                    $ticketId,
                    array_merge($notificationData, [
                        'is_manager_alert' => true,
                        'manager_name' => $manager->first_name . ' ' . $manager->last_name,
                    ]),
                    'overdue_sla_breach'
                );

                $notificationService->sendTicketEmail(
                    (int) $manager->emp_id,
                    $mgrTitle,
                    $mgrMessage,
                    $ticketId,
                    $ticketTitle,
                    $categoryName,
                    $priorityName,
                    'overdue_sla_breach',
                    [
                        'customer_name' => $customerName,
                        'sla_deadline' => $dueAt,
                        'overdue_duration' => $overdueDuration,
                    ]
                );
            }
        }

        // The first breach alert escalates the ticket to these managers: record them so they see it as
        // escalated to them (queue, conversation access) and CS sees who it went to. Re-alerts do not.
        if (empty($ticket->sla_breach_notified_at)) {
            try {
                app(EscalationParticipants::class)->record(
                    $ticketId,
                    collect($managers)->filter()->map(fn ($m) => (int) $m->emp_id)->all(),
                    (int) (DB::table('employees')->value('emp_id') ?? 1),
                    'system',
                    "SLA breached ({$overdueDuration}): escalated automatically."
                );
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning("Failed to record SLA breach escalation for ticket #{$ticketId}: {$e->getMessage()}");
            }
        }

        // Broadcast real-time change
        // $managers can be empty (no department manager), so never rely on the foreach variable here.
        $lastManager = collect($managers)->filter()->last();
        $notificationService->broadcastTicketChange('sla_breach', $ticketId, [
            'ticket_id' => $ticketId,
            'sla_status' => 'Breached',
            'employee_ids' => $assignedEmpIds,
            'manager_id' => $lastManager ? (int) $lastManager->emp_id : null,
            'overdue_duration' => $overdueDuration,
        ]);

        // Audit log entry
        $systemEmpId = DB::table('employees')->value('emp_id') ?? 1;
        try {
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => 'sla_breached',
                'action_by_ID' => $systemEmpId,
                'actor_type' => 'system',
                'actor_role' => 'system',
                'is_system' => 1,
                'details' => json_encode([
                    'sla_status' => 'Breached',
                    'due_at' => $dueAt,
                    'overdue_duration' => $overdueDuration,
                    'customer' => $customerName,
                    'category' => $categoryName,
                    'priority' => $priorityName,
                    'assigned_employees' => $assignedEmpIds,
                ]),
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning("Failed to record sla_breached audit log for ticket #{$ticketId}: {$e->getMessage()}");
        }
    }

    /**
     * Dispatch an urgent breach alert to a newly assigned employee when a ticket is already breached.
     */
    public function dispatchReassignmentBreachAlert(int $ticketId, int $newEmployeeId): void
    {
        $ticket = DB::table('tickets as t')
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->where('t.ticket_ID', $ticketId)
            ->select('t.*', 'c.client_name')
            ->first();

        if (!$ticket) {
            return;
        }

        $metrics = $this->computeTicketSlaMetrics($ticket);
        if ($metrics['status'] !== 'Breached') {
            return;
        }

        $notificationService = app(TicketNotificationService::class);
        $dueAt = $metrics['due_at'] ?? $ticket->resolution_due_at;
        $ticketRef = 'TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT);
        $ticketTitle = $ticket->title ?: 'Ticket #' . $ticketId;

        $categoryName = !empty($ticket->problem_category_ID)
            ? DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name')
            : 'General';
        $priorityName = !empty($ticket->priority_ID)
            ? DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID)->value('priority_name')
            : 'Medium';
        $customerName = $ticket->client_name ?: (
            !empty($ticket->created_by) ? DB::table('clients')->where('id', $ticket->created_by)->value('client_name') : 'Valued Customer'
        );

        $overdueMinutes = $dueAt ? max(1, (int) Carbon::parse($dueAt)->diffInMinutes(now())) : 0;
        $overdueDuration = $overdueMinutes >= 60
            ? round($overdueMinutes / 60, 1) . ' hours overdue'
            : "{$overdueMinutes} minutes overdue";

        $notificationData = [
            'type' => 'overdue_sla_breach',
            'ticket_id' => $ticketId,
            'ticket_ref' => $ticketRef,
            'title' => $ticketTitle,
            'summary' => $ticketTitle,
            'customer' => $customerName,
            'category' => $categoryName,
            'priority' => $priorityName,
            'overdue_duration' => $overdueDuration,
            'sla_status' => 'Breached',
            'due_at' => $dueAt,
            'link' => "/ticketing/employee/machine",
            'deep_link' => "/ticketing/employee/machine",
            'is_reassignment' => true,
        ];

        $empTitle = "SLA Alert: Reassigned Ticket {$ticketRef} Already Breached";
        $empMessage = "Urgent: You have been assigned Ticket {$ticketRef}: \"{$ticketTitle}\" which has already breached its resolution SLA deadline ({$overdueDuration}). Immediate action required.";

        $notificationService->notifyRecipient(
            $newEmployeeId,
            'employee',
            $empTitle,
            $empMessage,
            $ticketId,
            $notificationData,
            'overdue_sla_breach'
        );

        $notificationService->sendTicketEmail(
            $newEmployeeId,
            $empTitle,
            $empMessage,
            $ticketId,
            $ticketTitle,
            $categoryName,
            $priorityName,
            'overdue_sla_breach',
            [
                'customer_name' => $customerName,
                'sla_deadline' => $dueAt,
                'overdue_duration' => $overdueDuration,
            ]
        );

        // Audit log entry for reassignment breach alert
        $systemEmpId = DB::table('employees')->value('emp_id') ?? 1;
        try {
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => 'sla_breached_reassigned',
                'is_system' => 1,
                'actor_role' => 'system',
                'action_by_ID' => $systemEmpId,
                'actor_type' => 'system',
                'details' => json_encode([
                    'sla_status' => 'Breached',
                    'due_at' => $dueAt,
                    'overdue_duration' => $overdueDuration,
                    'new_employee_id' => $newEmployeeId,
                    'customer' => $customerName,
                    'category' => $categoryName,
                    'priority' => $priorityName,
                ]),
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning("Failed to record sla_breached_reassigned audit log: {$e->getMessage()}");
        }
    }

    /**
     * Dispatch alert notifications to CS and assigned employees for an at-risk ticket.
     */
    protected function dispatchSlaRiskAlert($ticket, array $metrics, TicketNotificationService $notificationService): void
    {
        $ticketId = (int) $ticket->ticket_ID;
        $ticketRef = 'TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT);
        $ticketTitle = $ticket->title ?: 'Ticket #' . $ticketId;
        $dueAt = $metrics['due_at'] ?? $ticket->resolution_due_at;
        $remainingMin = $metrics['time_remaining_minutes'] ?? 0;
        $remainingText = $remainingMin > 60 ? round($remainingMin / 60, 1) . ' hours' : "{$remainingMin} minutes";

        // Collect assigned employee IDs
        $assignedEmpIds = DB::table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->whereNull('completed_at')
            ->pluck('employee_ID')
            ->map(fn($id) => (int) $id)
            ->all();

        if (!empty($ticket->assigned_to)) {
            $assignedEmpIds[] = (int) $ticket->assigned_to;
        }
        $assignedEmpIds = array_values(array_unique(array_filter($assignedEmpIds)));

        $notificationData = [
            'type' => 'sla_breach_warning',
            'ticket_id' => $ticketId,
            'ticket_ref' => $ticketRef,
            'title' => $ticketTitle,
            'sla_status' => 'At Risk',
            'due_at' => $dueAt,
            'time_remaining_minutes' => $remainingMin,
            'link' => "/ticketing/employee/machine",
        ];

        $csTitle = "SLA Warning: Ticket {$ticketRef} At Risk";
        $csMessage = "Ticket {$ticketRef}: \"{$ticketTitle}\" is at risk of breaching SLA deadline ({$remainingText} remaining).";
        $notificationService->notifyCS($csTitle, $csMessage, $ticketId, $notificationData, null, 'sla_breach_warning');

        $empTitle = "SLA Warning: Assigned Ticket {$ticketRef} At Risk";
        $empMessage = "Warning: Assigned Ticket {$ticketRef}: \"{$ticketTitle}\" has {$remainingText} remaining before SLA breach. Please take prompt action.";
        foreach ($assignedEmpIds as $empId) {
            $notificationService->notifyRecipient(
                $empId,
                'employee',
                $empTitle,
                $empMessage,
                $ticketId,
                $notificationData,
                'sla_breach_warning'
            );
        }

        // Broadcast real-time change
        $notificationService->broadcastTicketChange('sla_at_risk', $ticketId, [
            'ticket_id' => $ticketId,
            'sla_status' => 'At Risk',
            'employee_ids' => $assignedEmpIds,
        ]);

        // Audit log entry
        $systemEmpId = DB::table('employees')->value('emp_id') ?? 1;
        try {
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => 'sla_at_risk',
                'action_by_ID' => $systemEmpId,
                'actor_type' => 'system',
                'details' => json_encode([
                    'sla_status' => 'At Risk',
                    'due_at' => $dueAt,
                    'time_remaining_minutes' => $remainingMin,
                    'assigned_employees' => $assignedEmpIds,
                ]),
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            // Silently continue if audit log table structure varies
        }
    }

    /**
     * Resolve the designated department manager for a ticket (AC-9).
     */
    public function resolveDepartmentManagersForTicket($ticket): array
    {
        // Escalation follows the people working the ticket: the manager of each assignee's
        // department (an IT assignee and a Service assignee reach both managers). The category
        // based lookup below only runs when the ticket has no assignee to follow.
        $assigneeManagers = $this->resolveAssigneeDepartmentManagers($ticket);
        if (!empty($assigneeManagers)) {
            return $assigneeManagers;
        }

        $categoryName = '';
        if (!empty($ticket->problem_category_ID)) {
            $categoryName = (string) (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '');
        }
        $catLower = strtolower($categoryName . ' ' . ($ticket->title ?? '') . ' ' . ($ticket->description ?? ''));

        // Check assigned employee's department or ticket department
        $assignedDept = '';
        if (!empty($ticket->assigned_to)) {
            $assignedDept = (string) (DB::table('employees')->where('emp_id', $ticket->assigned_to)->value('department') ?? '');
        }

        $hasPosLevel = true;

        $targetDept = $assignedDept;
        if (empty($targetDept) && !empty($ticket->department_id)) {
            $targetDept = (string) (DB::table('departments')->where('id', $ticket->department_id)->value('name') ?? '');
        }

        $managers = collect();

        // Without an assignee to follow, only managers in the ticket's own branch are alerted.
        $branchId = $this->ticketBranchId($ticket);

        if (!empty($targetDept)) {
            $directManagers = $this->whereEmployeeBranch(DB::table('employees'), $branchId)
                ->whereRaw('LOWER(department) = ?', [strtolower(trim($targetDept))])
                ->where(function ($q) use ($hasPosLevel) {
                    if ($hasPosLevel) {
                        $q->whereIn(DB::raw('LOWER(COALESCE(position_level, ""))'), ['manager', 'lead', 'senior'])
                          ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                          ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%lead%']);
                    } else {
                        $q->whereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                          ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%lead%']);
                    }
                })
                ->orderByRaw("CASE 
                    WHEN LOWER(COALESCE(position_level, '')) = 'manager' THEN 1 
                    WHEN LOWER(COALESCE(position_level, '')) = 'lead' THEN 2 
                    WHEN LOWER(COALESCE(position_level, '')) = 'senior' THEN 3 
                    ELSE 4 END")
                ->get();

            if ($directManagers->isNotEmpty()) {
                $managers = $managers->merge($directManagers);
            }
        }

        $fullContext = strtolower($catLower . ' ' . $assignedDept);

        $isIT = (bool) preg_match('/\b(it|information technology|software|network|system|server|database|computer|login|password|wifi|bug|api)\b/i', $fullContext);
        $isCS = (bool) preg_match('/\b(customer service|customer support|cs|inquiry|billing|account|client)\b/i', $fullContext);
        $isService = (bool) preg_match('/\b(service|biomedical|machine|hardware|device|calibration|repair|equipment|imaging|clinical|maintenance|radiology|facilities)\b/i', $fullContext);

        if ($isIT && !$isCS && !$isService) {
            $deptType = 'it';
        } elseif ($isCS && !$isService && !$isIT) {
            $deptType = 'cs';
        } else {
            $deptType = $isIT ? 'it' : 'service';
        }

        if (!empty($assignedDept)) {
            $adLower = strtolower($assignedDept);
            if (str_contains($adLower, 'customer')) {
                $deptType = 'cs';
            } elseif (str_contains($adLower, 'it') || str_contains($adLower, 'network')) {
                $deptType = 'it';
            } elseif (str_contains($adLower, 'service') || str_contains($adLower, 'biomedical') || str_contains($adLower, 'radiology') || str_contains($adLower, 'facilities')) {
                $deptType = 'service';
            }
        }

        $query = $this->whereEmployeeBranch(DB::table('employees'), $branchId)
            ->where(function ($q) use ($hasPosLevel) {
                if ($hasPosLevel) {
                    $q->whereRaw('LOWER(COALESCE(position_level, "")) = ?', ['manager'])
                      ->orWhereRaw('LOWER(COALESCE(position_level, "")) = ?', ['lead'])
                      ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%']);
                } else {
                    $q->whereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                      ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%lead%']);
                }
            });

        if ($deptType === 'it') {
            $query->where(function ($q) {
                $q->whereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%it%'])
                  ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%network%'])
                  ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%it%']);
            });
        } elseif ($deptType === 'cs') {
            $query->where(function ($q) {
                $q->whereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%customer%'])
                  ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%customer%']);
            });
        } else {
            $query->where(function ($q) {
                $q->where(function ($sq) {
                    $sq->whereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%service%'])
                       ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%biomedical%'])
                       ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%radiology%'])
                       ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%facilities%']);
                })->whereRaw('LOWER(COALESCE(department, "")) NOT LIKE ?', ['%customer%'])
                  ->whereRaw('LOWER(COALESCE(role, "")) NOT LIKE ?', ['%customer%']);
            });
        }

        if ($hasPosLevel) {
            $query->orderByRaw("CASE WHEN LOWER(COALESCE(position_level, '')) = 'manager' THEN 1 WHEN LOWER(COALESCE(position_level, '')) = 'lead' THEN 2 ELSE 3 END");
        }

        $deptManagers = $query->get();
        if ($deptManagers->isNotEmpty()) {
            $managers = $managers->merge($deptManagers);
        }

        // Fallback to Configuration Service
        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $res = \Illuminate\Support\Facades\Http::timeout(2)->get("{$configUrl}/api/ticket-configurations/department_managers");
            if ($res->successful()) {
                $val = $res->json('value') ?? $res->json();
                if (!empty($val[$deptType]['id'])) {
                    $cfgManager = DB::table('employees')->where('emp_id', $val[$deptType]['id'])->first();
                    if ($cfgManager && $this->employeeBranchId($cfgManager) === $branchId) {
                        $managers->push($cfgManager);
                    }
                }
            }
        } catch (\Throwable $e) {}

        if ($managers->isEmpty()) {
            $defaultMgrId = match ($deptType) {
                'it' => 1038,
                'cs' => 1,
                default => 1028,
            };
            $defManager = DB::table('employees')->where('emp_id', $defaultMgrId)->first();
            if ($defManager && $this->employeeBranchId($defManager) === $branchId) {
                $managers->push($defManager);
            }
        }

        return $managers->unique('emp_id')->values()->all();
    }

    /**
     * One manager per department among the ticket's active assignees.
     *
     * A superadmin configured manager (configuration-service `department_managers`) wins for the
     * departments it covers; otherwise the department's highest ranked active manager is used.
     * Assignees themselves are never returned as their own escalation manager.
     *
     * @param  int|null  $branchId  look for managers in this branch instead of each assignee's own
     *                              branch (the escalation chain passes the ticket's branch)
     * @return array<int, object> employee rows, unique by emp_id
     */
    public function resolveAssigneeDepartmentManagers($ticket, ?int $branchId = null): array
    {
        $ticketId = (int) ($ticket->ticket_ID ?? 0);

        $assigneeIds = $ticketId > 0
            ? DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->whereNull('completed_at')
                ->pluck('employee_ID')
                ->map(fn ($id) => (int) $id)
                ->all()
            : [];
        if (!empty($ticket->assigned_to)) {
            $assigneeIds[] = (int) $ticket->assigned_to;
        }
        return $this->resolveManagersForEmployees($assigneeIds, $branchId);
    }

    /**
     * One manager set per department among the given employees, each in that employee's own branch.
     * Same rules as resolveAssigneeDepartmentManagers; used to preview escalation recipients for
     * employees CS is about to assign.
     *
     * @param  int[]  $assigneeIds
     * @param  int|null  $branchId  look for managers in this branch instead of each employee's own
     *                              branch, so a ticket's escalation stays inside the ticket's branch
     * @return array<int, object> employee rows, unique by emp_id
     */
    public function resolveManagersForEmployees(array $assigneeIds, ?int $branchId = null): array
    {
        $assigneeIds = array_values(array_unique(array_filter(array_map('intval', $assigneeIds))));
        if (empty($assigneeIds)) {
            return [];
        }

        // One (department, branch) pair per assignee: an escalation only reaches the manager of the
        // assignee's department in the assignee's own branch, never a manager in another branch.
        $departmentBranches = DB::table('employees')
            ->whereIn('emp_id', $assigneeIds)
            ->get(['department', 'branch_id'])
            ->map(fn ($e) => ['department' => trim((string) $e->department), 'branch_id' => $branchId ?? $this->employeeBranchId($e)])
            ->filter(fn ($p) => $p['department'] !== '')
            ->unique(fn ($p) => strtolower($p['department']) . '|' . $p['branch_id'])
            ->values()
            ->all();
        if (empty($departmentBranches)) {
            return [];
        }

        $configured = [];
        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $res = \Illuminate\Support\Facades\Http::timeout(2)->get("{$configUrl}/api/ticket-configurations/department_managers");
            if ($res->successful()) {
                $configured = (array) ($res->json('value') ?? $res->json() ?? []);
            }
        } catch (\Throwable $e) {
            // The directory lookup below still finds a manager.
        }

        $managers = [];
        foreach ($departmentBranches as $pair) {
            $department = $pair['department'];
            $branchId = $pair['branch_id'];
            $deptLower = strtolower($department);
            $configKey = match (true) {
                in_array($deptLower, ['it', 'it support'], true) => 'it',
                in_array($deptLower, ['customer service', 'cs'], true) => 'cs',
                $deptLower === 'service' => 'service',
                default => null,
            };

            // The configured department manager, when that employee actually exists, works in the
            // assignee's branch, and is still an active manager of that department. The setting is
            // not updated when someone is deactivated, demoted or moved, so it must not bring back
            // a person the directory no longer treats as this department's team lead.
            // Managers on approved leave today are left out at every step, so no fallback adds them back.
            $leave = app(ActiveLeaveLookup::class);

            if ($configKey && !empty($configured[$configKey]['id'])) {
                $configuredManager = DB::table('employees')->where('emp_id', (int) $configured[$configKey]['id'])->first();
                if ($configuredManager
                    && !in_array((int) $configuredManager->emp_id, $assigneeIds, true)
                    && $this->employeeBranchId($configuredManager) === $branchId
                    && $this->isActiveDepartmentManager($configuredManager, $deptLower)
                    && $leave->onLeaveIds([(int) $configuredManager->emp_id]) === []) {
                    $managers[(int) $configuredManager->emp_id] = $configuredManager;
                }
            }

            // Every active manager of the department in that branch is alerted, not only the first
            // one found: a department can have several managers and each watches its escalations/breaches.
            $deptManagers = $leave->excludeOnLeave($this->whereEmployeeBranch(DB::table('employees'), $branchId))
                ->whereRaw('LOWER(TRIM(COALESCE(department, ""))) = ?', [$deptLower])
                ->where('is_active', 1)
                ->whereNotIn('emp_id', $assigneeIds)
                ->whereRaw('LOWER(COALESCE(position_level, "")) = ?', ['manager'])
                ->orderBy('emp_id')
                ->get();

            // Older directories mark managers by role name instead of position level.
            if ($deptManagers->isEmpty()) {
                $deptManagers = $leave->excludeOnLeave($this->whereEmployeeBranch(DB::table('employees'), $branchId))
                    ->whereRaw('LOWER(TRIM(COALESCE(department, ""))) = ?', [$deptLower])
                    ->where('is_active', 1)
                    ->whereNotIn('emp_id', $assigneeIds)
                    ->whereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                    ->orderBy('emp_id')
                    ->get();
            }

            foreach ($deptManagers as $manager) {
                $managers[(int) $manager->emp_id] = $manager;
            }
        }

        return array_values($managers);
    }

    /**
     * An employee's branch id. Employees without one belong to the main branch (id 1), the same
     * rule the manager dashboard and admin scoping use.
     */
    public function employeeBranchId(?object $employee): int
    {
        $id = (int) ($employee->branch_id ?? 0);
        return $id > 0 ? $id : 1;
    }

    /**
     * Whether an employee row is an active manager of the given department, by the same rules the
     * directory lookup in resolveManagersForEmployees() uses: position level Manager, or (older
     * directories) a role name containing "manager".
     */
    private function isActiveDepartmentManager(object $employee, string $deptLower): bool
    {
        if ((int) ($employee->is_active ?? 0) !== 1) {
            return false;
        }
        if (strtolower(trim((string) ($employee->department ?? ''))) !== $deptLower) {
            return false;
        }

        return strtolower(trim((string) ($employee->position_level ?? ''))) === 'manager'
            || str_contains(strtolower((string) ($employee->role ?? '')), 'manager');
    }

    /**
     * A ticket's branch id. tickets.branch_id may hold an id, slug or code; empty means the main branch.
     */
    public function ticketBranchId(?object $ticket): int
    {
        $raw = trim((string) ($ticket->branch_id ?? ''));
        if ($raw === '') {
            return 1;
        }
        if (ctype_digit($raw)) {
            return (int) $raw > 0 ? (int) $raw : 1;
        }

        $id = DB::table('branches')
            ->where('slug', strtolower($raw))
            ->orWhereRaw('LOWER(code) = ?', [strtolower($raw)])
            ->value('id');

        return (int) $id > 0 ? (int) $id : 1;
    }

    /**
     * Limit an employees query to one branch; the main branch also covers employees with no branch.
     */
    protected function whereEmployeeBranch($query, int $branchId)
    {
        return $query->where(function ($q) use ($branchId) {
            $q->where('branch_id', $branchId);
            if ($branchId === 1) {
                $q->orWhereNull('branch_id')->orWhere('branch_id', 0);
            }
        });
    }

    public function resolveDepartmentManagerForTicket($ticket): ?object
    {
        $managers = $this->resolveDepartmentManagersForTicket($ticket);
        return !empty($managers) ? $managers[0] : null;
    }

    protected function unusedOldResolve($ticket): ?object
    {
        $categoryName = '';
        if (!empty($ticket->problem_category_ID)) {
            $categoryName = (string) (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '');
        }
        $catLower = strtolower($categoryName . ' ' . ($ticket->title ?? '') . ' ' . ($ticket->description ?? ''));

        // Check assigned employee's department or ticket department
        $assignedDept = '';
        if (!empty($ticket->assigned_to)) {
            $assignedDept = (string) (DB::table('employees')->where('emp_id', $ticket->assigned_to)->value('department') ?? '');
        }

        $hasPosLevel = true;

        // 1. Direct department match from ticket or assigned employee
        $targetDept = $assignedDept;
        if (empty($targetDept) && !empty($ticket->department_id)) {
            $targetDept = (string) (DB::table('departments')->where('id', $ticket->department_id)->value('name') ?? '');
        }

        if (!empty($targetDept)) {
            $directManager = DB::table('employees')
                ->whereRaw('LOWER(department) = ?', [strtolower(trim($targetDept))])
                ->where(function ($q) use ($hasPosLevel) {
                    if ($hasPosLevel) {
                        $q->whereIn(DB::raw('LOWER(COALESCE(position_level, ""))'), ['manager', 'lead', 'senior'])
                          ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                          ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%lead%']);
                    } else {
                        $q->whereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                          ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%lead%']);
                    }
                })
                ->orderByRaw("CASE 
                    WHEN LOWER(COALESCE(position_level, '')) = 'manager' THEN 1 
                    WHEN LOWER(COALESCE(position_level, '')) = 'lead' THEN 2 
                    WHEN LOWER(COALESCE(position_level, '')) = 'senior' THEN 3 
                    ELSE 4 END")
                ->first();

            if ($directManager) {
                return $directManager;
            }
        }

        $fullContext = strtolower($catLower . ' ' . $assignedDept);

        $isIT = (bool) preg_match('/\b(it|information technology|software|network|system|server|database|computer|login|password|wifi|bug|api)\b/i', $fullContext);
        $isCS = (bool) preg_match('/\b(customer service|customer support|cs|inquiry|billing|account|client)\b/i', $fullContext);
        $isService = (bool) preg_match('/\b(service|biomedical|machine|hardware|device|calibration|repair|equipment|imaging|clinical|maintenance|radiology|facilities)\b/i', $fullContext);

        if ($isIT && !$isCS && !$isService) {
            $deptType = 'it';
        } elseif ($isCS && !$isService && !$isIT) {
            $deptType = 'cs';
        } else {
            $deptType = $isIT ? 'it' : 'service';
        }

        if (!empty($assignedDept)) {
            $adLower = strtolower($assignedDept);
            if (str_contains($adLower, 'customer')) {
                $deptType = 'cs';
            } elseif (str_contains($adLower, 'it') || str_contains($adLower, 'network')) {
                $deptType = 'it';
            } elseif (str_contains($adLower, 'service') || str_contains($adLower, 'biomedical') || str_contains($adLower, 'radiology') || str_contains($adLower, 'facilities')) {
                $deptType = 'service';
            }
        }

        // Search employees table for manager (do NOT require is_active since is_active is an online presence flag)
        $query = DB::table('employees')
            ->where(function ($q) use ($hasPosLevel) {
                if ($hasPosLevel) {
                    $q->whereRaw('LOWER(COALESCE(position_level, "")) = ?', ['manager'])
                      ->orWhereRaw('LOWER(COALESCE(position_level, "")) = ?', ['lead'])
                      ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%']);
                } else {
                    $q->whereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%'])
                      ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%lead%']);
                }
            });

        if ($deptType === 'it') {
            $query->where(function ($q) {
                $q->whereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%it%'])
                  ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%network%'])
                  ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%it%']);
            });
        } elseif ($deptType === 'cs') {
            $query->where(function ($q) {
                $q->whereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%customer%'])
                  ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%customer%']);
            });
        } else {
            // Service: must NOT match customer service
            $query->where(function ($q) {
                $q->where(function ($sq) {
                    $sq->whereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%service%'])
                       ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%biomedical%'])
                       ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%radiology%'])
                       ->orWhereRaw('LOWER(COALESCE(department, "")) LIKE ?', ['%facilities%']);
                })->whereRaw('LOWER(COALESCE(department, "")) NOT LIKE ?', ['%customer%'])
                  ->whereRaw('LOWER(COALESCE(role, "")) NOT LIKE ?', ['%customer%']);
            });
        }

        if ($hasPosLevel) {
            $query->orderByRaw("CASE WHEN LOWER(COALESCE(position_level, '')) = 'manager' THEN 1 WHEN LOWER(COALESCE(position_level, '')) = 'lead' THEN 2 ELSE 3 END");
        }

        $manager = $query->first();

        if ($manager) {
            return $manager;
        }

        // Fallback to Configuration Service
        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $res = \Illuminate\Support\Facades\Http::timeout(2)->get("{$configUrl}/api/ticket-configurations/department_managers");
            if ($res->successful()) {
                $val = $res->json('value') ?? $res->json();
                if (!empty($val[$deptType]['id'])) {
                    return DB::table('employees')->where('emp_id', $val[$deptType]['id'])->first();
                }
            }
        } catch (\Throwable $e) {}

        // Fallback to designated canonical manager IDs
        $defaultMgrId = match ($deptType) {
            'it' => 1038,       // Michael Scott (IT Support Manager)
            'cs' => 1,          // Ava Santos (Customer Support Manager)
            default => 1028,    // Carlos Mendoza (Service Manager)
        };

        return DB::table('employees')->where('emp_id', $defaultMgrId)->first();
    }
}
