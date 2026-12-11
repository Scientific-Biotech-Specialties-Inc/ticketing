<?php

namespace App\Services;

use App\Events\TicketChanged;
use App\Exceptions\TicketLimitConfigurationUnavailableException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class TicketConfigurationService
{
    /**
     * Operational baseline defaults.
     */
    public const DEFAULT_WINDOWS = [
        'reopenEnabled' => true,
        'reopenWindowDays' => 2,
        'autoCloseEnabled' => true,
        'autoCloseWindowDays' => 2,
        'reassignmentLimitEnabled' => false,
        'maxReassignmentRequests' => 3,
    ];

    public const DEFAULT_ROUTING = [
        'new_ticket' => ['role_cs'],
        'new_message' => ['contextual_assigned'],
        'overdue_ticket' => ['role_cs'],
    ];

    public const DEFAULT_LIMITS = [
        'isUnlimited' => true,
        'limit' => 5,
    ];

    public const DEFAULT_NUMBER_FORMAT = [
        'prefix' => 'TKT',
        'includeBranchCode' => false,
        'dateSegment' => 'none',
        'digitLength' => 4,
    ];

    public const DEFAULT_DEFAULTS = [
        'status' => 'Open',
        'priority' => 'Low',
        'slaPolicy' => 'Standard SLA',
    ];

    public const DEFAULT_TRANSITIONS = [
        'Open' => [
            'allowed' => ['In Progress (CS-owned)', 'Assigned', 'In Progress (Employee-owned)', 'On Hold/Pending', 'Closed', 'Cancelled', 'Escalated'],
            'type' => 'editable',
            'description' => 'Initial ticket state upon customer or internal creation.',
        ],
        'In Progress (CS-owned)' => [
            'allowed' => ['On Hold/Pending', 'Assigned', 'Resolved', 'Closed', 'Cancelled', 'Escalated'],
            'type' => 'editable',
            'description' => 'Ticket being triaged or actively handled directly by Customer Service.',
        ],
        'Assigned' => [
            'allowed' => ['Reassigned', 'In Progress (Employee-owned)', 'Assigned', 'On Hold/Pending', 'Escalated'],
            'type' => 'editable',
            'description' => 'Ticket dispatched to an engineer/technician and awaiting their acceptance.',
        ],
        'Reassigned' => [
            'allowed' => ['In Progress (Employee-owned)', 'Assigned', 'On Hold/Pending', 'Escalated'],
            'type' => 'editable',
            'description' => 'Ticket reassignment requested or approved for re-dispatch.',
        ],
        'In Progress (Employee-owned)' => [
            'allowed' => ['On Hold/Pending', 'Reassigned', 'Resolved', 'Assigned', 'Closed', 'Escalated'],
            'type' => 'editable',
            'description' => 'Service engineer has accepted the assignment and is actively working on the machine.',
        ],
        'Resolved' => [
            'allowed' => ['Closed', 'In Progress (Employee-owned)', 'Reopened'],
            'type' => 'editable',
            'description' => 'Work is marked complete with proof of completion pending evaluation.',
        ],
        'Closed' => [
            'allowed' => ['Reopened'],
            'type' => 'editable',
            'caption' => 'Reopening is permitted only within the configured reopen window (e.g. 48h after resolution).',
            'description' => 'Final confirmed state. Can transition to Reopened within the allowed reopen window.',
        ],
        'Reopened' => [
            'allowed' => ['In Progress (CS-owned)'],
            'type' => 'fixed',
            'caption' => 'Automatic transition: Reopened tickets immediately route to Customer Service (CS-owned). This transition is system-automated and non-editable.',
            'description' => 'Ticket reopened by customer within window; routes automatically to CS.',
        ],
        'On Hold/Pending' => [
            'allowed' => [],
            'type' => 'contextual',
            'caption' => 'Contextual transition: Resumes back to whichever In Progress state it came from (CS-owned or Employee-owned). This is contextual rather than a fixed pair, so it is non-editable.',
            'description' => 'Ticket paused awaiting parts, customer feedback, or external dependency.',
        ],
        'Cancelled' => [
            'allowed' => [],
            'type' => 'terminal',
            'caption' => 'Terminal status: No further transitions permitted from Cancelled.',
            'description' => 'Ticket discarded or cancelled before assignment.',
        ],
        'Escalated' => [
            'allowed' => ['Assigned', 'In Progress (Employee-owned)', 'In Progress (CS-owned)', 'Resolved', 'Closed'],
            'type' => 'editable',
            'description' => 'Ticket escalated to supervisory or department leadership.',
        ],
    ];

    private const TRANSITIONS_CACHE_KEY = 'ticket:config:transitions';

    /**
     * Holds only rules that really came from configuration-service (never the defaults), so a
     * caller that must not run on a guess can tell an outage apart from a live config.
     */
    private const TRANSITIONS_LIVE_CACHE_KEY = 'ticket:config:transitions:live';

    private const DEFAULTS_CACHE_KEY = 'ticket:config:defaults';

    private const LIMIT_CACHE_KEY = 'ticket:config:limits';

    private const LIMIT_LAST_KNOWN_GOOD_KEY = 'ticket:config:limits:last-known-good';

    /**
     * Default SLA working hours (mirrors configuration-service 'business_hours').
     * workingDays uses ISO-8601 numbering: 1 = Monday ... 7 = Sunday.
     */
    public const DEFAULT_BUSINESS_HOURS = [
        'enabled' => true,
        'timezone' => 'Asia/Manila',
        'startTime' => '08:00',
        'endTime' => '17:00',
        'workingDays' => [1, 2, 3, 4, 5],
        'holidays' => [],
    ];

    /**
     * Automatic step up from team lead to branch admin (mirrors configuration-service
     * 'escalation_step_up'). Priorities are keyed by name here; configuration-service stores them
     * keyed by priority id, and normalizeEscalationStepUp() resolves the names when it falls back.
     */
    public const DEFAULT_ESCALATION_STEP_UP = [
        'enabled' => true,
        'reminder_percent' => 75,
        'priorities' => [
            'Critical' => ['minutes' => 60, 'clock' => 'wall'],
            'High' => ['minutes' => 240, 'clock' => 'wall'],
            'Medium' => ['minutes' => 480, 'clock' => 'business'],
            'Low' => ['minutes' => 1440, 'clock' => 'business'],
        ],
        'fallback' => ['minutes' => 480, 'clock' => 'business'],
        'branches' => [],
    ];

    private const ESCALATION_STEP_UP_CACHE_KEY = 'ticket:config:escalation_step_up';

    /**
     * The step up windows, from configuration-service (cached), or the code defaults when it is
     * unreachable. Always returns priorities keyed by priority id.
     */
    public static function getEscalationStepUpConfig(): array
    {
        try {
            return Cache::remember(self::ESCALATION_STEP_UP_CACHE_KEY, 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(5)->get("{$configUrl}/api/ticket-configurations/escalation_step_up");
                if (!$response->successful()) {
                    throw new \RuntimeException('HTTP ' . $response->status());
                }
                $json = $response->json();

                return self::normalizeEscalationStepUp((array) ($json['value'] ?? $json));
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch escalation step up configuration from configuration-service: ' . $e->getMessage());

            return self::normalizeEscalationStepUp(self::DEFAULT_ESCALATION_STEP_UP);
        }
    }

    /**
     * Fill gaps with defaults and turn priority name keys into priority ids.
     */
    public static function normalizeEscalationStepUp(array $value): array
    {
        $defaults = self::DEFAULT_ESCALATION_STEP_UP;
        $entry = function ($raw, array $fallback): array {
            $raw = is_array($raw) ? $raw : [];
            $minutes = (int) ($raw['minutes'] ?? $fallback['minutes']);
            $clock = in_array($raw['clock'] ?? null, ['wall', 'business'], true) ? $raw['clock'] : $fallback['clock'];

            return ['minutes' => $minutes > 0 ? $minutes : $fallback['minutes'], 'clock' => $clock];
        };

        $fallback = $entry($value['fallback'] ?? null, $defaults['fallback']);
        $priorityIds = [];
        try {
            $priorityIds = DB::table('ticket_priorities')->pluck('priority_ID', 'priority_name')
                ->mapWithKeys(fn ($id, $name) => [strtolower(trim((string) $name)) => (int) $id])->all();
        } catch (\Throwable $e) {
            // Without the table, name keys cannot be resolved; those entries fall back.
        }
        $byId = function (array $priorities) use ($priorityIds, $entry, $fallback): array {
            $out = [];
            foreach ($priorities as $key => $raw) {
                $id = ctype_digit((string) $key) ? (int) $key : ($priorityIds[strtolower(trim((string) $key))] ?? 0);
                if ($id > 0) {
                    $out[$id] = $entry($raw, $fallback);
                }
            }

            return $out;
        };

        $percent = (int) ($value['reminder_percent'] ?? $defaults['reminder_percent']);

        $branches = [];
        foreach ((array) ($value['branches'] ?? []) as $branchId => $branch) {
            if ((int) $branchId <= 0 || !is_array($branch)) {
                continue;
            }
            $branches[(int) $branchId] = [
                'enabled' => array_key_exists('enabled', $branch) ? (bool) $branch['enabled'] : null,
                'priorities' => $byId((array) ($branch['priorities'] ?? [])),
            ];
        }

        return [
            'enabled' => (bool) ($value['enabled'] ?? $defaults['enabled']),
            'reminder_percent' => $percent >= 1 && $percent <= 99 ? $percent : $defaults['reminder_percent'],
            'priorities' => $byId((array) ($value['priorities'] ?? $defaults['priorities'])),
            'fallback' => $fallback,
            'branches' => $branches,
        ];
    }

    /**
     * Retrieve the SLA business hours configuration (who counts SLA minutes, and in which timezone).
     */
    public static function getBusinessHoursConfig(): array
    {
        try {
            return Cache::remember('ticket:config:business_hours', 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(5)->get("{$configUrl}/api/ticket-configurations/business_hours");

                if (!$response->successful()) {
                    return self::DEFAULT_BUSINESS_HOURS;
                }

                $json = $response->json();
                $val = (array) ($json['value'] ?? $json);
                $timezone = (string) ($val['timezone'] ?? self::DEFAULT_BUSINESS_HOURS['timezone']);
                if (!in_array($timezone, \DateTimeZone::listIdentifiers(), true)) {
                    $timezone = self::DEFAULT_BUSINESS_HOURS['timezone'];
                }
                $days = array_values(array_filter(
                    array_map('intval', (array) ($val['workingDays'] ?? [1, 2, 3, 4, 5])),
                    fn ($d) => $d >= 1 && $d <= 7
                ));

                return [
                    'enabled' => (bool) ($val['enabled'] ?? true),
                    'timezone' => $timezone,
                    'startTime' => (string) ($val['startTime'] ?? '08:00'),
                    'endTime' => (string) ($val['endTime'] ?? '17:00'),
                    'workingDays' => $days ?: [1, 2, 3, 4, 5],
                    'holidays' => is_array($val['holidays'] ?? null) ? $val['holidays'] : [],
                ];
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch business hours configuration from configuration-service: ' . $e->getMessage());
            return self::DEFAULT_BUSINESS_HOURS;
        }
    }

    /**
     * Retrieve the active ticket reopen & auto-close windows configuration.
     * Caches in Redis for performance with non-blocking fallback to configuration-service.
     */
    public static function getWindowConfig(): array
    {
        try {
            return Cache::remember('ticket:config:windows', 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(15)->get("{$configUrl}/api/ticket-configurations/windows");

                if ($response->successful()) {
                    $json = $response->json();
                    $val = $json['value'] ?? $json;

                    return [
                        'reopenEnabled' => (bool) ($val['reopenEnabled'] ?? true),
                        'reopenWindowDays' => (int) ($val['reopenWindowDays'] ?? 2),
                        'autoCloseEnabled' => (bool) ($val['autoCloseEnabled'] ?? true),
                        'autoCloseWindowDays' => (int) ($val['autoCloseWindowDays'] ?? 2),
                        'reassignmentLimitEnabled' => (bool) ($val['reassignmentLimitEnabled'] ?? false),
                        'maxReassignmentRequests' => max(1, (int) ($val['maxReassignmentRequests'] ?? 3)),
                    ];
                }

                return self::DEFAULT_WINDOWS;
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch window configuration from configuration-service: ' . $e->getMessage());
            return self::DEFAULT_WINDOWS;
        }
    }

    /**
     * Maximum number of attachments allowed on one ticket submission (file_limits.maxFileCount).
     * attachment-service only checks the count per upload request, and the ticket form uploads
     * files one by one for scanning, so the ticket endpoints must enforce the total themselves.
     */
    public static function getMaxFileCount(): int
    {
        $default = 5;
        try {
            return (int) Cache::remember('ticket:config:file_limits:max_count', 300, function () use ($default) {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(5)->get("{$configUrl}/api/ticket-configurations/file_limits");
                if ($response->successful()) {
                    $json = $response->json();
                    $val = $json['value'] ?? $json;
                    $count = (int) ($val['maxFileCount'] ?? 0);
                    return $count > 0 ? $count : $default;
                }
                return $default;
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch file limits from configuration-service: ' . $e->getMessage());
            return $default;
        }
    }

    /**
     * Clear the Redis cached window configuration.
     */
    public static function clearCache(): void
    {
        try {
            Cache::forget('ticket:config:windows');
        } catch (\Throwable $e) {
            Log::warning('Failed to clear ticket window cache: ' . $e->getMessage());
        }
    }

    public static function clearWindowsCache(): void
    {
        self::clearCache();
    }

    private static function getInternalHeaders($user = null): array
    {
        $headers = [
            'Accept' => 'application/json',
            'X-Internal-Call' => 'ticket-service',
            'X-Internal-Token' => (string) env('INTERNAL_TOKEN', ''),
        ];
        if ($user) {
            $headers['X-User-Id'] = (string) ($user->emp_id ?? $user->id ?? '');
            $headers['X-User-Role'] = (string) ($user->role ?? 'superadmin');
        }
        return $headers;
    }

    /**
     * Forward window configuration updates to configuration-service.
     */
    public static function updateWindowConfig(array $payload, $user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->put("{$configUrl}/api/ticket-configurations/windows", $payload);

        if (!$response->successful()) {
            $errorData = $response->json();
            throw new \InvalidArgumentException($errorData['message'] ?? 'Failed to update window configuration.');
        }

        self::clearCache();

        $json = $response->json();
        $val = $json['value'] ?? $json;
        $updated = [
            'reopenEnabled' => (bool) ($val['reopenEnabled'] ?? true),
            'reopenWindowDays' => (int) ($val['reopenWindowDays'] ?? 2),
            'autoCloseEnabled' => (bool) ($val['autoCloseEnabled'] ?? true),
            'autoCloseWindowDays' => (int) ($val['autoCloseWindowDays'] ?? 2),
            'reassignmentLimitEnabled' => (bool) ($val['reassignmentLimitEnabled'] ?? false),
            'maxReassignmentRequests' => max(1, (int) ($val['maxReassignmentRequests'] ?? 3)),
        ];
        Cache::put('ticket:config:windows', $updated, 300);

        // Dispatch Reverb event for real-time subscribers
        try {
            event(new TicketChanged([
                'type' => 'config',
                'section' => 'windows',
                'data' => $updated,
            ]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting TicketChanged failed: ' . $e->getMessage());
        }

        return $updated;
    }

    /**
     * Retrieve the max-open-ticket policy. Remote reads are bounded and happen
     * before requester locks. Failed reads use only a durable last-known-good
     * policy; without one, ticket creation fails closed.
     */
    public static function getLimitConfig(): array
    {
        try {
            $cached = Cache::get(self::LIMIT_CACHE_KEY);
            if (is_array($cached)) {
                return self::normalizeLimitConfig($cached);
            }
        } catch (\Throwable $e) {
            Log::warning('Failed to read cached ticket limit configuration: ' . $e->getMessage());
        }

        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $response = Http::connectTimeout(1)
                ->timeout(1)
                ->get("{$configUrl}/api/ticket-configurations/limits");

            if ($response->successful()) {
                $json = $response->json();
                $value = is_array($json) ? ($json['value'] ?? $json) : null;
                if (!is_array($value)) {
                    throw new \UnexpectedValueException('Configuration service returned an invalid ticket limit policy.');
                }

                $config = self::normalizeLimitConfig($value);
                self::storeLimitConfig($config);

                return $config;
            }

            Log::warning("Failed to fetch ticket limit configuration: HTTP {$response->status()}.");
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch ticket limit configuration: ' . $e->getMessage());
        }

        $lastKnownGood = self::getLastKnownGoodLimitConfig();
        if ($lastKnownGood !== null) {
            try {
                Cache::put(self::LIMIT_CACHE_KEY, $lastKnownGood, 300);
            } catch (\Throwable $e) {
                Log::warning('Failed to refresh cached ticket limit configuration: ' . $e->getMessage());
            }

            return $lastKnownGood;
        }

        throw new TicketLimitConfigurationUnavailableException();
    }

    public static function updateLimitConfig(array $payload, $user = null): array
    {
        return self::writeLimitConfig('put', $payload, $user);
    }

    public static function resetLimitConfig($user = null): array
    {
        return self::writeLimitConfig('post', null, $user);
    }

    private static function writeLimitConfig(string $method, ?array $payload, $user): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $internalToken = (string) env('INTERNAL_TOKEN', '');
        if ($internalToken === '') {
            throw new \RuntimeException('Internal service authentication is not configured.');
        }

        $headers = [
            'Accept' => 'application/json',
            'X-Internal-Call' => 'ticket-service',
            'X-Internal-Token' => $internalToken,
        ];
        if ($user) {
            $headers['X-User-Id'] = (string) ($user->emp_id ?? $user->id ?? '');
        }

        $request = Http::connectTimeout(2)->timeout(5)->withHeaders($headers);
        $url = "{$configUrl}/api/ticket-configurations/limits" . ($method === 'post' ? '/reset' : '');
        $response = $method === 'post'
            ? $request->post($url)
            : $request->put($url, $payload ?? []);

        if (!$response->successful()) {
            throw new \InvalidArgumentException(
                $response->json('message') ?? 'Failed to update max open tickets configuration.'
            );
        }

        $updated = self::normalizeLimitConfig($response->json('value') ?? $response->json());
        self::storeLimitConfig($updated);

        return $updated;
    }

    private static function storeLimitConfig(array $config): void
    {
        try {
            Cache::put(self::LIMIT_CACHE_KEY, $config, 300);
            Cache::forever(self::LIMIT_LAST_KNOWN_GOOD_KEY, $config);
        } catch (\Throwable $e) {
            Log::warning('Failed to persist ticket limit configuration cache: ' . $e->getMessage());
        }
    }

    private static function getLastKnownGoodLimitConfig(): ?array
    {
        try {
            $config = Cache::get(self::LIMIT_LAST_KNOWN_GOOD_KEY);

            return is_array($config) ? self::normalizeLimitConfig($config) : null;
        } catch (\Throwable $e) {
            Log::warning('Failed to read last-known-good ticket limit configuration: ' . $e->getMessage());

            return null;
        }
    }

    private static function normalizeLimitConfig(array $config): array
    {
        $limit = filter_var($config['limit'] ?? null, FILTER_VALIDATE_INT);
        if (
            !array_key_exists('isUnlimited', $config)
            || !is_bool($config['isUnlimited'])
            || $limit === false
            || $limit < 1
            || $limit > 1000
        ) {
            throw new \UnexpectedValueException('Invalid max-open-ticket policy received from configuration service.');
        }

        return [
            'isUnlimited' => $config['isUnlimited'],
            'limit' => $limit,
        ];
    }

    /**
     * Retrieve active notification recipient routing.
     * Caches in Redis for performance with fallback to configuration-service.
     */
    public static function getRoutingConfig(): array
    {
        try {
            return Cache::remember('ticket:config:routing', 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(3)->get("{$configUrl}/api/ticket-configurations/routing");

                if ($response->successful()) {
                    $json = $response->json();
                    $val = $json['value'] ?? $json;

                    return [
                        'new_ticket' => is_array($val['new_ticket'] ?? null) && count($val['new_ticket']) > 0
                            ? $val['new_ticket']
                            : self::DEFAULT_ROUTING['new_ticket'],
                        'new_message' => is_array($val['new_message'] ?? null) && count($val['new_message']) > 0
                            ? $val['new_message']
                            : self::DEFAULT_ROUTING['new_message'],
                        'overdue_ticket' => is_array($val['overdue_ticket'] ?? null) && count($val['overdue_ticket']) > 0
                            ? $val['overdue_ticket']
                            : self::DEFAULT_ROUTING['overdue_ticket'],
                    ];
                }

                return self::DEFAULT_ROUTING;
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch recipient routing from configuration-service: ' . $e->getMessage());
            return self::DEFAULT_ROUTING;
        }
    }

    /**
     * Clear the Redis cached routing configuration.
     */
    public static function clearRoutingCache(): void
    {
        try {
            Cache::forget('ticket:config:routing');
        } catch (\Throwable $e) {
            Log::warning('Failed to clear ticket routing cache: ' . $e->getMessage());
        }
    }

    /**
     * Forward routing updates to configuration-service.
     */
    public static function updateRoutingConfig(array $payload, $user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(5)
            ->withHeaders($headers)
            ->put("{$configUrl}/api/ticket-configurations/routing", $payload);

        if (!$response->successful()) {
            $errorData = $response->json();
            $msg = $errorData['message'] ?? 'Failed to update recipient routing.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearRoutingCache();

        $updated = self::getRoutingConfig();

        // Dispatch Reverb event for real-time subscribers
        try {
            event(new TicketChanged([
                'type' => 'config',
                'section' => 'routing',
                'data' => $updated,
            ]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting TicketChanged failed: ' . $e->getMessage());
        }

        return $updated;
    }

    /**
     * Reset recipient routing to defaults.
     */
    public static function resetRoutingConfig($user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(5)
            ->withHeaders($headers)
            ->post("{$configUrl}/api/ticket-configurations/routing/reset");

        self::clearRoutingCache();

        $defaults = self::DEFAULT_ROUTING;

        try {
            event(new TicketChanged([
                'type' => 'config',
                'section' => 'routing',
                'data' => $defaults,
            ]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting TicketChanged failed: ' . $e->getMessage());
        }

        return $defaults;
    }

    /**
     * Retrieve company information.
     */
    public static function getCompanyInfo(): array
    {
        try {
            return Cache::remember('ticket:config:company_info', 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(3)->get("{$configUrl}/api/ticket-configurations/company-info");
                if ($response->successful()) {
                    $json = $response->json();
                    return $json['value'] ?? $json;
                }
                return [];
            });
        } catch (\Throwable $e) {
            Log::warning('Failed fetching company info: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * Update company information forwarding to configuration-service.
     */
    public static function updateCompanyInfo(array $payload, $user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(5)->withHeaders($headers)->put("{$configUrl}/api/ticket-configurations/company-info", $payload);
        if (!$response->successful()) {
            throw new \InvalidArgumentException($response->json('message') ?? 'Failed to update company info.');
        }

        Cache::forget('ticket:config:company_info');
        return $response->json('value') ?? $response->json();
    }

    /**
     * Retrieve system status.
     */
    public static function getSystemStatus(): string
    {
        try {
            return Cache::remember('ticket:config:system_status', 60, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(3)->get("{$configUrl}/api/ticket-configurations/system-status");
                if ($response->successful()) {
                    $json = $response->json();
                    return $json['status'] ?? $json['value']['status'] ?? 'Operational';
                }
                return 'Operational';
            });
        } catch (\Throwable $e) {
            Log::warning('Failed fetching system status: ' . $e->getMessage());
            return 'Operational';
        }
    }

    /**
     * Update system status forwarding to configuration-service.
     */
    public static function updateSystemStatus(string $status, $user = null): string
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(5)->withHeaders($headers)->put("{$configUrl}/api/ticket-configurations/system-status", ['status' => $status]);
        if (!$response->successful()) {
            throw new \InvalidArgumentException($response->json('message') ?? 'Failed to update system status.');
        }

        Cache::forget('ticket:config:system_status');
        return $response->json('status') ?? $status;
    }

    /**
     * Determine whether predictive analytics features are globally enabled.
     */
    public static function isPredictiveAnalyticsEnabled(): bool
    {
        $cacheKey = 'ticket:config:predictive_analytics';
        $fallbackKey = 'ticket:config:predictive_analytics:last_known_good';

        try {
            $cached = Cache::get($cacheKey);
            if ($cached !== null) {
                return (bool) (is_array($cached) ? ($cached['enabled'] ?? true) : $cached);
            }

            $configUrl = rtrim((string) env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000'), '/');
            $response = Http::timeout(3)->get("{$configUrl}/api/ticket-configurations/predictive-analytics");
            if ($response->successful()) {
                $json = $response->json();
                $enabled = (bool) ($json['enabled'] ?? $json['value']['enabled'] ?? true);
                Cache::put($cacheKey, ['enabled' => $enabled], 60);
                Cache::forever($fallbackKey, $enabled ? 1 : 0);
                return $enabled;
            }
        } catch (\Throwable $e) {
            Log::warning('Failed fetching predictive_analytics config: ' . $e->getMessage());
        }

        $fallback = Cache::get($fallbackKey);
        return $fallback === null ? true : (bool) $fallback;
    }

    /**
     * Retrieve log level.
     */
    public static function getLogLevel(): string
    {
        try {
            return Cache::remember('ticket:config:log_level', 60, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(3)->get("{$configUrl}/api/ticket-configurations/log-level");
                if ($response->successful()) {
                    $json = $response->json();
                    return $json['level'] ?? $json['value']['level'] ?? 'Info';
                }
                return 'Info';
            });
        } catch (\Throwable $e) {
            Log::warning('Failed fetching log level: ' . $e->getMessage());
            return 'Info';
        }
    }

    /**
     * Update log level forwarding to configuration-service.
     */
    public static function updateLogLevel(string $level, $user = null): string
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(5)->withHeaders($headers)->put("{$configUrl}/api/ticket-configurations/log-level", ['level' => $level]);
        if (!$response->successful()) {
            throw new \InvalidArgumentException($response->json('message') ?? 'Failed to update log level.');
        }

        Cache::forget('ticket:config:log_level');
        return $response->json('level') ?? $level;
    }

    /**
     * Retrieve the active ticket number format configuration.
     * Cached in Redis for 300 seconds with graceful fallback to defaults.
     */
    public static function getNumberFormatConfig(): array
    {
        try {
            return Cache::remember('ticket:config:number_format', 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(15)->get("{$configUrl}/api/ticket-configurations/number_format");

                if ($response->successful()) {
                    $json = $response->json();
                    $val = $json['value'] ?? $json;

                    return [
                        'prefix' => strtoupper(trim($val['prefix'] ?? 'TKT')),
                        'includeBranchCode' => (bool) ($val['includeBranchCode'] ?? false),
                        'dateSegment' => in_array($val['dateSegment'] ?? '', ['none', 'YYYY', 'YYYYMM', 'YYYYMMDD'], true)
                            ? $val['dateSegment']
                            : 'none',
                        'digitLength' => max(3, min(8, (int) ($val['digitLength'] ?? 4))),
                    ];
                }

                return self::DEFAULT_NUMBER_FORMAT;
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch number format configuration from configuration-service: ' . $e->getMessage());
            return self::DEFAULT_NUMBER_FORMAT;
        }
    }

    /**
     * Update the ticket number format configuration in configuration-service.
     */
    public static function updateNumberFormatConfig(array $payload, $user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->put("{$configUrl}/api/ticket-configurations/number_format", $payload);

        if (!$response->successful()) {
            $msg = $response->json('message') ?? 'Failed to update ticket number format in configuration-service.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearNumberFormatCache();
        $json = $response->json();
        $val = $json['value'] ?? $json;
        $clean = [
            'prefix' => strtoupper(trim($val['prefix'] ?? $payload['prefix'] ?? 'TKT')),
            'includeBranchCode' => (bool) ($val['includeBranchCode'] ?? $payload['includeBranchCode'] ?? false),
            'dateSegment' => in_array($val['dateSegment'] ?? $payload['dateSegment'] ?? '', ['none', 'YYYY', 'YYYYMM', 'YYYYMMDD'], true)
                ? ($val['dateSegment'] ?? $payload['dateSegment'])
                : 'none',
            'digitLength' => max(3, min(8, (int) ($val['digitLength'] ?? $payload['digitLength'] ?? 4))),
        ];
        Cache::put('ticket:config:number_format', $clean, 300);
        return $clean;
    }

    /**
     * Reset the ticket number format configuration to defaults.
     */
    public static function resetNumberFormatConfig($user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->post("{$configUrl}/api/ticket-configurations/number_format/reset");

        if (!$response->successful()) {
            $msg = $response->json('message') ?? 'Failed to reset ticket number format in configuration-service.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearNumberFormatCache();
        $json = $response->json();
        $val = $json['value'] ?? $json;
        $clean = [
            'prefix' => strtoupper(trim($val['prefix'] ?? 'TKT')),
            'includeBranchCode' => (bool) ($val['includeBranchCode'] ?? false),
            'dateSegment' => (string) ($val['dateSegment'] ?? 'none'),
            'digitLength' => (int) ($val['digitLength'] ?? 4),
        ];
        Cache::put('ticket:config:number_format', $clean, 300);
        return $clean;
    }

    /**
     * Clear the Redis cached ticket number format configuration.
     */
    public static function clearNumberFormatCache(): void
    {
        try {
            Cache::forget('ticket:config:number_format');
        } catch (\Throwable $e) {
            Log::warning('Failed to clear ticket number format cache: ' . $e->getMessage());
        }
    }

    /**
     * Retrieve the active ticket default values configuration (status, priority, SLA policy).
     * Cached in Redis for 300 seconds with graceful fallback to system defaults.
     */
    public static function getDefaultsConfig(): array
    {
        try {
            return Cache::remember(self::DEFAULTS_CACHE_KEY, 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(15)->get("{$configUrl}/api/ticket-configurations/defaults");

                if ($response->successful()) {
                    $json = $response->json();
                    $val = $json['value'] ?? $json;

                    return [
                        'status' => (string) ($val['status'] ?? 'Open'),
                        'priority' => (string) ($val['priority'] ?? 'Low'),
                        'slaPolicy' => (string) ($val['slaPolicy'] ?? 'Standard SLA'),
                    ];
                }

                return self::DEFAULT_DEFAULTS;
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch defaults configuration from configuration-service: ' . $e->getMessage());
            return self::DEFAULT_DEFAULTS;
        }
    }

    /**
     * Update the ticket defaults configuration in configuration-service.
     */
    public static function updateDefaultsConfig(array $payload, $user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->put("{$configUrl}/api/ticket-configurations/defaults", $payload);

        if (!$response->successful()) {
            $msg = $response->json('message') ?? 'Failed to update ticket defaults in configuration-service.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearDefaultsCache();
        $json = $response->json();
        $val = $json['value'] ?? $json;
        $clean = [
            'status' => (string) ($val['status'] ?? $payload['status'] ?? 'Open'),
            'priority' => (string) ($val['priority'] ?? $payload['priority'] ?? 'Low'),
            'slaPolicy' => (string) ($val['slaPolicy'] ?? $payload['slaPolicy'] ?? 'Standard SLA'),
        ];
        Cache::put(self::DEFAULTS_CACHE_KEY, $clean, 300);
        return $clean;
    }

    /**
     * Reset the ticket defaults configuration to system defaults.
     */
    public static function resetDefaultsConfig($user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->post("{$configUrl}/api/ticket-configurations/defaults/reset");

        if (!$response->successful()) {
            $msg = $response->json('message') ?? 'Failed to reset ticket defaults in configuration-service.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearDefaultsCache();
        $json = $response->json();
        $val = $json['value'] ?? $json;
        $clean = [
            'status' => (string) ($val['status'] ?? 'Open'),
            'priority' => (string) ($val['priority'] ?? 'Low'),
            'slaPolicy' => (string) ($val['slaPolicy'] ?? 'Standard SLA'),
        ];
        Cache::put(self::DEFAULTS_CACHE_KEY, $clean, 300);
        return $clean;
    }

    /**
     * Clear the Redis cached ticket defaults configuration using non-blocking SCAN.
     */
    public static function clearDefaultsCache(): void
    {
        try {
            Cache::forget(self::DEFAULTS_CACHE_KEY);
            $cursor = 0;
            do {
                [$cursor, $keys] = \Illuminate\Support\Facades\Redis::scan($cursor, ['match' => '*ticket*defaults*', 'count' => 100]);
                if (!empty($keys)) {
                    \Illuminate\Support\Facades\Redis::del($keys);
                }
            } while ($cursor != 0);
        } catch (\Throwable $e) {
            Log::warning('Failed to clear ticket defaults cache: ' . $e->getMessage());
        }
    }

    /**
     * Retrieve the ticket state transition rules configuration.
     */
    public static function getTransitionsConfig(): array
    {
        try {
            return Cache::remember(self::TRANSITIONS_CACHE_KEY, 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(15)->get("{$configUrl}/api/ticket-configurations/transitions");

                if ($response->successful()) {
                    $json = $response->json();
                    $val = $json['value'] ?? $json;
                    if (is_array($val) && !empty($val)) {
                        return $val;
                    }
                }

                return self::DEFAULT_TRANSITIONS;
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch transitions configuration from configuration-service: ' . $e->getMessage());
            return self::DEFAULT_TRANSITIONS;
        }
    }

    /**
     * The live transition rules, or an exception. Never falls back to (or caches) the defaults:
     * moves into custom statuses use this, because the defaults know nothing about them.
     *
     * @throws \App\Exceptions\CustomStatusRulesUnavailableException
     */
    public static function fetchTransitionsConfigStrict(): array
    {
        try {
            $cached = Cache::get(self::TRANSITIONS_LIVE_CACHE_KEY);
            if (is_array($cached) && !empty($cached)) {
                return $cached;
            }
        } catch (\Throwable $e) {
            // Cache down: go straight to configuration-service.
        }

        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $response = Http::timeout(10)->get("{$configUrl}/api/ticket-configurations/transitions");
        } catch (\Throwable $e) {
            Log::warning('Transition rules unavailable for a custom status move: ' . $e->getMessage());
            throw new \App\Exceptions\CustomStatusRulesUnavailableException();
        }

        $json = $response->successful() ? $response->json() : null;
        $val = is_array($json) ? ($json['value'] ?? $json) : null;
        if (!is_array($val) || empty($val) || !self::looksLikeRules($val)) {
            Log::warning('Transition rules unavailable for a custom status move: HTTP ' . $response->status());
            throw new \App\Exceptions\CustomStatusRulesUnavailableException();
        }

        try {
            Cache::put(self::TRANSITIONS_LIVE_CACHE_KEY, $val, 300);
        } catch (\Throwable $e) {
        }

        return $val;
    }

    /** A rules map has at least one state row with an allowed list. */
    private static function looksLikeRules(array $value): bool
    {
        foreach ($value as $rule) {
            if (is_array($rule) && array_key_exists('allowed', $rule)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Forward transitions configuration updates to configuration-service.
     */
    public static function updateTransitionsConfig(array $payload, $user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->put("{$configUrl}/api/ticket-configurations/transitions", ['transitions' => $payload]);

        if (!$response->successful()) {
            $msg = $response->json('message') ?? 'Failed to update transitions configuration in configuration-service.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearTransitionsCache();
        $json = $response->json();
        $val = $json['value'] ?? $json;
        $rules = is_array($val) && !empty($val) ? $val : $payload;
        Cache::put(self::TRANSITIONS_CACHE_KEY, $rules, 300);
        Cache::put(self::TRANSITIONS_LIVE_CACHE_KEY, $rules, 300);

        try {
            event(new TicketChanged([
                'type' => 'config',
                'section' => 'transitions',
                'data' => $rules,
            ]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting TicketChanged failed: ' . $e->getMessage());
        }

        return $rules;
    }

    /**
     * Reset transitions configuration to system defaults.
     */
    public static function resetTransitionsConfig($user = null): array
    {
        $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
        $headers = self::getInternalHeaders($user);

        $response = Http::timeout(15)
            ->withHeaders($headers)
            ->post("{$configUrl}/api/ticket-configurations/transitions/reset");

        if (!$response->successful()) {
            $msg = $response->json('message') ?? 'Failed to reset transitions configuration in configuration-service.';
            throw new \InvalidArgumentException($msg);
        }

        self::clearTransitionsCache();
        $json = $response->json();
        $val = $json['value'] ?? $json;
        $rules = is_array($val) && !empty($val) ? $val : self::DEFAULT_TRANSITIONS;

        // The defaults know nothing about custom statuses: copy each active custom column from
        // its base again so they stay usable after a reset.
        $customs = app(CustomTicketStatusService::class);
        if (!empty($customs->active())) {
            $withCustoms = $customs->recopyActiveColumns($rules);
            if ($withCustoms !== $rules) {
                return self::updateTransitionsConfig($withCustoms, $user);
            }
        }

        Cache::put(self::TRANSITIONS_CACHE_KEY, $rules, 300);
        Cache::put(self::TRANSITIONS_LIVE_CACHE_KEY, $rules, 300);

        try {
            event(new TicketChanged([
                'type' => 'config',
                'section' => 'transitions',
                'data' => $rules,
            ]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting TicketChanged failed: ' . $e->getMessage());
        }

        return $rules;
    }

    /**
     * Clear the Redis cached transitions configuration.
     */
    public static function clearTransitionsCache(): void
    {
        try {
            Cache::forget(self::TRANSITIONS_CACHE_KEY);
            $cursor = 0;
            do {
                [$cursor, $keys] = \Illuminate\Support\Facades\Redis::scan($cursor, ['match' => '*ticket*transition*', 'count' => 100]);
                if (!empty($keys)) {
                    \Illuminate\Support\Facades\Redis::del($keys);
                }
            } while ($cursor != 0);
        } catch (\Throwable $e) {
            Log::warning('Failed to clear ticket transitions cache: ' . $e->getMessage());
        }
    }
}
