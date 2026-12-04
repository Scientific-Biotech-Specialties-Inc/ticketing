<?php

namespace App\Http\Controllers;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class EmployeeDirectoryController extends Controller
{
    /**
     * Automatically synchronize employees from Auth Module if not synced recently (every 60s).
     */
    public static function autoSyncWithAuthModule(): void
    {
        if (\Illuminate\Support\Facades\Cache::has('employees_synced_lock')) {
            return;
        }

        \Illuminate\Support\Facades\Cache::put('employees_synced_lock', true, 60);

        try {
            $authUrl = env('AUTH_SERVICE_INTERNAL_URL', 'http://auth-service:8000');
            $secret = env('CMS_INTERNAL_SECRET', 'cms-internal-secret-key-2026');

            $resp = \Illuminate\Support\Facades\Http::timeout(3)
                ->withHeaders(['X-Internal-Secret' => $secret])
                ->get("{$authUrl}/api/internal/users-by-roles", [
                    // Branch admins are synced too: escalations and branch alerts need their local row
                    // (role admin, scoped to their branch). They are never assignable to tickets.
                    'roles' => 'Engineer,Manager,Employee,Supervisor,Branch Admin',
                ]);

            if (!$resp->successful()) {
                return;
            }

            $authUsers = $resp->json('data') ?? [];
            if (empty($authUsers)) {
                return;
            }

            foreach ($authUsers as $u) {
                $email = strtolower(trim((string) ($u['email'] ?? '')));
                if (empty($email)) continue;

                $dept = trim((string) ($u['department'] ?? 'Service'));
                $roleName = trim((string) ($u['role'] ?? 'Employee'));
                $isManager = (stripos($roleName, 'manager') !== false);
                $isAdmin = (stripos($roleName, 'admin') !== false);
                $isEngineer = (stripos($roleName, 'engineer') !== false || stripos($roleName, 'supervisor') !== false);

                if ($isAdmin) {
                    $posLevel = 'Admin';
                    $role = 'admin';
                    $techRole = $roleName;
                } elseif ($isManager) {
                    $posLevel = 'Manager';
                    $role = ($dept === 'Customer Service') ? 'customer service' : 'service';
                    $techRole = $dept . ' Manager';
                } elseif ($isEngineer || strcasecmp($dept, 'Service') === 0) {
                    $posLevel = 'Engineer';
                    $role = 'service';
                    $techRole = 'Engineer';
                } elseif (strcasecmp($dept, 'IT') === 0) {
                    $posLevel = 'Employee';
                    $role = 'service';
                    $techRole = 'Employee';
                } elseif ($dept === 'Customer Service') {
                    $posLevel = 'Employee';
                    $role = 'customer service';
                    $techRole = 'Employee';
                } else {
                    $posLevel = 'Employee';
                    $role = 'service';
                    $techRole = 'Employee';
                }

                // Map the Auth Module branch to the local branch by name (ids are numbered independently).
                $branch = 'Main Branch';
                $branchId = 1;
                $branchName = trim((string) ($u['branch'] ?? ($u['branch_details']['name'] ?? '')));
                if ($branchName !== '') {
                    try {
                        $localBranch = DB::table('branches')->whereRaw('LOWER(name) = ?', [strtolower($branchName)])->first(['id', 'name']);
                        if ($localBranch) {
                            $branch = $localBranch->name;
                            $branchId = (int) $localBranch->id;
                        }
                    } catch (\Throwable $e) {
                        // branches table unavailable: keep the default branch rather than skip this user
                    }
                }

                $uFirstName = trim((string) ($u['first_name'] ?? ''));
                $uLastName = trim((string) ($u['last_name'] ?? ''));
                if ($uFirstName === '' && !empty($u['name'] ?? $u['full_name'] ?? null)) {
                    $nameParts = preg_split('/\s+/', trim((string) ($u['name'] ?? $u['full_name'])), 2);
                    $uFirstName = $nameParts[0] ?? '';
                    if ($uLastName === '' && isset($nameParts[1])) {
                        $uLastName = $nameParts[1];
                    }
                }

                $existing = DB::table('employees')->where('email', $email)->first();

                if ($existing) {
                    DB::table('employees')->where('emp_id', $existing->emp_id)->update([
                        'first_name' => $uFirstName !== '' ? $uFirstName : $existing->first_name,
                        'last_name' => $uLastName !== '' ? $uLastName : $existing->last_name,
                        'department' => $dept,
                        'position_level' => $posLevel,
                        'role' => $role,
                        'technical_role' => $techRole,
                        'branch' => $branch,
                        'branch_id' => $branchId,
                        'is_active' => (int) ($u['is_active'] ?? 1),
                        'last_synced_at' => now(),
                    ]);
                    // Spec 0045 (AC-14): a move to a department that does not handle tickets clears the designation.
                    \Ticketing\Auth\Access\TicketingAccess::handleDepartmentChange($existing, $dept, 'employee-service sync');
                } else {
                    // Spec 0045 (AC-9): new staff arrive with is_ticketing_employee false (column default).
                    $newId = (isset($u['id']) && (int)$u['id'] > 0) ? (int)$u['id'] : ((int)DB::table('employees')->max('emp_id') + 1);
                    DB::table('employees')->insert([
                        'emp_id' => $newId,
                        'email' => $email,
                        'phone_number' => $u['phone'] ?? null,
                        'password_hash' => '',
                        'first_name' => $uFirstName !== '' ? $uFirstName : (explode('@', $email)[0] ?: 'Staff'),
                        'last_name' => $uLastName,
                        'department' => $dept,
                        'position_level' => $posLevel,
                        'role' => $role,
                        'technical_role' => $techRole,
                        'branch' => $branch,
                        'branch_id' => $branchId,
                        'is_active' => (int) ($u['is_active'] ?? 1),
                        'last_synced_at' => now(),
                        'password_change_at' => now(),
                    ]);
                }
            }

            // Leavers are deactivated by the ticket-service directory sync. This list covers only some
            // roles, so deactivating everyone missing from it would lock out superadmins and others.
        } catch (\Throwable $e) {
            // Silently fallback so normal operation is never disrupted
        }

        // Deactivations and department moves can leave a routed ticket with no manager to act on it.
        try {
            app(\App\Services\DepartmentRoutingService::class)->returnOrphanedRoutes();
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Returning orphaned department routes failed', ['error' => $e->getMessage()]);
        }
    }

