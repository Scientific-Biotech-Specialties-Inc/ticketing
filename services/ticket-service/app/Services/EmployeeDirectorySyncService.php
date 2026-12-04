<?php

namespace App\Services;

use App\Http\Middleware\VerifyEmployeeJwt;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * The single employee directory sync from the central auth module into ticket-service `employees` (spec 0031 AC-13).
 *
 * Runs from the scheduler every minute (`employees:sync-directory`). Request paths must not call the auth
 * module synchronously; the only request path callers left (assignable and eligible employee lookups)
 * go through sync() and are throttled by the same 60 s lock.
 */
class EmployeeDirectorySyncService
{
    public const LOCK_KEY = 'employees_synced_lock';

    /** Demo seeder accounts that must not stay active once real synced employees exist. */
    private const SEEDER_EMAILS = [
        'cs@gmail.com',
        'headofcs@gmail.com',
        'employee@gmail.com',
        'tech1@example.com',
        'slosinada@gmail.com',
    ];

    /** Roles requested from the auth module; Admin accounts are not part of this list. */
    private const SYNCED_ROLES = 'Engineer,Manager,Employee,Supervisor';

    /** Roles that are not synced, requested only so that staff who hold them are not taken for leavers. */
    private const OTHER_ROLES = 'Sales,Finance,CEO,Accountant,Admin,Branch Admin,IT Admin,Super Admin';

    /** Emails the previous successful sync found under the synced roles. */
    public const LAST_SEEN_KEY = 'employee_directory:last_seen_emails';

    /**
     * Sync unless another sync ran in the last 60 s. Pass $force to ignore the lock (the scheduled command does).
     *
     * @return array{status: string, synced: int, deactivated: int}
     */
    public function sync(bool $force = false): array
    {
        if (!$force && Cache::has(self::LOCK_KEY)) {
            return ['status' => 'skipped', 'synced' => 0, 'deactivated' => 0];
        }
        Cache::put(self::LOCK_KEY, true, 60);

        $this->deactivateSeederAccounts();

        if (app()->environment('testing') && !$force) {
            return ['status' => 'skipped', 'synced' => 0, 'deactivated' => 0];
        }

        try {
            [$authUrl, $secret] = self::resolveAuthEndpoint(
                env('AUTH_SERVICE_INTERNAL_URL'),
                env('CMS_INTERNAL_SECRET'),
                env('AUTH_SERVICE_URL'),
                env('INTERNAL_SERVICE_SECRET')
            );

            $resp = Http::timeout(5)
                ->withHeaders(['X-Internal-Secret' => $secret])
                ->get("{$authUrl}/api/internal/users-by-roles", ['roles' => self::SYNCED_ROLES . ',' . self::OTHER_ROLES]);

            if (!$resp->successful()) {
                Log::warning('EmployeeDirectorySyncService: auth module answered HTTP ' . $resp->status());
                return ['status' => 'failed', 'synced' => 0, 'deactivated' => 0];
            }

            $authUsers = $resp->json('data') ?? [];
            if (empty($authUsers)) {
                return ['status' => 'empty', 'synced' => 0, 'deactivated' => 0];
            }

            $syncedRoles = explode(',', strtolower(self::SYNCED_ROLES));
            $presentEmails = [];
            $authEmails = [];
            foreach ($authUsers as $u) {
                $email = strtolower(trim((string) ($u['email'] ?? '')));
                if ($email === '') {
                    continue;
                }
                $presentEmails[] = $email;
                if (!in_array(strtolower(trim((string) ($u['role'] ?? ''))), $syncedRoles, true)) {
                    continue;
                }
                $authEmails[] = $email;
                $this->upsertEmployee($email, $u);
            }

            // Only staff an earlier sync found, and who are now gone from the auth directory, have left.
            // Absence alone proves nothing: it is also how a role this sync does not know looks.
            $leavers = array_values(array_diff((array) Cache::get(self::LAST_SEEN_KEY, []), $presentEmails));
            $deactivated = $leavers === [] ? 0 : DB::table('employees')
                ->whereIn(DB::raw('LOWER(email)'), $leavers)
                ->whereRaw("LOWER(COALESCE(position_level, '')) <> 'admin'")
                ->whereRaw("LOWER(COALESCE(role, '')) NOT IN ('admin', 'superadmin', 'super admin', 'it admin')")
                ->where('is_active', 1)
                ->update(['is_active' => 0]);
            Cache::forever(self::LAST_SEEN_KEY, $authEmails);

            Cache::forget('department_managers:cache');

            return ['status' => 'ok', 'synced' => count($authEmails), 'deactivated' => $deactivated];
        } catch (\Throwable $e) {
            Log::warning('EmployeeDirectorySyncService: sync failed: ' . $e->getMessage());
            return ['status' => 'failed', 'synced' => 0, 'deactivated' => 0];
        }
    }

