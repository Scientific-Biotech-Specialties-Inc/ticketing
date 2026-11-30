<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;

/**
 * Branch scope for assignments made by a branch admin (role admin). A branch admin works only their
 * own branch: the ticket must belong to it, and every assignee must work in it. Superadmins are not
 * limited here. Employees with no branch, and tickets with none, count as the main branch (id 1).
 */
class BranchAdminAssignmentScope
{
    /**
     * Error message when a branch admin assigns outside their branch, else null.
     *
     * @param  int[]  $employeeIds
     */
    public function violation($user, object $ticket, array $employeeIds): ?string
    {
        if (strtolower(trim((string) ($user->role ?? ''))) !== 'admin') {
            return null;
        }

        $adminBranch = $this->employeeBranch(DB::table('employees')->where('emp_id', (int) ($user->emp_id ?? 0))->value('branch_id'));
        if ($this->ticketBranch($ticket) !== $adminBranch) {
            return 'This ticket belongs to another branch.';
        }

        $outside = DB::table('employees')
            ->whereIn('emp_id', array_map('intval', $employeeIds))
            ->get(['branch_id'])
            ->contains(fn ($e) => $this->employeeBranch($e->branch_id) !== $adminBranch);

        return $outside ? 'A branch admin can only assign employees of their own branch.' : null;
    }

    private function employeeBranch($branchId): int
    {
        return (int) $branchId > 0 ? (int) $branchId : 1;
    }

    /** The ticket's branch id: stored as an id, or as a branch slug or code. */
    private function ticketBranch(object $ticket): int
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
}