    /**
     * Resolve category track (Service, IT, Others) for a ticket (TS110).
     */
    /**
     * Resolve category name for a ticket.
     */
    public static function resolveCategoryName($ticket): string
    {
        if (!$ticket) {
            return '';
        }

        if (!empty($ticket->problem_category_ID)) {
            $name = DB::table('problem_categories')
                ->where('problem_category_ID', $ticket->problem_category_ID)
                ->value('category_name');
            if ($name) {
                return (string) $name;
            }
        }

        if (!empty($ticket->category)) {
            return (string) $ticket->category;
        }

        return '';
    }

    /**
     * Resolve category track (Service, IT, Others) for a ticket (TS110).
     */
    public static function resolveCategoryTrack($ticket): string
    {
        if (!$ticket) {
            return 'service';
        }

        $categoryName = self::resolveCategoryName($ticket);

        $deptName = '';
        if (!empty($ticket->department_id)) {
            $deptName = DB::table('departments')
                ->where('id', $ticket->department_id)
                ->value('name') ?? '';
        }

        // Pull category-track rules from Configuration Service if available (TS110)
        try {
            $configuredTrack = \Illuminate\Support\Facades\Cache::remember('config:track:' . ($ticket->problem_category_ID ?? 0), 60, function () use ($categoryName) {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $res = \Illuminate\Support\Facades\Http::timeout(2)->get("{$configUrl}/api/ticket-configurations/category_track_rules");
                if ($res->successful()) {
                    $rules = $res->json('value') ?? $res->json();
                    if (is_array($rules)) {
                        $key = strtolower(trim($categoryName));
                        return $rules[$key] ?? '';
                    }
                }
                // Cache::remember never stores null, so "no rule" is cached as '' to avoid calling
                // configuration-service on every eligibility request; '' falls through to the
                // keyword rules below exactly like null did.
                return '';
            });
            if ($configuredTrack && in_array(strtolower($configuredTrack), ['service', 'it', 'others'], true)) {
                return strtolower($configuredTrack);
            }
        } catch (\Throwable $e) {}

        $combined = strtolower($categoryName . ' ' . $deptName . ' ' . ($ticket->title ?? '') . ' ' . ($ticket->description ?? ''));

        if (preg_match('/\b(it|information technology|software|network|system|server|database|computer|login|password|wifi|bug|api)\b/i', $combined)) {
            return 'it';
        }

        if (preg_match('/\b(service|biomedical|machine|hardware|device|calibration|repair|equipment|imaging|clinical|maintenance|failure)\b/i', $combined)) {
            return 'service';
        }

        return 'others';
    }

    /**
     * Fetch category escalation rules dynamically from Configuration Service.
     */
    public static function fetchCategoryEscalationRules(): array
    {
        return [
            'service' => [
                'department' => ['Service'],
                'min_position_level' => 'Senior',
                'allowed_roles' => [],
                'allow_cross_branch' => false,
            ],
            'it' => [
                'department' => ['IT'],
                'min_position_level' => 'Senior',
                'allowed_roles' => [],
                'allow_cross_branch' => false,
            ],
        ];
    }

    /**
     * Match a specific escalation rule for a category and track (Service or IT).
     */
    public static function matchCategoryEscalationRule(string $categoryName, string $track): array
    {
        $rules = self::fetchCategoryEscalationRules();
        $catLower = strtolower(trim($categoryName));

        if ($track === 'service' || str_contains($catLower, 'service') || str_contains($catLower, 'machine') || str_contains($catLower, 'hardware') || str_contains($catLower, 'biomedical')) {
            return $rules['service'];
        }

        return $rules['it'];
    }

    public static function positionLevelRank(?string $level): int
    {
        $l = strtolower(trim((string) $level));
        return match ($l) {
            'manager' => 5,
            'lead' => 4,
            'senior' => 3,
            'mid' => 2,
            'junior' => 1,
            default => 1,
        };
    }

