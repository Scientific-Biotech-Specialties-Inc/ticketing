<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;

/**
 * Limits the staff a CS employee or branch admin can see and pick to their own SBSI branch.
 *
 *   - Head of CS and super admins see staff of every branch.
 *   - Other CS roles and branch admins see only staff of their own branch; with no branch set
 *     they see nobody.
 *   - Any other caller (managers, service, internal calls) is not limited here.
 *
 * Employees carry both employees.branch_id (numeric branch id) and employees.branch (branch
 * name), and older rows may only have one of them, so either one matching counts.
 */
class CsBranchStaffScope
{
    private const UNRESTRICTED_ROLES = ['headofcs', 'headofcustomerservice', 'superadmin'];

    private const CS_ROLES = ['customerservice', 'customersupport', 'cs'];

    private const BRANCH_ADMIN_ROLES = ['admin', 'branchadmin'];

    /** Apply the limit for this caller to an employees query (columns unprefixed or prefixed by $alias). */
    public static function apply($query, ?object $actor, string $alias = ''): void
    {
        if (!self::isLimited($actor)) {
            return;
        }

        $branch = self::actorBranch($actor);
        if ($branch === null) {
            $query->whereRaw('1 = 0');
            return;
        }

        $col = fn (string $name) => $alias !== '' ? "{$alias}.{$name}" : $name;
        $query->where(function ($q) use ($branch, $col) {
            $q->where($col('branch_id'), $branch->id)
                ->orWhereRaw('LOWER(' . $col('branch') . ') = ?', [strtolower((string) $branch->name)]);
        });
    }

    private static function isLimited(?object $actor): bool
    {
        if (!$actor || empty($actor->emp_id)) {
            return false;
        }

        $role = strtolower(str_replace([' ', '_', '-'], '', (string) ($actor->role ?? '')));

        return (in_array($role, self::CS_ROLES, true) || in_array($role, self::BRANCH_ADMIN_ROLES, true))
            && !in_array($role, self::UNRESTRICTED_ROLES, true);
    }

    /**
     * The caller's branch row, from the token user or else the directory row; null when none is set.
     * The branch name is tried first: login refreshes employees.branch from the auth profile, while
     * employees.branch_id can be stale (e.g. still 1 = Main Branch for a Makati admin).
     */
    private static function actorBranch(object $actor): ?object
    {
        $row = DB::table('employees')->where('emp_id', (int) $actor->emp_id)->first(['branch_id', 'branch']);
        $candidates = [$actor->branch ?? null, $row->branch ?? null, $actor->branch_id ?? null, $row->branch_id ?? null];

        foreach ($candidates as $value) {
            if ($value === null || $value === '') {
                continue;
            }
            $raw = trim((string) $value);
            $branch = DB::table('branches')
                ->where('id', ctype_digit($raw) ? (int) $raw : -1)
                ->orWhere('slug', strtolower($raw))
                ->orWhereRaw('LOWER(name) = ?', [strtolower($raw)])
                ->first(['id', 'name']);
            if ($branch) {
                return $branch;
            }
        }

        return null;
    }
}