    /**
     * Where the auth module answers, and the secret it expects there. Hosts without the internal
     * address (Azure) use the public one that login verification already uses, with its own secret.
     *
     * @return array{0: string, 1: string}
     */
    public static function resolveAuthEndpoint(?string $internalUrl, ?string $internalSecret, ?string $publicUrl, ?string $publicSecret): array
    {
        $default = 'http://auth-service:8000';
        $publicUrl = rtrim((string) $publicUrl, '/');
        if (!$internalUrl && $publicSecret && $publicUrl !== '' && $publicUrl !== $default) {
            return [$publicUrl, $publicSecret];
        }

        return [
            rtrim($internalUrl ?: $default, '/'),
            $internalSecret ?: 'cms-internal-secret-key-2026',
        ];
    }

    /**
     * Map an auth role and department to ticket-service position_level, role and technical_role.
     *
     * @return array{position_level: string, role: string, technical_role: string}
     */
    public static function mapRole(string $roleName, string $dept): array
    {
        $isAdmin = stripos($roleName, 'admin') !== false;
        $isManager = stripos($roleName, 'manager') !== false;
        $isSupervisor = stripos($roleName, 'supervisor') !== false;
        $isEngineer = stripos($roleName, 'engineer') !== false || $isSupervisor;

        // Service and IT are the only departments that work tickets. Everyone else (Sales &
        // Marketing, Finance, HR, Operations, RA/QA, Executive, Admin support) raises internal
        // tickets but never handles one, so they must not be labelled service staff: that mislabelled
        // them in the directory, in audit logs and in role-grouped reports, and upsertEmployee()
        // rewrites `role` on every sync, so it could never be corrected by hand.
        $handlesTickets = strcasecmp($dept, 'Service') === 0 || strcasecmp($dept, 'IT') === 0;
        $isCustomerService = strcasecmp($dept, 'Customer Service') === 0;

        if ($isAdmin) {
            return ['position_level' => 'Admin', 'role' => 'admin', 'technical_role' => $roleName];
        }

        if ($isManager) {
            if ($isCustomerService) {
                $managerRole = 'customer service';
            } else {
                $managerRole = $handlesTickets ? 'service' : 'employee';
            }

            return [
                'position_level' => 'Manager',
                'role' => $managerRole,
                'technical_role' => $dept . ' Manager',
            ];
        }

        if ($isEngineer || $handlesTickets || $isCustomerService) {
            if ($handlesTickets) {
                // Unchanged: engineers, supervisors and plain staff in Service / IT keep the
                // Engineer standing and service role their dashboards and the escalation ladder
                // are built around. Service staff were already levelled Engineer here; IT staff who
                // are not engineers stay at Employee level, as before.
                return [
                    'position_level' => ($isEngineer || strcasecmp($dept, 'Service') === 0) ? 'Engineer' : 'Employee',
                    'role' => 'service',
                    'technical_role' => ($isEngineer || strcasecmp($dept, 'Service') === 0) ? 'Engineer' : 'Employee',
                ];
            }

            if ($isCustomerService) {
                return ['position_level' => 'Employee', 'role' => 'customer service', 'technical_role' => 'Employee'];
            }

            // A supervisor or engineer in a unit that does not work tickets. They keep their
            // standing without the service role; 'Supervisor' is a level no assignment or
            // escalation lookup compares against, because both filter on department first.
            return $isSupervisor
                ? ['position_level' => 'Supervisor', 'role' => 'employee', 'technical_role' => $dept . ' Supervisor']
                : ['position_level' => 'Employee', 'role' => 'employee', 'technical_role' => 'Employee'];
        }

        return ['position_level' => 'Employee', 'role' => 'employee', 'technical_role' => 'Employee'];
    }

