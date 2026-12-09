<?php

namespace Ticketing\Auth\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Ticketing\Auth\Dto\AuthenticatedUserDto;
use Ticketing\Auth\Security\TokenRevocationChecker;

class VerifyEmployeeJwt
{
    /**
     * Cache key prefix for tokens that recently failed signature verification.
     */
    protected const REJECTED_CACHE_PREFIX = 'sso_auth_rejected:';

    /**
     * How long a rejected token is answered from cache when the rejection was definitive
     * (auth-service answered "invalid", or there was no remote verifier to ask).
     */
    protected const REJECTED_TTL_SECONDS = 60;

    /**
     * Shorter cache window when remote verification could not complete (network error or
     * auth-service 5xx), so a transient outage does not lock a valid session out for long.
     */
    protected const REJECTED_TRANSIENT_TTL_SECONDS = 10;

    /**
     * Timeout for the remote auth-service verification call.
     */
    protected const REMOTE_VERIFY_TIMEOUT_SECONDS = 3;

    /**
     * Handle an incoming request.
     *
     * @param  \Illuminate\Http\Request  $request
     * @param  \Closure  $next
     * @return mixed
     */
    public function handle(Request $request, Closure $next)
    {
        $token = null;
        $authHeader = $request->header('Authorization');
        if ($authHeader && str_starts_with($authHeader, 'Bearer ')) {
            $token = substr($authHeader, 7);
        } elseif ($request->cookie('access_token')) {
            $token = $request->cookie('access_token');
        }

        if (!$token) {
            Log::info('VerifyEmployeeJwt: Missing or invalid token format header: ' . ($authHeader ?: 'none'));
            return response()->json(['message' => 'Unauthorized: Missing or invalid token format'], 401);
        }

        $tokenHash = hash('sha256', $token);

        // 1. Safe Token Cache Check (Checks expiration and revocation before serving cached user)
        $cachedSession = Cache::get('sso_auth_cache:' . $tokenHash);
        if ($cachedSession && is_array($cachedSession)) {
            $exp = $cachedSession['exp'] ?? 0;
            $jti = $cachedSession['jti'] ?? null;

            if ($exp <= time()) {
                Cache::forget('sso_auth_cache:' . $tokenHash);
                return response()->json(['message' => 'Unauthorized: Token expired'], 401);
            }

            if ($jti && TokenRevocationChecker::isRevoked($jti)) {
                Cache::forget('sso_auth_cache:' . $tokenHash);
                Log::warning('VerifyEmployeeJwt: Cached token was revoked in Redis blacklist', ['jti' => $jti]);
                return response()->json(['message' => 'Unauthorized: Token has been revoked'], 401);
            }

            $user = $this->resolveCachedUser($cachedSession);
            if ($user) {
                Auth::setUser($user);
                $request->setUserResolver(function () use ($user) {
                    return $user;
                });
                return $next($request);
            }
        }

        // 1b. Recently rejected token: answer immediately. Without this, every request carrying a
        // stale token repeats local verification plus a remote auth-service call before failing.
        if (Cache::get(self::REJECTED_CACHE_PREFIX . $tokenHash)) {
            return response()->json(['message' => 'Unauthorized: Invalid signature'], 401);
        }

        // 2. Local environment development token bypass
        if (app()->environment('local') && $token === 'frontend-dev-token') {
            $user = $this->resolveDevUser();
            Auth::setUser($user);
            $request->setUserResolver(function () use ($user) {
                return $user;
            });
            Cache::put('sso_auth_cache:' . $tokenHash, [
                'jti' => 'frontend-dev-token',
                'exp' => time() + 7200,
                'user' => $user instanceof AuthenticatedUserDto ? $user->toArray() : [
                    'emp_id' => $user->emp_id ?? 1,
                    'email' => $user->email ?? 'superadmin@hospital.com',
                    'role' => 'superadmin',
                ],
                'emp_id' => $user->emp_id ?? 1,
            ], now()->addHours(2));
            return $next($request);
        }

        $parts = explode('.', $token);
        if (count($parts) !== 3) {
            Log::info('VerifyEmployeeJwt: Token does not have 3 parts: ' . count($parts));
            return response()->json(['message' => 'Unauthorized: Invalid token format'], 401);
        }

        list($headerB64, $payloadB64, $sigB64) = $parts;

        $base64UrlDecode = function ($input) {
            $remainder = strlen($input) % 4;
            if ($remainder) {
                $padlen = 4 - $remainder;
                $input .= str_repeat('=', $padlen);
            }
            return base64_decode(strtr($input, '-_', '+/'));
        };

        // 3. Verify RS256 signature using central public key or remote verification
        $data = "$headerB64.$payloadB64";
        $signature = $base64UrlDecode($sigB64);

        $publicKey = null;
        $publicKeyPath = storage_path('auth-module-public.key');
        if (file_exists($publicKeyPath)) {
            $publicKey = file_get_contents($publicKeyPath);
        } elseif (!empty(env('AUTH_PUBLIC_KEY'))) {
            $rawKey = env('AUTH_PUBLIC_KEY');
            if (str_starts_with(trim($rawKey), '-----BEGIN')) {
                $publicKey = str_replace(['\r\n', '\n'], "\n", $rawKey);
            } elseif (base64_decode($rawKey, true) !== false && str_contains(base64_decode($rawKey), '-----BEGIN')) {
                $publicKey = base64_decode($rawKey);
            } else {
                $publicKey = $rawKey;
            }
        }

        $verified = false;
        if (!empty($publicKey)) {
            $res = openssl_verify($data, $signature, $publicKey, OPENSSL_ALGO_SHA256);
            if ($res === 1) {
                $verified = true;
            } else {
                Log::warning('VerifyEmployeeJwt: Local signature verification status: ' . $res);
            }
        }

        // If local public key verification was not successful, attempt remote verification via auth-service
        $remotePayload = null;
        // True when the rejection is a definite answer rather than a failed attempt to ask.
        $rejectionIsDefinitive = true;
        if (!$verified) {
            $authUrl = env('AUTH_SERVICE_URL') ?: (env('CUSTOMER_SERVICE_URL') ?: 'http://auth-service:8000');
            $secret = env('INTERNAL_SERVICE_SECRET') ?: env('INTERNAL_TOKEN', '');
            if (!empty($authUrl) && !empty($secret)) {
                try {
                    $client = \Illuminate\Support\Facades\Http::timeout(self::REMOTE_VERIFY_TIMEOUT_SECONDS)
                        ->withHeaders([
                            'X-Internal-Secret' => $secret,
                            'Accept' => 'application/json',
                        ]);
                    $resp = $client->post("{$authUrl}/api/internal/verify-token", [
                        'token' => $token,
                    ]);
                    if ($resp->successful() && $resp->json('valid') === true) {
                        $remotePayload = $resp->json('user');
                        $verified = true;
                    } elseif ($resp->serverError()) {
                        $rejectionIsDefinitive = false;
                    }
                } catch (\Throwable $e) {
                    $rejectionIsDefinitive = false;
                    Log::warning('VerifyEmployeeJwt: Remote verification failed', ['error' => $e->getMessage()]);
                }
            }
        }

        if (!$verified) {
            $errs = [];
            while ($msg = openssl_error_string()) { $errs[] = $msg; }
            Log::warning('VerifyEmployeeJwt: Signature verification failed (local and remote verify exhausted)', [
                'token_sample' => substr($token, 0, 50) . '...' . substr($token, -30),
                'payload_decoded' => $base64UrlDecode($payloadB64),
                'openssl_errors' => $errs,
                'public_key_path' => $publicKeyPath,
            ]);
            Cache::put(
                self::REJECTED_CACHE_PREFIX . $tokenHash,
                true,
                $rejectionIsDefinitive ? self::REJECTED_TTL_SECONDS : self::REJECTED_TRANSIENT_TTL_SECONDS
            );
            return response()->json(['message' => 'Unauthorized: Invalid signature'], 401);
        }

        // 4. Decode payload & verify expiry
        $payload = json_decode($base64UrlDecode($payloadB64), true);
        if (!$payload && $remotePayload) {
            $payload = $remotePayload;
        }
        if (!$payload) {
            Log::info('VerifyEmployeeJwt: Failed to decode token payload JSON');
            return response()->json(['message' => 'Unauthorized: Invalid token payload'], 401);
        }

        if ($remotePayload && is_array($remotePayload)) {
            $payload = array_merge($remotePayload, $payload);
        }

        if (!isset($payload['exp']) || time() >= $payload['exp']) {
            if (!isset($payload['exp']) && $remotePayload) {
                $payload['exp'] = time() + 7200;
            } else {
                Log::info('VerifyEmployeeJwt: Token expired. Expiry: ' . ($payload['exp'] ?? 'unset') . ', Current: ' . time());
                return response()->json(['message' => 'Unauthorized: Token expired'], 401);
            }
        }

        // 5. Verify Redis blacklist status
        $jti = $payload['jti'] ?? ($remotePayload ? 'central-' . ($payload['id'] ?? md5($token)) : null);
        if (!$jti) {
            Log::info('VerifyEmployeeJwt: Missing token ID (jti)');
            return response()->json(['message' => 'Unauthorized: Missing token ID (jti)'], 401);
        }

        if (TokenRevocationChecker::isRevoked($jti)) {
            Log::warning('VerifyEmployeeJwt: Token blacklisted', ['jti' => $jti]);
            return response()->json(['message' => 'Unauthorized: Token has been revoked'], 401);
        }

        // 6. Normalize role, department, and branch claims
        $email = $payload['email'] ?? null;
        if (!$email) {
            Log::info('VerifyEmployeeJwt: Missing email claim in token payload');
            return response()->json(['message' => 'Unauthorized: Missing email claim'], 401);
        }

        $payloadRole = $payload['role'] ?? '';
        $payloadDept = $payload['department'] ?? '';
        $normDept = strtolower($payloadDept);
        $normRole = strtolower($payloadRole);

        if (str_contains($normDept, 'customer service') || str_contains($normDept, 'customer support') || $normDept === 'cs' ||
            str_contains($normRole, 'customer service') || str_contains($normRole, 'customer-service') ||
            str_contains($normRole, 'head of cs') || str_contains($normRole, 'head of customer service') || $normRole === 'cs') {
            $mappedRole = 'customer service';
        } elseif ($normRole === 'it admin' || $normRole === 'superadmin' || $normRole === 'super admin' || $normDept === 'superadmin' || $normDept === 'super admin') {
            // Auth Module "IT Admin" (admin@example.com) is the Ticketing superadmin: global configuration, all branches.
            $mappedRole = 'superadmin';
        } elseif ($normRole === 'branch admin' || $normRole === 'admin' || ($normDept === 'admin' && $normRole !== 'superadmin')) {
            // Auth Module "Branch Admin" is the Ticketing admin, scoped to the branch on their Auth profile.
            $mappedRole = 'admin';
        } elseif (str_contains($normDept, 'service') || str_contains($normDept, 'engineer') ||
                  str_contains($normRole, 'service') || str_contains($normRole, 'engineer') || $normRole === 'employee') {
            $mappedRole = 'service';
        } else {
            $mappedRole = $payloadRole ?: 'service';
        }

        $payloadBranch = $payload['branch'] ?? $payload['branch_name'] ?? ($payload['branch_details']['name'] ?? null);
        $payloadBranchId = $payload['branch_id'] ?? ($payload['branch_details']['id'] ?? null);
        if ($payloadBranchId !== null && !is_numeric($payloadBranchId)) {
            $payloadBranch = $payloadBranch ?: (string) $payloadBranchId;
        }

        // Role-based only: no email address grants elevated handling. Only the global superadmin may
        // go without a branch; a branch admin is branch-scoped, so their branch is looked up like staff.
        $isGlobalAdmin = $mappedRole === 'superadmin';

        if (!$isGlobalAdmin && empty($payloadBranch) && empty($payloadBranchId)) {
            $userId = $payload['sub'] ?? null;
            if ($userId) {
                try {
                    $authUrl = env('AUTH_SERVICE_URL', env('CUSTOMER_SERVICE_URL', 'http://auth-service:8000'));
                    $secret = env('INTERNAL_SERVICE_SECRET', env('INTERNAL_TOKEN', ''));
                    $client = \Illuminate\Support\Facades\Http::timeout(3);
                    if (!empty($secret)) {
                        $client = $client->withHeaders(['X-Internal-Secret' => $secret]);
                    }
                    $res = $client->get("{$authUrl}/api/internal/users/{$userId}");
                    if ($res->successful()) {
                        $userData = $res->json();
                        $payloadBranch = $userData['branch'] ?? ($userData['branch_details']['name'] ?? null);
                        $payloadBranchId = $userData['branch_id'] ?? ($userData['branch_details']['id'] ?? null);
                        if (!empty($userData['first_name']) && empty($payload['first_name'])) {
                            $payload['first_name'] = $userData['first_name'];
                        }
                        if (!empty($userData['last_name']) && empty($payload['last_name'])) {
                            $payload['last_name'] = $userData['last_name'];
                        }
                    }
                } catch (\Throwable $e) {
                    Log::warning('VerifyEmployeeJwt: Failed to query internal user branch from auth-service', ['error' => $e->getMessage()]);
                }
            }
        }

        // Auth Module branch ids are numbered independently of ticket-service branch ids (Auth 12 is
        // SBSI Makati; local 12 may be another branch), so a foreign numeric id is never stored as-is.
        if (!empty($payloadBranch) || !empty($payloadBranchId)) {
            [$payloadBranch, $payloadBranchId] = $this->resolveLocalBranch($payloadBranch);
        }

        $existingEmployee = class_exists('App\Models\Employee')
            ? \App\Models\Employee::where('email', $email)->first()
            : null;

        // Operational accounts always get a branch; the global superadmin stays branchless (all branches).
        if (!$isGlobalAdmin && empty($payloadBranch) && empty($payloadBranchId)) {
            $hasBranch = $existingEmployee
                && (!empty($existingEmployee->branch) || !empty($existingEmployee->branch_id))
                && !self::isPlaceholderBranch($existingEmployee->branch);
            if ($hasBranch) {
                $payloadBranch = $existingEmployee->branch;
                $payloadBranchId = $this->resolveLocalBranch($payloadBranch)[1] ?? $existingEmployee->branch_id;
            } else {
                [$payloadBranch, $payloadBranchId] = self::defaultBranch();
                Log::info('VerifyEmployeeJwt: Defaulted branch assignment for operational account', [
                    'email' => $email,
                    'role' => $mappedRole,
                    'branch' => $payloadBranch,
                    'branch_id' => $payloadBranchId,
                ]);
            }
        }

        $resolvedFirstName = trim((string) ($payload['first_name'] ?? ''));
        $resolvedLastName = trim((string) ($payload['last_name'] ?? ''));
        if ($resolvedFirstName === '' && !empty($payload['name'] ?? $payload['full_name'] ?? null)) {
            $parts = preg_split('/\s+/', trim((string) ($payload['name'] ?? $payload['full_name'])), 2);
            $resolvedFirstName = $parts[0] ?? '';
            $resolvedLastName = $parts[1] ?? '';
        }

        // 7. Resolve user entity or DTO without dynamic Schema queries
        $user = $this->resolveUserEntity($email, [
            'first_name' => $resolvedFirstName,
            'last_name' => $resolvedLastName,
            'role' => $mappedRole,
            'position_level' => self::positionLevelFor((string) $payloadRole, (string) $payloadDept),
            'department' => $payloadDept,
            'branch' => $payloadBranch,
            'branch_id' => is_numeric($payloadBranchId) ? (int) $payloadBranchId : null,
            'jti' => $jti,
            'exp' => $payload['exp'],
        ]);

        // 8. Authenticate and cache
        Auth::setUser($user);
        $request->setUserResolver(function () use ($user) {
            return $user;
        });

        $ttlSeconds = min(7200, max(60, $payload['exp'] - time()));
        $cacheKey = 'sso_auth_cache:' . $tokenHash;
        $empIdToCache = $user->emp_id ?? $user->id ?? null;

        // Services without an Employee model (e.g. analytics-service) produce a DTO with no emp_id.
        // Never overwrite a richer cached session that already carries emp_id for Employee-backed services.
        $existingCached = Cache::get($cacheKey);
        if (!$empIdToCache && is_array($existingCached) && !empty($existingCached['emp_id'])) {
            return $next($request);
        }

        Cache::put($cacheKey, [
            'jti' => $jti,
            'exp' => $payload['exp'],
            'emp_id' => $empIdToCache,
            'user' => $user instanceof AuthenticatedUserDto ? $user->toArray() : [
                'emp_id' => $user->emp_id ?? null,
                'id' => $user->id ?? $user->emp_id ?? null,
                'email' => $user->email,
                'first_name' => $user->first_name ?? $resolvedFirstName,
                'last_name' => $user->last_name ?? $resolvedLastName,
                'role' => $user->role ?? $mappedRole,
                'department' => $user->department ?? $payloadDept,
                'branch' => $user->branch ?? $payloadBranch,
                'branch_id' => $user->branch_id ?? (is_numeric($payloadBranchId) ? (int) $payloadBranchId : null),
                'jti' => $jti,
                'exp' => $payload['exp'],
            ],
        ], $ttlSeconds);

        return $next($request);
    }