    /**
     * Fetch designated department managers for Service, IT, and Customer Service.
     */
    public static function fetchDepartmentManagers(): array
    {
        return \Illuminate\Support\Facades\Cache::remember('department_managers:cache', 60, function () {
            // Strictly fetch active managers from the database for Service and IT (preferring synced auth accounts)
            $managerEmps = DB::table('employees')
                ->where(function ($q) {
                    $q->whereRaw('LOWER(COALESCE(position_level, "")) = ?', ['manager'])
                      ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%']);
                })
                ->where('is_active', 1)
                ->orderByDesc('last_synced_at')
                ->orderByDesc('emp_id')
                ->select(
                    'emp_id as id',
                    DB::raw("CONCAT(first_name, ' ', last_name) as name"),
                    'email',
                    'phone_number',
                    'role',
                    'department',
                    'position_level',
                    'technical_role',
                    'branch'
                )
                ->get();

            $serviceMgr = null;
            $itMgr = null;
            $csMgr = null;

            foreach ($managerEmps as $m) {
                $deptLower = strtolower(trim((string) $m->department));

                if (!$serviceMgr && $deptLower === 'service') {
                    $serviceMgr = [
                        'id' => (int) $m->id,
                        'name' => $m->name,
                        'email' => $m->email,
                        'phone' => $m->phone_number ?? '+63 917 123 4567',
                        'department' => 'Service',
                        'position_level' => 'Manager',
                        'role' => $m->role ?: 'Lead Service Engineer',
                        'technical_role' => $m->technical_role ?: 'Lead Service Engineer',
                        'branch' => $m->branch ?: 'Main Branch',
                    ];
                } elseif (!$itMgr && ($deptLower === 'it' || $deptLower === 'it support')) {
                    $itMgr = [
                        'id' => (int) $m->id,
                        'name' => $m->name,
                        'email' => $m->email,
                        'phone' => $m->phone_number ?? '+63 917 234 5678',
                        'department' => 'IT',
                        'position_level' => 'Manager',
                        'role' => $m->role ?: 'IT Systems Specialist',
                        'technical_role' => $m->technical_role ?: 'IT Systems Specialist',
                        'branch' => $m->branch ?: 'Main Branch',
                    ];
                } elseif (!$csMgr && ($deptLower === 'customer service' || $deptLower === 'cs')) {
                    $csMgr = [
                        'id' => (int) $m->id,
                        'name' => $m->name,
                        'email' => $m->email,
                        'phone' => $m->phone_number ?? '+63 917 345 6789',
                        'department' => 'Customer Service',
                        'position_level' => 'Manager',
                        'role' => $m->role ?: 'Customer Support Manager',
                        'technical_role' => $m->technical_role ?: 'Customer Support Manager',
                        'branch' => $m->branch ?: 'Main Branch',
                    ];
                }
            }

            return [
                'service' => $serviceMgr,
                'it' => $itMgr,
                'cs' => $csMgr,
            ];
        });
    }

    /**
     * Resolve the caller from an optional Bearer token or cookie without rejecting unauthenticated callers.
     */
    public static function resolveOptionalUser(Request $request): ?object
    {
        if ($request->user()) {
            return $request->user();
        }

        $token = null;
        $authHeader = $request->header('Authorization');
        if ($authHeader && str_starts_with($authHeader, 'Bearer ')) {
            $token = substr($authHeader, 7);
        } elseif ($request->cookie('access_token')) {
            $token = $request->cookie('access_token');
        }

        if (!$token) {
            return null;
        }

        try {
            $parts = explode('.', $token);
            if (count($parts) === 3 || (app()->environment('local') && $token === 'frontend-dev-token')) {
                $verify = new \App\Http\Middleware\VerifyEmployeeJwt();
                $verify->handle($request, fn ($req) => null);
                return $request->user();
            }
        } catch (\Throwable $e) {
            // Optional auth check: leave user null when token cannot be verified.
        }

        return null;
    }

    /**
     * True when the authenticated actor is a Customer Service user (not Admin/SuperAdmin or Service/IT manager).
     */
    public static function isCustomerServiceActor(?object $user): bool
    {
        if (!$user || $user instanceof \App\Models\Client) {
            return false;
        }

        $role = strtolower(trim((string) ($user->role ?? '')));
        $dept = strtolower(trim((string) ($user->department ?? '')));

        if (in_array($role, ['admin', 'superadmin', 'super admin', 'it admin', 'administrator', 'system administrator'], true)) {
            return false;
        }

        if (in_array($role, [
            'customer service',
            'customer support',
            'cs',
            'head of cs',
            'head of customer service',
            'cs_manager',
            'cs manager',
            'customer support manager',
        ], true)) {
            return true;
        }

        return in_array($dept, ['customer service', 'customer support'], true)
            && !in_array($dept, ['service', 'it', 'it support'], true);
    }

    /**
     * True when the employee is a department manager or team lead (distinct from senior engineers).
     */
    public static function isTeamLeadOrManager(object $emp): bool
    {
        if (app(\App\Services\DepartmentManagerResolver::class)->isManager($emp)) {
            return true;
        }

        $role = strtolower(trim((string) ($emp->role ?? '')));
        $pos = strtolower(trim((string) ($emp->position_level ?? '')));
        $tech = strtolower(trim((string) ($emp->technical_role ?? '')));

        return $pos === 'lead'
            || str_contains($role, 'team lead')
            || str_contains($role, 'team_lead')
            || str_contains($tech, 'team lead')
            || str_contains($tech, 'team_lead');
    }

