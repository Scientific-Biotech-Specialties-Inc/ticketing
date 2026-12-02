<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * The single "who is on leave today" rule.
 *
 * An employee is on leave when they have an approved employee_leave_requests row whose start_date
 * and end_date cover today in the business timezone (the business hours config, falling back to
 * Asia/Manila). Every lookup reads the table at call time and nothing is cached, so the answer
 * flips correctly at midnight in the business timezone.
 *
 * Kept free of other service dependencies so the manager resolver, the leave service and the
 * assignment guards can all use it without a constructor cycle.
 */
class ActiveLeaveLookup
{
    public const TABLE = 'employee_leave_requests';

    public function today(): string
    {
        try {
            $config = app(BusinessHoursCalculator::class)->config();
            $tz = (string) ($config['timezone'] ?? 'Asia/Manila');

            return Carbon::now($tz ?: 'Asia/Manila')->toDateString();
        } catch (\Throwable $e) {
            return Carbon::now('Asia/Manila')->toDateString();
        }
    }

    /**
     * Active approved leaves keyed by emp_id. Safe when the table does not exist yet.
     *
     * @param  int[]  $empIds  empty means every employee
     * @return array<int, array{id:int, leave_type:string, start_date:string, end_date:string, reason:?string}>
     */
    public function activeLeavesByEmpIds(array $empIds = [], ?string $onDate = null): array
    {
        try {
            if (!$this->tableExists()) {
                return [];
            }

            $today = $onDate ?: $this->today();
            $query = DB::table(self::TABLE)
                ->where('status', 'approved')
                ->where('start_date', '<=', $today)
                ->where('end_date', '>=', $today)
                ->orderBy('id');

            if (!empty($empIds)) {
                $query->whereIn('emp_id', array_map('intval', $empIds));
            }

            $map = [];
            foreach ($query->get() as $leave) {
                $map[(int) $leave->emp_id] = [
                    'id' => (int) $leave->id,
                    'leave_type' => (string) $leave->leave_type,
                    'start_date' => Carbon::parse($leave->start_date)->toDateString(),
                    'end_date' => Carbon::parse($leave->end_date)->toDateString(),
                    'reason' => $leave->reason,
                ];
            }

            return $map;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * The subset of $empIds that is on leave today.
     *
     * @param  int[]  $empIds
     * @return int[]
     */
    public function onLeaveIds(array $empIds): array
    {
        if (empty($empIds)) {
            return [];
        }

        return array_map('intval', array_keys($this->activeLeavesByEmpIds($empIds)));
    }

    public function isOnLeave(int $empId): bool
    {
        return $this->onLeaveIds([$empId]) !== [];
    }

    /**
     * Leave out employees on leave today from an employees query.
     *
     * @param  \Illuminate\Database\Query\Builder  $query
     */
    public function excludeOnLeave($query, string $column = 'emp_id')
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

    /**
     * The 422 EMPLOYEE_ON_LEAVE refusal for the first of $empIds who is on leave today, or null.
     * A leave that starts in the future never blocks an assignment.
     *
     * @param  int[]  $empIds
     */
    public function assignmentRefusal(array $empIds): ?array
    {
        $empIds = array_values(array_unique(array_map('intval', $empIds)));
        if (empty($empIds)) {
            return null;
        }

        $leaves = $this->activeLeavesByEmpIds($empIds);
        foreach ($empIds as $empId) {
            if (!isset($leaves[$empId])) {
                continue;
            }

            $leave = $leaves[$empId];
            $name = trim((string) DB::table('employees')->where('emp_id', $empId)
                ->selectRaw("TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) as name")
                ->value('name')) ?: "Employee #{$empId}";
            $range = Carbon::parse($leave['start_date'])->format('M d, Y') . ' to ' . Carbon::parse($leave['end_date'])->format('M d, Y');

            return [
                'status' => 422,
                'data' => [
                    'message' => "{$name} is on leave from {$range} and cannot be given new work.",
                    'code' => 'EMPLOYEE_ON_LEAVE',
                    'employee_id' => $empId,
                    'leave' => ['start_date' => $leave['start_date'], 'end_date' => $leave['end_date']],
                ],
            ];
        }

        return null;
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