    /**
     * Map an Auth Module branch name to the local branch row (case-insensitive name match).
     * Returns [local name, local id]; the id is null when no local branch matches or the
     * branches table cannot be read, so a foreign id is never written to employees.branch_id.
     *
     * @return array{0: ?string, 1: ?int}
     */
    protected function resolveLocalBranch(?string $branchName): array
    {
        $branchName = trim((string) $branchName);
        if ($branchName === '') {
            return [null, null];
        }

        try {
            $local = DB::table('branches')->whereRaw('LOWER(name) = ?', [strtolower($branchName)])->first(['id', 'name']);
            if ($local) {
                return [$local->name, (int) $local->id];
            }
        } catch (\Throwable $e) {
            // Fall through: keep the name, drop the foreign id
        }

        return [$branchName, null];
    }

    /**
     * The branch for staff whose Auth profile names none: the one new tickets default to, so they can
     * see those tickets. Branch ids differ per database, so it is found by slug, never by a fixed id.
     *
     * @return array{0: string, 1: int}
     */
    public static function defaultBranch(): array
    {
        try {
            $slug = config('services.tickets.default_branch') ?: 'sbsi-makati-branch';
            $active = DB::table('branches')->where('is_active', true);
            $branch = (clone $active)->where('slug', $slug)->first(['id', 'name'])
                ?? $active->orderBy('id')->first(['id', 'name']);
            if ($branch) {
                return [$branch->name, (int) $branch->id];
            }
        } catch (\Throwable $e) {
            // Fall through to the built in default
        }

        return ['Main Branch', 1];
    }