    /**
     * Check if an employee qualifies for a category track and branch (TS110).
     */
    public static function checkEligibility($emp, $ticket = null, string $track = 'service', ?array $rule = null, bool $isEscalation = false, bool $excludeTeamLeads = false): array
    {
        $dept = strtolower(trim((string) ($emp->department ?? '')));
        $role = strtolower(trim((string) ($emp->role ?? '')));
        $pos = strtolower(trim((string) ($emp->position_level ?? '')));
        $tech = strtolower(trim((string) ($emp->technical_role ?? '')));

        // Admins, SuperAdmins, Customer Service cannot be assigned to tickets
        if (str_contains($role, 'admin') || str_contains($pos, 'admin') || str_contains($tech, 'admin') ||
            in_array($role, ['customer service', 'customer support', 'cs', 'head of cs', 'head of customer service', 'customer', 'superadmin', 'super admin'], true)) {
            return [
                'eligible' => false,
                'reason' => 'Administrative and Customer Support staff cannot be assigned to tickets.',
            ];
        }

        // Both Service and IT are technical operational departments eligible for tickets
        if (!in_array($dept, ['service', 'it', 'it support'], true)) {
            return [
                'eligible' => false,
                'reason' => "Employee department '{$emp->department}' does not qualify. Required: Service or IT.",
            ];
        }

        // CS should route to the department queue rather than assigning team leads/managers directly.
        if ($excludeTeamLeads && !$isEscalation && self::isTeamLeadOrManager($emp)) {
            return [
                'eligible' => false,
                'reason' => 'Team leads and department managers cannot be assigned directly by Customer Service. Route to their department instead.',
            ];
        }

        // 2. Position level qualification (strictly enforced ONLY on escalation)
        if ($isEscalation) {
            $minLevel = 'Manager';
            $minRank = self::positionLevelRank($minLevel);
            $empRank = self::positionLevelRank($emp->position_level ?? 'Junior');
            if ($empRank < $minRank) {
                $empLevel = $emp->position_level ?: 'Junior';
                return [
                    'eligible' => false,
                    'reason' => "Escalation requires Manager seniority. Current level: '{$empLevel}'.",
                ];
            }
        }

        // 4. Branch scoping (respecting allow_cross_branch)
        $allowCrossBranch = (bool) ($rule['allow_cross_branch'] ?? false);
        if ($ticket && !$allowCrossBranch) {
            $empBranch = $emp->branch ?? null;
            $ticketBranchName = null;

            if (!empty($ticket->branch_id)) {
                $ticketBranchName = DB::table('branches')->where('id', $ticket->branch_id)->value('name');
            }
            if (!$ticketBranchName && !empty($ticket->branch)) {
                $ticketBranchName = $ticket->branch;
            }
            if (!$ticketBranchName) {
                $ticketBranchName = 'Main Branch';
            }

            if ($empBranch && strtolower((string)$empBranch) !== 'all' && strtolower((string)$ticketBranchName) !== 'all') {
                $normEmp = trim(preg_replace('/\b(branch|office)\b/i', '', strtolower((string)$empBranch)));
                $normTicket = trim(preg_replace('/\b(branch|office)\b/i', '', strtolower((string)$ticketBranchName)));

                $matched = ($normEmp === $normTicket)
                    || (strtolower((string)$empBranch) === strtolower((string)$ticketBranchName))
                    || ($normEmp === 'main' || $normTicket === 'main');

                if (!$matched) {
                    return [
                        'eligible' => false,
                        'reason' => "Branch mismatch: employee belongs to {$empBranch}, but ticket is designated for {$ticketBranchName} (cross-branch assignment disabled).",
                    ];
                }
            }
        }

        return [
            'eligible' => true,
            'reason' => null,
        ];
    }

    /**
     * Get list of assignable employees filtered by department, track, and exclude requested_by (TS110).
     */
    public function assignableEmployees(Request $request)
    {
        // The roster sync calls the auth module over HTTP and upserts every staff row (about 2s);
        // run it after the response so this request is not held up. This request uses the roster
        // from the previous sync, which is refreshed at most every 60 seconds either way.
        dispatch(fn () => self::autoSyncWithAuthModule())->afterResponse();
        $department = $request->query('department');
        $ticketId = $request->query('ticket_id');
        $track = $request->query('track');

        $query = DB::table('employees')
            ->select('emp_id as id', DB::raw("CONCAT(first_name, ' ', last_name) as name"), 'email', 'role', 'department', 'position_level', 'technical_role', 'is_active')
            ->where('is_active', 1)
            ->whereIn('department', ['Service', 'IT'])
            ->whereNotIn(DB::raw('LOWER(COALESCE(role, ""))'), [
                'admin', 'it admin', 'superadmin', 'super admin', 'administrator', 'system administrator',
                'customer service', 'head of cs', 'head of customer service', 'cs', 'customer'
            ])
            ->whereNotIn(DB::raw('LOWER(COALESCE(position_level, ""))'), ['admin', 'superadmin'])
            ->whereNotIn(DB::raw('LOWER(COALESCE(technical_role, ""))'), [
                'admin', 'it admin', 'superadmin', 'super admin', 'administrator', 'system administrator'
            ]);

        $query->addSelect('branch');

        // Spec 0045 (AC-11): only designated ticketing employees can be picked.
        \Ticketing\Auth\Access\TicketingAccess::onlyTicketingEmployees($query);

        if ($department) {
            $query->where('department', $department);
        }

        // CS staff only see employees of their own branch.
        \App\Support\CsBranchStaffScope::apply($query, self::resolveOptionalUser($request));

        $ticket = null;
        if ($ticketId) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
            if ($ticket && !empty($ticket->requested_by)) {
                $query->where('emp_id', '!=', $ticket->requested_by);
            }
        }

        $isEscalation = $request->boolean('is_escalation') || $request->query('context') === 'escalate';
        $resolvedTrack = $track ? strtolower($track) : ($ticket ? self::resolveCategoryTrack($ticket) : null);
        $categoryName = $ticket ? self::resolveCategoryName($ticket) : '';
        $rule = self::matchCategoryEscalationRule($categoryName, $resolvedTrack ?? 'service');
        $departmentManagers = self::fetchDepartmentManagers();

        $employees = $query
            ->orderByDesc('is_active')
            ->orderBy(DB::raw("CONCAT(first_name, ' ', last_name)"))
            ->get();

