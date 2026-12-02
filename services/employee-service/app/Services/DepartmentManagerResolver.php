<?php

namespace App\Services;

use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Ticketing\Auth\Access\TicketingAccess;

/**
 * Spec 0051: the one rule for "who manages a department", shared by department routing and
 * the manager assignment scope.
 *
 * Employees link to departments by name (employees.department is free text). A manager is an
 * active employee whose department matches the department name (case and space insensitive) and
 * whose position_level is manager, or whose role or technical_role mentions manager.
 * Admins and superadmins are never counted as department managers.
 */
class DepartmentManagerResolver
{
    private const ADMIN_ROLES = ['admin', 'superadmin', 'super admin'];

    /**
     * True when the employees row is a manager by the shared rule (department not checked).
     */
    public function isManager(object $employee): bool
    {
        $role = strtolower(trim((string) ($employee->role ?? '')));
        if (in_array($role, self::ADMIN_ROLES, true)) {
            return false;
        }

        return strtolower(trim((string) ($employee->position_level ?? ''))) === 'manager'
            || str_contains($role, 'manager')
            || str_contains(strtolower((string) ($employee->technical_role ?? '')), 'manager');
    }

    /**
     * Available managers of the department, lowest emp_id first. With a branch id, only the
     * department's managers in that branch (a ticket is routed inside its own branch).
     *
     * Managers on approved leave today are left out, so routing, leave approval notices and the
     * approver tier never wait on someone who is away. Pass $includeOnLeave to count them anyway.
     */
    public function managersFor(object $department, ?int $branchId = null, bool $includeOnLeave = false): Collection
    {
        return $this->withoutOnLeave($this->inBranch($this->managerQuery((string) $department->name), $branchId), $includeOnLeave)
            ->orderBy('emp_id')
            ->get(['emp_id', 'first_name', 'last_name', 'email', 'department', 'role', 'position_level', 'technical_role']);
    }

    /**
     * The branch id a ticket belongs to. tickets.branch_id holds the branch slug (older rows the
     * numeric id or code); a ticket with no branch belongs to the main branch (id 1).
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

    private function withoutOnLeave($query, bool $includeOnLeave)
    {
        return $includeOnLeave ? $query : app(ActiveLeaveLookup::class)->excludeOnLeave($query, 'employees.emp_id');
    }

    /** Limit an employees query to one branch; the main branch also covers employees with no branch. */
    private function inBranch($query, ?int $branchId)
    {
        if ($branchId === null) {
            return $query;
        }

        return $query->where(function ($q) use ($branchId) {
            $q->where('branch_id', $branchId);
            if ($branchId === 1) {
                $q->orWhereNull('branch_id')->orWhere('branch_id', 0);
            }
        });
    }

    /**
     * Manager counts for several departments at once, keyed by normalized department name.
     * Managers on leave today are left out unless $includeOnLeave is set.
     *
     * @param  string[]  $names
     * @return array<string, int>
     */
    public function managerCounts(array $names, ?int $branchId = null, bool $includeOnLeave = false): array
    {
        $normalized = array_values(array_unique(array_map(fn ($n) => $this->normalize($n), $names)));
        if (empty($normalized)) {
            return [];
        }

        $placeholders = implode(',', array_fill(0, count($normalized), '?'));

        return $this->withoutOnLeave($this->inBranch($this->managerFilter(DB::table('employees')), $branchId), $includeOnLeave)
            ->whereRaw("LOWER(TRIM(COALESCE(department, ''))) IN ({$placeholders})", $normalized)
            ->selectRaw("LOWER(TRIM(department)) as dept, COUNT(*) as total")
            ->groupByRaw('LOWER(TRIM(department))')
            ->pluck('total', 'dept')
            ->map(fn ($n) => (int) $n)
            ->all();
    }

    /**
     * The employees row for the authenticated user. Identity always comes from the verified
     * token user (spec 0034), never from a request body field.
     */
    public function employeeForUser($user): ?object
    {
        if (!$user || $user instanceof \App\Models\Client) {
            return null;
        }

        $columns = ['emp_id', 'first_name', 'last_name', 'email', 'department', 'role', 'position_level', 'technical_role', 'is_active'];

        $empId = $user->emp_id ?? null;
        if ($empId) {
            $row = DB::table('employees')->where('emp_id', (int) $empId)->first($columns);
            if ($row) {
                return $row;
            }
        }

        $email = strtolower(trim((string) ($user->email ?? '')));

        return $email === ''
            ? null
            : DB::table('employees')->whereRaw('LOWER(email) = ?', [$email])->first($columns);
    }

    /**
     * The departments row the employee manages, when they are an active manager of a department.
     * With $routableOnly, the department must also be active and switched on in Ticketing Access.
     */
    public function managedDepartment(?object $employee, bool $routableOnly = false): ?object
    {
        if (!$employee || !(bool) ($employee->is_active ?? true) || !$this->isManager($employee)) {
            return null;
        }

        $name = $this->normalize((string) ($employee->department ?? ''));
        if ($name === '') {
            return null;
        }

        if ($routableOnly && !TicketingAccess::isDepartmentEnabled($name)) {
            return null;
        }

        return DB::table('departments')
            ->whereRaw('LOWER(TRIM(name)) = ?', [$name])
            ->when($routableOnly, fn ($q) => $q->where('is_active', true))
            ->first();
    }

    public function normalize(string $name): string
    {
        return strtolower(trim($name));
    }

    private function managerQuery(string $departmentName)
    {
        return $this->managerFilter(DB::table('employees'))
            ->whereRaw("LOWER(TRIM(COALESCE(department, ''))) = ?", [$this->normalize($departmentName)]);
    }

    private function managerFilter($query)
    {
        return $query
            ->where('is_active', 1)
            ->whereRaw("LOWER(TRIM(COALESCE(role, ''))) NOT IN (?, ?, ?)", self::ADMIN_ROLES)
            ->where(function ($q) {
                $q->whereRaw("LOWER(TRIM(COALESCE(position_level, ''))) = 'manager'")
                    ->orWhereRaw("LOWER(COALESCE(role, '')) LIKE '%manager%'")
                    ->orWhereRaw("LOWER(COALESCE(technical_role, '')) LIKE '%manager%'");
            });
    }
}