    /**
     * "Main Branch" was saved for staff without a branch even where no such branch exists. Those rows
     * count as having no branch; a real, active branch with that name is kept.
     */
    public static function isPlaceholderBranch(?string $branchName): bool
    {
        if (strcasecmp(trim((string) $branchName), 'Main Branch') !== 0) {
            return false;
        }

        try {
            return !DB::table('branches')->where('is_active', true)->whereRaw('LOWER(name) = ?', ['main branch'])->exists();
        } catch (\Throwable $e) {
            return false;
        }
    }

    /**
     * The position level an Auth Module role stands for, or null when the role does not decide it.
     *
     * The mapped role alone loses this: a Service manager becomes plain "service", so without the
     * level they look like regular staff. Staff roles match the Auth Module spelling exactly because
     * ticketing's own lower case roles ("employee", "service") are also held by managers.
     */
    public static function positionLevelFor(string $authRole, string $department): ?string
    {
        if (stripos($authRole, 'admin') !== false) {
            return null;
        }
        if (stripos($authRole, 'manager') !== false) {
            return 'Manager';
        }
        if (!in_array($authRole, ['Engineer', 'Employee', 'Supervisor'], true)) {
            return null;
        }

        $isService = strcasecmp($department, 'Service') === 0;
        $isEngineerInIt = strcasecmp($department, 'IT') === 0 && $authRole !== 'Employee';

        return ($isService || $isEngineerInIt) ? 'Engineer' : 'Employee';
    }

