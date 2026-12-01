<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;

/**
 * Which branch's tickets a viewer may see in the CS queue.
 *
 * A ticket belongs to the SBSI branch of its equipment (see TicketBranchResolver), so CS staff
 * only work the tickets of their own branch:
 *   - Head of CS and super admins see every branch.
 *   - Other CS roles see only their own branch; with no branch set they see nothing.
 *   - Any other role (managers, service, messaging views) is not limited here.
 */
class CsBranchScope
{
    /** No branch limit. */
    public const ALL = null;

    /** Sentinel for a CS viewer with no branch: matches no ticket. */
    public const NONE = '__none__';

    private const UNRESTRICTED_ROLES = ['headofcs', 'headofcustomerservice', 'superadmin'];

    private const CS_ROLES = ['customerservice', 'customersupport', 'cs'];

    public function __construct(private readonly TicketBranchResolver $branches)
    {
    }

    /** The branch slug to limit to, self::ALL for no limit, or self::NONE for an empty queue. */
    public function forViewer($user): ?string
    {
        if (!$user || empty($user->emp_id)) {
            return self::ALL;
        }

        $role = strtolower(str_replace([' ', '_', '-'], '', (string) ($user->role ?? '')));
        if (in_array($role, self::UNRESTRICTED_ROLES, true) || !in_array($role, self::CS_ROLES, true)) {
            return self::ALL;
        }

        return $this->branches->toSlug($user->branch_id ?? null)
            ?? $this->branches->toSlug($user->branch ?? null)
            ?? $this->branches->toSlug($this->employeeBranch((int) $user->emp_id))
            ?? self::NONE;
    }

    /**
     * Limit a tickets query (aliased "t") to a branch. tickets.branch_id holds the slug, though
     * older rows may hold the numeric branch id or code, so all three are matched.
     */
    public function apply($query, ?string $scope): void
    {
        if ($scope === self::ALL) {
            return;
        }

        if ($scope === self::NONE) {
            $query->whereRaw('1 = 0');
            return;
        }

        $branch = DB::table('branches')->where('slug', $scope)->first(['id', 'slug', 'code']);
        $keys = array_values(array_filter([
            $scope,
            $branch ? (string) $branch->id : null,
            $branch->code ?? null,
        ], fn ($v) => $v !== null && $v !== ''));

        $query->whereIn('t.branch_id', $keys);
    }

    /** The authenticated user object may not carry the branch, so fall back to the directory row. */
    private function employeeBranch(int $empId)
    {
        $row = DB::table('employees')->where('emp_id', $empId)->first();

        return $row->branch_id ?? $row->branch ?? null;
    }
}
