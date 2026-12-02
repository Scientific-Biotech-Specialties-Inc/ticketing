<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Who is on approved leave today, read only.
 *
 * employee-service owns employee_leave_requests; ticket-service only reads it (an approved read
 * only exception in the shared database, enforced by a guard test). The rule matches
 * employee-service: an approved row whose start_date and end_date cover today in the business
 * timezone (business hours config, falling back to Asia/Manila). Nothing is cached, so the answer
 * flips correctly at midnight in the business timezone.
 */
class ActiveLeaveLookup
{
    public const TABLE = 'employee_leave_requests';

    public function today(): string
    {
        try {
            $tz = (string) (TicketConfigurationService::getBusinessHoursConfig()['timezone'] ?? 'Asia/Manila');

            return Carbon::now($tz ?: 'Asia/Manila')->toDateString();
        } catch (\Throwable $e) {
            return Carbon::now('Asia/Manila')->toDateString();
        }
    }

    /**
     * The subset of $empIds on leave today.
     *
     * @param  int[]  $empIds
     * @return int[]
     */
    public function onLeaveIds(array $empIds): array
    {
        $empIds = array_values(array_unique(array_filter(array_map('intval', $empIds))));
        if (empty($empIds) || !$this->tableExists()) {
            return [];
        }

        $today = $this->today();

        try {
            return DB::table(self::TABLE)
                ->whereIn('emp_id', $empIds)
                ->where('status', 'approved')
                ->where('start_date', '<=', $today)
                ->where('end_date', '>=', $today)
                ->distinct()
                ->pluck('emp_id')
                ->map(fn ($id) => (int) $id)
                ->values()
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * The EMPLOYEE_ON_LEAVE refusal body (sent with 422) when the employee is on leave today, else
     * null. Same wording as employee-service; a leave that starts later never blocks.
     */
    public function assignmentRefusal(int $empId): ?array
    {
        if ($empId <= 0 || !$this->tableExists()) {
            return null;
        }

        $today = $this->today();
        try {
            $leave = DB::table(self::TABLE)
                ->where('emp_id', $empId)
                ->where('status', 'approved')
                ->where('start_date', '<=', $today)
                ->where('end_date', '>=', $today)
                ->orderBy('id')
                ->first(['start_date', 'end_date']);
        } catch (\Throwable $e) {
            return null;
        }
        if (!$leave) {
            return null;
        }

        $name = trim((string) DB::table('employees')->where('emp_id', $empId)
            ->selectRaw("TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) as name")
            ->value('name')) ?: "Employee #{$empId}";
        $start = Carbon::parse($leave->start_date);
        $end = Carbon::parse($leave->end_date);

        return [
            'message' => "{$name} is on leave from {$start->format('M d, Y')} to {$end->format('M d, Y')} and cannot be given new work.",
            'code' => 'EMPLOYEE_ON_LEAVE',
            'employee_id' => $empId,
            'leave' => ['start_date' => $start->toDateString(), 'end_date' => $end->toDateString()],
        ];
    }

    /**
     * $empIds without anyone on leave today, order kept.
     *
     * @param  int[]  $empIds
     * @return int[]
     */
    public function withoutOnLeave(array $empIds): array
    {
        $empIds = array_values(array_map('intval', $empIds));
        $away = $this->onLeaveIds($empIds);

        return empty($away) ? $empIds : array_values(array_filter($empIds, fn ($id) => !in_array($id, $away, true)));
    }

    /**
     * Leave out employees on leave today from an employees query.
     *
     * @param  \Illuminate\Database\Query\Builder  $query
     */
    public function excludeOnLeave($query, string $column = 'employees.emp_id')
    {
        if (!$this->tableExists()) {
            return $query;
        }

        $today = $this->today();

        return $query->whereNotExists(function ($sub) use ($column, $today) {
            $sub->selectRaw('1')
                ->from(self::TABLE . ' as elr_active')
                ->whereColumn('elr_active.emp_id', $column)
                ->where('elr_active.status', 'approved')
                ->where('elr_active.start_date', '<=', $today)
                ->where('elr_active.end_date', '>=', $today);
        });
    }

    private function tableExists(): bool
    {
        try {
            return Schema::hasTable(self::TABLE);
        } catch (\Throwable $e) {
            return false;
        }
    }
}