    /**
     * Apply a promotion to, or a demotion from, manager. Other levels are left to the directory sync.
     */
    protected function applyPositionLevel($employee, ?string $level): bool
    {
        $attributes = $employee->getAttributes();
        if ($level === null || !array_key_exists('position_level', $attributes)) {
            return false;
        }

        $wasManager = strcasecmp(trim((string) $attributes['position_level']), 'Manager') === 0;
        if ($wasManager === ($level === 'Manager')) {
            return false;
        }

        $employee->position_level = $level;
        // Manager lookups also match on the technical role, so a demotion has to clear it.
        if ($wasManager && stripos((string) ($attributes['technical_role'] ?? ''), 'manager') !== false) {
            $employee->technical_role = $level;
        }
        Cache::forget('department_managers:cache');

        return true;
    }

    /**
     * Resolve cached session user into an Authenticatable model or DTO.
     *
     * All services share this cache, and a service without an Employee model saves the session
     * without an emp_id. A service that has the model returns null for such an entry, so the token is
     * verified in full and the entry is replaced by a complete one.
     */
    protected function resolveCachedUser(array $cachedSession)
    {
        $empId = $cachedSession['emp_id'] ?? null;
        if (class_exists('App\Models\Employee')) {
            if (!$empId) {
                return null;
            }
            try {
                $employee = \App\Models\Employee::find($empId);
                if ($employee) {
                    return $employee;
                }
            } catch (\Throwable $e) {
                // Fall back to DTO
            }
        }

        $userData = $cachedSession['user'] ?? [];
        return new AuthenticatedUserDto($userData);
    }