    protected function upsertEmployee(string $email, array $u): void
    {
        $dept = trim((string) ($u['department'] ?? 'Service'));
        $roleName = trim((string) ($u['role'] ?? 'Employee'));
        $mapped = self::mapRole($roleName, $dept);

        $firstName = trim((string) ($u['first_name'] ?? ''));
        $lastName = trim((string) ($u['last_name'] ?? ''));

        $existing = DB::table('employees')->whereRaw('LOWER(email) = ?', [$email])->first();
        [$branchId, $branchName] = $this->resolveBranch($u, $existing);

        $payload = [
            'department' => $dept,
            'position_level' => $mapped['position_level'],
            'role' => $mapped['role'],
            'technical_role' => $mapped['technical_role'],
            'branch' => $branchName,
            'branch_id' => $branchId,
            'is_active' => (int) ($u['is_active'] ?? 1),
            'last_synced_at' => now(),
        ];

        if ($existing) {
            $payload['first_name'] = $firstName !== '' ? $firstName : $existing->first_name;
            $payload['last_name'] = $lastName !== '' ? $lastName : $existing->last_name;
            DB::table('employees')->where('emp_id', $existing->emp_id)->update($payload);
            // Spec 0045 (AC-14): a move to a department that does not handle tickets clears the designation.
            \Ticketing\Auth\Access\TicketingAccess::handleDepartmentChange($existing, $dept, 'ticket-service sync');
            return;
        }

        // Spec 0045 (AC-9): new staff arrive with is_ticketing_employee false (column default).
        $newId = (isset($u['id']) && (int) $u['id'] > 0 && !DB::table('employees')->where('emp_id', (int) $u['id'])->exists())
            ? (int) $u['id']
            : ((int) DB::table('employees')->max('emp_id') + 1);

        DB::table('employees')->insert(array_merge($payload, [
            'emp_id' => $newId,
            'email' => $email,
            'phone_number' => $u['phone'] ?? null,
            'password_hash' => '',
            'first_name' => $firstName !== '' ? $firstName : 'Staff',
            'last_name' => $lastName,
            'password_change_at' => now(),
        ]));
    }

    /**
     * Maps the Auth Module branch to the local branch by name (Auth and local ids are numbered
     * independently). For an unknown or missing name, existing staff keep their branch; new staff, and
     * staff saved under the "Main Branch" placeholder, get the default branch.
     *
     * @return array{0: int, 1: string}
     */
    protected function resolveBranch(array $u, ?object $existing = null): array
    {
        $branchName = trim((string) ($u['branch'] ?? ($u['branch_details']['name'] ?? '')));
        if ($branchName !== '') {
            $local = DB::table('branches')->whereRaw('LOWER(name) = ?', [strtolower($branchName)])->first(['id', 'name']);
            if ($local) {
                return [(int) $local->id, $local->name];
            }
        }

        if ($existing && !empty($existing->branch_id) && !VerifyEmployeeJwt::isPlaceholderBranch($existing->branch)) {
            // The saved id can be outdated (an old default) while the saved name is right, so the name wins.
            $named = DB::table('branches')->whereRaw('LOWER(name) = ?', [strtolower(trim((string) $existing->branch))])->first(['id', 'name']);
            if ($named) {
                return [(int) $named->id, $named->name];
            }

            return [(int) $existing->branch_id, (string) $existing->branch];
        }

        [$defaultName, $defaultId] = VerifyEmployeeJwt::defaultBranch();

        return [$defaultId, $defaultName];
    }

    /**
     * Once real synced employees exist, demo seeder accounts that were never synced are deactivated.
     */
    protected function deactivateSeederAccounts(): void
    {
        try {
            if (DB::table('employees')->whereNotNull('last_synced_at')->exists()) {
                DB::table('employees')
                    ->whereNull('last_synced_at')
                    ->whereIn(DB::raw('LOWER(email)'), self::SEEDER_EMAILS)
                    ->update(['is_active' => false]);
            }
        } catch (\Throwable $e) {
            Log::info('EmployeeDirectorySyncService: seeder deactivation skipped: ' . $e->getMessage());
        }
    }
}