        $activeLeaves = app(\App\Services\EmployeeLeaveService::class)->activeLeavesByEmpIds($employees->pluck('id')->all());
        $employees = $employees->map(function ($emp) use ($activeLeaves) {
            $leave = $activeLeaves[(int) $emp->id] ?? null;
            $emp->on_leave = $leave !== null;
            $emp->active_leave = $leave;
            return $emp;
        });

        if ($resolvedTrack) {
            $employees = $employees->filter(function ($emp) use ($ticket, $resolvedTrack, $rule, $isEscalation) {
                if (!empty($emp->on_leave)) {
                    return false;
                }
                $res = self::checkEligibility($emp, $ticket, $resolvedTrack, $rule, $isEscalation);
                return $res['eligible'];
            })->values();
        }

        return response()->json([
            'employees' => $employees,
            'track' => $resolvedTrack,
            'category' => $categoryName,
            'rule' => $rule,
            'department_managers' => $departmentManagers,
        ]);
    }

    /**
     * Filter employee eligibility based on ticket category tracks (TS110).
     * Returns categorized lists of eligible vs ineligible employees with detailed reasons.
     */
    public function eligibleEmployees(Request $request, int $ticketId)
    {
        // The roster sync calls the auth module over HTTP and upserts every staff row (about 2s);
        // run it after the response so this request is not held up. This request uses the roster
        // from the previous sync, which is refreshed at most every 60 seconds either way.
        dispatch(fn () => self::autoSyncWithAuthModule())->afterResponse();
        $ticket = null;
        if ($ticketId > 0) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        }

        if (!$ticket) {
            $ticket = (object) [
                'ticket_ID' => $ticketId,
                'ticket_number' => null,
                'branch_id' => $request->query('branch_id', 1),
                'problem_category_ID' => $request->query('category_id'),
                'requested_by' => null,
            ];
        }

        $actor = self::resolveOptionalUser($request);
        $isEscalation = $request->boolean('is_escalation') || $request->query('context') === 'escalate';
        $excludeTeamLeads = !$isEscalation && self::isCustomerServiceActor($actor);
        $trackOverride = $request->query('track');
        $track = $trackOverride ? strtolower(trim($trackOverride)) : self::resolveCategoryTrack($ticket);
        $categoryName = self::resolveCategoryName($ticket);
        $rule = self::matchCategoryEscalationRule($categoryName, $track);
        $departmentManagers = self::fetchDepartmentManagers();

        $query = DB::table('employees')
            ->select('emp_id as id', DB::raw("CONCAT(first_name, ' ', last_name) as name"), 'email', 'role', 'department', 'position_level', 'technical_role', 'is_active', 'last_seen_at')
            ->where('is_active', 1)
            ->whereIn('department', ['Service', 'IT'])
            ->whereNotIn(DB::raw('LOWER(COALESCE(role, ""))'), [
                'admin', 'it admin', 'superadmin', 'super admin', 'administrator', 'system administrator',
                'customer service', 'head of cs', 'head of customer service', 'cs', 'customer'
            ])
            ->whereNotIn(DB::raw('LOWER(COALESCE(position_level, ""))'), ['admin', 'superadmin'])
            ->whereNotIn(DB::raw('LOWER(COALESCE(technical_role, ""))'), [
                'admin', 'it admin', 'superadmin', 'super admin', 'administrator', 'system administrator'
            ]);

        $query->addSelect('branch');

        // Spec 0045 (AC-11): only designated ticketing employees can be picked.
        \Ticketing\Auth\Access\TicketingAccess::onlyTicketingEmployees($query);

        $requestedBy = $ticket->requested_by ?? null;
        if ($requestedBy) {
            $query->where('emp_id', '!=', $requestedBy);
        }

        // CS staff only see employees of their own branch.
        \App\Support\CsBranchStaffScope::apply($query, $actor);

        $employees = $query->orderByDesc('is_active')->orderBy('first_name')->get();
        $activeLeaves = app(\App\Services\EmployeeLeaveService::class)->activeLeavesByEmpIds($employees->pluck('id')->all());

        $eligible = [];
        $ineligible = [];

        foreach ($employees as $emp) {
            $eligibility = self::checkEligibility($emp, $ticket, $track, $rule, $isEscalation, $excludeTeamLeads);
            $activeLeave = $activeLeaves[(int) $emp->id] ?? null;
            $onLeave = $activeLeave !== null;
            if ($onLeave && $eligibility['eligible']) {
                $eligibility = [
                    'eligible' => false,
                    'reason' => "On approved leave ({$activeLeave['start_date']} to {$activeLeave['end_date']})",
                ];
            }
            $defaultPos = (strcasecmp((string)$emp->department, 'Service') === 0) ? 'Engineer' : 'Employee';
            $empPosLevel = $emp->position_level;
            if (empty($empPosLevel) || in_array(strtolower($empPosLevel), ['senior', 'mid', 'junior'])) {
                $empPosLevel = (stripos((string)$emp->role, 'manager') !== false) ? 'Manager' : $defaultPos;
            }
            $empTechRole = $emp->technical_role;
            if (empty($empTechRole) || in_array(strtolower($empTechRole), ['specialist', 'technician', 'service technician', 'it support specialist'])) {
                $empTechRole = $empPosLevel;
            }

            $presenceState = \App\Support\Presence::state((bool) $emp->is_active, $emp->last_seen_at);

            $item = [
                'id' => (int) $emp->id,
                'name' => $emp->name,
                'email' => $emp->email,
                'role' => $emp->role,
                'department' => $emp->department,
                'branch' => $emp->branch ?? 'Main',
                'position_level' => $empPosLevel,
                'technical_role' => $empTechRole,
                // Presence is derived from heartbeat freshness (spec 0035). availability_status is kept for older consumers.
                'presence' => $presenceState,
                'last_seen_at' => $emp->last_seen_at ? \Carbon\Carbon::parse($emp->last_seen_at)->toISOString() : null,
                'availability_status' => $onLeave
                    ? 'on_leave'
                    : ($presenceState === \App\Support\Presence::ONLINE ? 'available' : 'unavailable'),
                'on_leave' => $onLeave,
                'active_leave' => $activeLeave,
                'is_active' => (bool) $emp->is_active,
                'eligible' => $eligibility['eligible'],
                'ineligibility_reason' => $eligibility['reason'],
            ];

            if ($eligibility['eligible']) {
                $eligible[] = $item;
            } else {
                $ineligible[] = $item;
            }
        }

        // Online employees first; offline remain selectable (spec 0035 AC-4). Original order is the tiebreak.
        $sortOnlineFirst = function (array $list): array {
            $indexed = [];
            foreach (array_values($list) as $position => $row) {
                $indexed[] = [$position, $row];
            }
            usort($indexed, function ($a, $b) {
                $byPresence = (($b[1]['presence'] ?? '') === 'online') <=> (($a[1]['presence'] ?? '') === 'online');
                return $byPresence !== 0 ? $byPresence : $a[0] <=> $b[0];
            });
            return array_map(fn ($pair) => $pair[1], $indexed);
        };
        $eligible = $sortOnlineFirst($eligible);
        $ineligible = $sortOnlineFirst($ineligible);

        $emptyGuidance = count($eligible) === 0
            ? 'No eligible employees currently match the required department, position level, and technical role criteria for this category. Please escalate to the designated department manager or contact Customer Service leadership.'
            : null;

        return response()->json([
            'ticket_id' => (int) $ticketId,
            'ticket_number' => $ticket->ticket_number ?? null,
            'track' => $track,
            'category' => $categoryName,
            'branch' => (!empty($ticket->branch_id) ? (DB::table('branches')->where('id', $ticket->branch_id)->value('name') ?? 'Main Branch') : 'Main Branch'),
            'rule' => $rule,
            'department_managers' => $departmentManagers,
            'eligible_count' => count($eligible),
            'ineligible_count' => count($ineligible),
            'eligible_employees' => $eligible,
            'ineligible_employees' => $ineligible,
            'empty_state_guidance' => $emptyGuidance,
        ]);
    }

    /**
     * Get all active departments.
     */
    public function getDepartments(Request $request)
    {
        // Spec 0043: each department carries its unique code. include_inactive=1 lists every row
        // for the superadmin departments table; the default stays active only.
        $rows = DB::table('departments')
            ->when(!$request->boolean('include_inactive'), fn ($q) => $q->where('is_active', true))
            ->orderBy('name')
            ->get(['id', 'name', 'code', 'is_active'])
            ->map(fn ($d) => [
                'id' => (int) $d->id,
                'name' => $d->name,
                'code' => $d->code,
                'is_active' => (bool) $d->is_active,
            ])
            ->values();

        return response()->json([
            'departments' => $rows,
        ]);
    }

    /**
     * Get the authenticated employee's profile info as synced from the Auth system (TS105).
     * Includes last synced timestamp, read-only field metadata, and graceful fallback to cached record.
     */
    public function employeeProfile(Request $request)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['success' => false, 'message' => 'Unauthorized'], 401);
        }

        $empId = $user->emp_id ?? $user->id;
        $employee = DB::table('employees')->where('emp_id', $empId)->first();
        if (!$employee) {
            return response()->json(['success' => false, 'message' => 'Employee profile not found'], 404);
        }

        $authSyncStatus = 'synced';
        $syncNote = null;
        $authServiceUrl = env('CUSTOMER_SERVICE_URL', 'http://customer-service:8000');
        $token = $request->bearerToken();

        // Attempt live sync from central Auth system
        try {
            $client = \Illuminate\Support\Facades\Http::timeout(3);
            if ($token) {
                $client = $client->withToken($token);
            }
            $res = $client->get("{$authServiceUrl}/api/auth/me");
            if ($res->successful()) {
                $authData = $res->json('user') ?? $res->json('data') ?? $res->json();
                if (is_array($authData)) {
                    $updates = [];
                    $updates['last_synced_at'] = now();
                    if (!empty($authData['first_name'])) $updates['first_name'] = $authData['first_name'];
                    if (!empty($authData['last_name'])) $updates['last_name'] = $authData['last_name'];
                    if (!empty($authData['email'])) $updates['email'] = $authData['email'];
                    if (!empty($authData['role'])) $updates['role'] = $authData['role'];
                    if (!empty($authData['department'])) $updates['department'] = $authData['department'];
                    if (!empty($authData['branch'])) {
                        $updates['branch'] = $authData['branch'];
                    }

                    if (!empty($updates)) {
                        DB::table('employees')->where('emp_id', $empId)->update($updates);
                        $employee = DB::table('employees')->where('emp_id', $empId)->first();
                    }
                }
            } else {
                $authSyncStatus = 'cached';
                $syncNote = 'Central Auth service responded with error; displaying last known synced profile data.';
            }
        } catch (\Throwable $e) {
            // Graceful degradation when Auth service is temporarily unavailable (TS105)
            $authSyncStatus = 'cached';
            $syncNote = 'Central Auth service is temporarily unavailable; displaying last known cached profile data.';
        }

        $branchValue = $employee->branch ?? 'Main';
        $lastSynced = $employee->last_synced_at ?? $employee->last_seen_at ?? null;

        return response()->json([
            'success' => true,
            'data' => [
                'emp_id' => (int) $employee->emp_id,
                'employee_id' => (string) $employee->emp_id,
                'name' => trim(($employee->first_name ?? '') . ' ' . ($employee->last_name ?? '')),
                'first_name' => $employee->first_name,
                'last_name' => $employee->last_name,
                'email' => $employee->email,
                'department' => $employee->department,
                'role' => $employee->role,
                'branch' => $branchValue,
                'phone_number' => $employee->phone_number ?? null,
                'is_active' => (bool) $employee->is_active,
                'last_synced_at' => $lastSynced,
                'auth_sync_status' => $authSyncStatus,
                'sync_note' => $syncNote,
                'auth_sourced_fields' => [
                    'emp_id' => ['label' => 'Employee ID', 'read_only' => true],
                    'name' => ['label' => 'Full Name', 'read_only' => true],
                    'first_name' => ['label' => 'First Name', 'read_only' => true],
                    'last_name' => ['label' => 'Last Name', 'read_only' => true],
                    'email' => ['label' => 'Email Address', 'read_only' => true],
                    'department' => ['label' => 'Department', 'read_only' => true],
                    'role' => ['label' => 'Role / Job Title', 'read_only' => true],
                    'branch' => ['label' => 'Branch Assignment', 'read_only' => true],
                ],
                'editable_fields' => [
                    'phone_number' => ['label' => 'Contact / Phone Number', 'read_only' => false],
                ],
            ],
            // Backwards-compatible root keys
            'emp_id' => $employee->emp_id,
            'name' => trim(($employee->first_name ?? '') . ' ' . ($employee->last_name ?? '')),
            'first_name' => $employee->first_name,
            'last_name' => $employee->last_name,
            'email' => $employee->email,
            'department' => $employee->department,
            'role' => $employee->role,
            'branch' => $branchValue,
            'last_synced_at' => $lastSynced,
        ]);
    }

    /**
     * Update employee profile (TS105).
     * Rejects any attempt to modify central Auth-sourced fields server-side with 403 Forbidden.
     */
    public function updateProfile(Request $request)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['success' => false, 'message' => 'Unauthorized'], 401);
        }

        $empId = $user->emp_id ?? $user->id;
        $employee = DB::table('employees')->where('emp_id', $empId)->first();
        if (!$employee) {
            return response()->json(['success' => false, 'message' => 'Employee not found'], 404);
        }

        $authSourcedFields = ['emp_id', 'employee_id', 'first_name', 'last_name', 'name', 'email', 'department', 'role', 'branch'];
        $attemptedAuthFields = [];

        foreach ($authSourcedFields as $field) {
            if ($request->has($field)) {
                $incomingVal = trim((string) $request->input($field));
                $currentVal = trim((string) ($employee->$field ?? ''));
                if ($incomingVal !== '' && $incomingVal !== $currentVal) {
                    $attemptedAuthFields[] = $field;
                }
            }
        }

        if (!empty($attemptedAuthFields)) {
            return response()->json([
                'success' => false,
                'message' => 'Forbidden: Central identity and role fields are synced from the central Auth system and are read-only.',
                'error_code' => 'AUTH_SOURCED_FIELD_READ_ONLY',
                'rejected_fields' => $attemptedAuthFields,
            ], 403);
        }

        // Allow update of local non-auth fields (e.g. phone_number)
        $updates = [];
        if ($request->has('phone_number')) {
            $updates['phone_number'] = $request->input('phone_number');
        }

        if (!empty($updates)) {
            DB::table('employees')->where('emp_id', $empId)->update($updates);
        }

        return $this->employeeProfile($request);
    }

    /**
     * Search and filter employees by name, department, branch, or role (TS107).
     * Supports combinable filters, pagination, and strictly enforces Admin branch scope.
     */
    public function searchEmployees(Request $request)
    {
        $user = $request->user();
        $queryText = trim((string) ($request->query('q') ?? $request->query('name') ?? $request->query('search') ?? ''));
        $department = trim((string) $request->query('department', ''));
        $branch = trim((string) $request->query('branch', ''));
        $role = trim((string) $request->query('role', ''));
        $status = trim((string) $request->query('status', ''));
        $page = max(1, (int) $request->query('page', 1));
        $perPage = max(1, min(100, (int) $request->query('per_page', 15)));

        $isSqlite = DB::getDriverName() === 'sqlite';
        $concatNameRaw = $isSqlite ? "(first_name || ' ' || last_name)" : "CONCAT(first_name, ' ', last_name)";

        $query = DB::table('employees')
            ->select(
                'emp_id as id',
                'first_name',
                'last_name',
                DB::raw("{$concatNameRaw} as name"),
                'email',
                'role',
                'department',
                'is_active',
                'last_seen_at'
            )
            ->whereRaw('LOWER(COALESCE(role, "")) != ?', ['customer']);

        $query->addSelect('branch');

        // 1. Partial Name/Email search
        if ($queryText !== '') {
            $query->where(function ($q) use ($queryText, $concatNameRaw) {
                $q->where('first_name', 'like', "%{$queryText}%")
                  ->orWhere('last_name', 'like', "%{$queryText}%")
                  ->orWhere(DB::raw($concatNameRaw), 'like', "%{$queryText}%")
                  ->orWhere('email', 'like', "%{$queryText}%");
            });
        }

        // 2. Department filter
        if ($department !== '' && strtolower($department) !== 'all') {
            $query->whereRaw('LOWER(department) = ?', [strtolower($department)]);
        }

        // 3. Role filter
        if ($role !== '' && strtolower($role) !== 'all') {
            $query->whereRaw('LOWER(role) = ?', [strtolower($role)]);
        }

        // 4. Status filter
        if ($status !== '' && strtolower($status) !== 'all') {
            if (in_array(strtolower($status), ['active', '1', 'true'], true)) {
                $query->where('is_active', true);
            } elseif (in_array(strtolower($status), ['inactive', '0', 'false'], true)) {
                $query->where('is_active', false);
            }
        }

        // 5. Branch scoping & filtering (TS107)
        if ($branchCol) {
            $isAdminScoped = $user && isset($user->role) && !in_array(strtolower(trim($user->role)), ['superadmin', 'super admin', 'system administrator'], true);
            $userBranch = $user->branch ?? $user->branch_id ?? null;

            if ($isAdminScoped && !empty($userBranch) && strtolower($userBranch) !== 'all') {
                // Strictly lock to Admin's authorized branch scope regardless of submitted filter
                $query->whereRaw('LOWER(' . $branchCol . ') = ?', [strtolower($userBranch)]);
            } elseif ($branch !== '' && strtolower($branch) !== 'all') {
                $query->whereRaw('LOWER(' . $branchCol . ') = ?', [strtolower($branch)]);
            }
        }

        $total = $query->count();
        $employees = $query
            ->orderByDesc('is_active')
            ->orderBy('first_name')
            ->orderBy('last_name')
            ->forPage($page, $perPage)
            ->get();

        $activeLeaves = app(\App\Services\EmployeeLeaveService::class)->activeLeavesByEmpIds($employees->pluck('id')->all());

        $formatted = $employees->map(function ($emp) use ($activeLeaves) {
            $activeLeave = $activeLeaves[(int) $emp->id] ?? null;
            return [
                'id' => (int) $emp->id,
                'name' => $emp->name,
                'first_name' => $emp->first_name,
                'last_name' => $emp->last_name,
                'email' => $emp->email,
                'role' => $emp->role,
                'department' => $emp->department,
                'branch' => $emp->branch ?? 'Main',
                'is_active' => (bool) $emp->is_active,
                'status' => $emp->is_active ? 'Active' : 'Inactive',
                'on_leave' => $activeLeave !== null,
                'active_leave' => $activeLeave,
                'last_seen_at' => $emp->last_seen_at ?? null,
            ];
        });

        return response()->json([
            'success' => true,
            'data' => $formatted,
            'total' => $total,
            'count' => $formatted->count(),
            'per_page' => $perPage,
            'current_page' => $page,
            'last_page' => (int) ceil($total / max(1, $perPage)),
            'message' => $formatted->isEmpty() ? 'No employees match your search — try adjusting your filters.' : 'Employees retrieved successfully.',
        ]);
    }

    /**
     * Get dynamic filter options (departments, branches, roles) for Admin search (TS107).
     * Scoped to the Admin's permitted branch authority.
     */
    public function filterOptions(Request $request)
    {
        $user = $request->user();

        // Departments from departments table or distinct from employees
        $departments = [];
        try {
            $departments = DB::table('departments')
                ->where('is_active', true)
                ->orderBy('name')
                ->pluck('name')
                ->toArray();
        } catch (\Throwable $e) {
            $departments = [];
        }
        if (empty($departments)) {
            $departments = DB::table('employees')
                ->whereNotNull('department')
                ->where('department', '!=', '')
                ->distinct()
                ->orderBy('department')
                ->pluck('department')
                ->toArray();
        }

        // Distinct roles from employees
        $roles = DB::table('employees')
            ->whereNotNull('role')
            ->where('role', '!=', '')
            ->whereRaw('LOWER(role) != ?', ['customer'])
            ->distinct()
            ->orderBy('role')
            ->pluck('role')
            ->toArray();

        // Branches from branches table or default options
        $branches = [];
        try {
            $branchesQuery = DB::table('branches')->where('is_active', true)->orderBy('name');
            $branches = $branchesQuery->select('slug', 'name', 'code')->get()->toArray();
        } catch (\Throwable $e) {
            $branches = [];
        }
        if (empty($branches)) {
            $branches = [
                ['slug' => 'main', 'name' => 'Main Branch', 'code' => 'MAIN'],
                ['slug' => 'luzon', 'name' => 'Luzon Regional Center', 'code' => 'LUZ'],
                ['slug' => 'visayas', 'name' => 'Visayas Medical Hub', 'code' => 'VIS'],
                ['slug' => 'mindanao', 'name' => 'Mindanao Regional Branch', 'code' => 'MIN'],
            ];
        }

        // Scope branches to Admin's branch if non-superadmin
        if ($user && isset($user->role) && !in_array(strtolower(trim($user->role)), ['superadmin', 'super admin', 'system administrator'], true)) {
            $userBranch = $user->branch ?? $user->branch_id ?? null;
            if ($userBranch && strtolower($userBranch) !== 'all') {
                $branches = array_values(array_filter($branches, function ($b) use ($userBranch) {
                    $slug = is_array($b) ? ($b['slug'] ?? '') : ($b->slug ?? '');
                    return strtolower($slug) === strtolower($userBranch);
                }));
            }
        }

        return response()->json([
            'success' => true,
            'departments' => array_values(array_unique($departments)),
            'roles' => array_values(array_unique($roles)),
            'branches' => $branches,
        ]);
    }
}