    /**
     * Resolve user from database (read only lookup) or instantiate AuthenticatedUserDto.
     */
    protected function resolveUserEntity(string $email, array $claims)
    {
        if (class_exists('App\Models\Employee')) {
            try {
                $employee = \App\Models\Employee::where('email', $email)->first();
                if ($employee) {
                    $updated = false;
                    // Spec 0045 (AC-14): remember the row before the login writes a new department.
                    $before = (object) $employee->getAttributes();
                    if (!empty($claims['role']) && $employee->role !== $claims['role']) {
                        $employee->role = $claims['role'];
                        $updated = true;
                    }
                    if ($this->applyPositionLevel($employee, $claims['position_level'] ?? null)) {
                        $updated = true;
                    }
                    if (!empty($claims['department']) && $employee->department !== $claims['department']) {
                        $employee->department = $claims['department'];
                        $updated = true;
                    }
                    if (!empty($claims['branch']) && (empty($employee->branch) || $employee->branch !== $claims['branch'])) {
                        $employee->branch = $claims['branch'];
                        $updated = true;
                    }
                    if (!empty($claims['branch_id']) && (empty($employee->branch_id) || (int)$employee->branch_id !== (int)$claims['branch_id'])) {
                        $employee->branch_id = (int)$claims['branch_id'];
                        $updated = true;
                    }
                    if ($updated) {
                        $employee->save();
                        if (!empty($before->is_ticketing_employee)) {
                            \Ticketing\Auth\Access\TicketingAccess::handleDepartmentChange($before, $employee->department, 'login');
                            $employee->refresh();
                        }
                    }
                    return $employee;
                }

                // Spec 0045 (AC-9): first login inserts with is_ticketing_employee false (column default).
                $newEmp = new \App\Models\Employee();
                $newEmp->email = $email;
                $newEmp->first_name = $claims['first_name'] ?? '';
                $newEmp->last_name = $claims['last_name'] ?? '';
                $newEmp->role = $claims['role'] ?? 'service';
                if (($claims['position_level'] ?? null) === 'Manager') {
                    $newEmp->position_level = 'Manager';
                }
                $newEmp->department = $claims['department'] ?? null;
                $newEmp->branch = $claims['branch'] ?? null;
                $newEmp->branch_id = is_numeric($claims['branch_id'] ?? null) ? (int)$claims['branch_id'] : null;
                $newEmp->is_active = true;
                $newEmp->password_hash = '';
                $newEmp->password_change_at = now();
                $newEmp->last_synced_at = now();
                $newEmp->save();
                return $newEmp;
            } catch (\Throwable $e) {
                // If database query fails, fall back to DTO
            }
        }

        // Return pure DTO when model does not exist or record is not in database
        return new AuthenticatedUserDto(array_merge($claims, [
            'email' => $email,
            'is_active' => true,
        ]));
    }

    /**
     * Local dev user fallback.
     */
    protected function resolveDevUser()
    {
        if (class_exists('App\Models\Employee')) {
            try {
                $employee = \App\Models\Employee::where('role', 'superadmin')->first();
                if ($employee) {
                    return $employee;
                }
            } catch (\Throwable $e) {
                // Fall back to DTO
            }
        }

        return new AuthenticatedUserDto([
            'emp_id' => 1,
            'id' => 1,
            'email' => 'superadmin@hospital.com',
            'first_name' => 'Super',
            'last_name' => 'Admin',
            'name' => 'Super Admin',
            'role' => 'superadmin',
            'department' => 'superadmin',
            'is_active' => true,
        ]);
    }
}

