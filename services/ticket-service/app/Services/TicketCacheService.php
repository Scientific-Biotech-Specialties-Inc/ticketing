<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Redis;

class TicketCacheService
{
    /** Cache key for the intake form options (categories with their branch visibility). */
    public const FORM_OPTIONS_KEY = 'ticket_form_options_cache_v3';

    /** Cache version key for CS incoming/assigned queue pages, allowing O(1) invalidation without SCAN. */
    public const CS_INCOMING_VERSION_KEY = 'cs_incoming_cache_version';

    /**
     * Read the current CS incoming queue cache version for a branch scope ('all' when global).
     */
    public function csIncomingVersion(?string $branchScope = null): int
    {
        $scopeKey = $branchScope ?: 'all';
        try {
            $global = (int) Cache::get(self::CS_INCOMING_VERSION_KEY, 1);
            if ($scopeKey === 'all') {
                return $global;
            }
            $branch = (int) Cache::get(self::CS_INCOMING_VERSION_KEY . ':' . $scopeKey, 1);
            return $global + $branch;
        } catch (\Throwable $e) {
            return 1;
        }
    }

    /**
     * Bump the CS incoming queue cache version in O(1) instead of running Redis SCAN.
     */
    public function bumpCsIncomingVersion(?string $branchScope = null): void
    {
        try {
            if ($branchScope) {
                $key = self::CS_INCOMING_VERSION_KEY . ':' . $branchScope;
                Cache::put($key, ((int) Cache::get($key, 1)) + 1, 86400);
                // Also bump the unrestricted ('all') scope version used by Head of CS / Super Admin.
                $allKey = self::CS_INCOMING_VERSION_KEY . ':all';
                Cache::put($allKey, ((int) Cache::get($allKey, 1)) + 1, 86400);
                return;
            }
            $next = ((int) Cache::get(self::CS_INCOMING_VERSION_KEY, 1)) + 1;
            Cache::put(self::CS_INCOMING_VERSION_KEY, $next, 86400);
        } catch (\Throwable $e) {
            Log::warning('CS incoming cache version bump failed: ' . $e->getMessage());
        }
    }

    /**
     * Fast, targeted invalidation for newly created tickets (no Redis SCAN).
     * Avoids wiping admin/report caches and form options on every new ticket.
     */
    public function forgetCachesForNewTicket(int $ticketId, ?string $branchSlug = null): void
    {
        $this->forgetCustomerDashboardForTicket($ticketId);
        $this->bumpCsIncomingVersion($branchSlug);
        try {
            Cache::forget('cs_dashboard_counts');
        } catch (\Throwable $e) {
            Log::warning('CS dashboard counts cache clear failed: ' . $e->getMessage());
        }
    }

    /**
     * Drop the cached intake form options so a new or rescoped category shows on the next request.
     * Never throws: a cache outage must not fail the category write that triggered it.
     */
    public function forgetFormOptions(): void
    {
        try {
            Cache::forget(self::FORM_OPTIONS_KEY);
        } catch (\Throwable $e) {
            Log::warning('Form options cache invalidation failed: ' . $e->getMessage());
        }
    }

    /**
     * Clear all cached ticket statistics, dashboard feeds, and form options.
     *
     * Pass the changed ticket's id to also delete that customer's dashboard counts key
     * directly (spec 0038 AC-13), which works on any cache driver, not only Redis SCAN.
     */
    public function clearTicketCaches(?int $ticketId = null): void
    {
        if ($ticketId !== null) {
            $this->forgetCustomerDashboardForTicket($ticketId);
        }

        $this->bumpCsIncomingVersion();

        try {
            Cache::forget('cs_dashboard_counts');
            Cache::forget(self::FORM_OPTIONS_KEY);

            $redis = Redis::connection('cache');
            $prefix = config('cache.prefix') ?? 'laravel_cache';

            $patterns = [
                '*cs_incoming_tickets_*',
                '*cs_dashboard_recent_*',
                '*customer_dashboard_recent_*',
                '*customer_dashboard_counts_*',
                '*ticket_attachments_data_*',
                '*admin_dashboard_metrics_*',
                '*admin_reports_metrics_*',
                '*admin_emp_perf_*',
                '*admin_dept_perf_*',
            ];

            $driver = config('database.redis.client', 'phpredis');

            foreach ($patterns as $pattern) {
                if ($driver === 'phpredis') {
                    $client = $redis->client();
                    $iterator = null;
                    $loopCount = 0;
                    do {
                        $keys = $client->scan($iterator, $pattern, 100);
                        if ($keys === false) {
                            break;
                        }
                        if (!empty($keys)) {
                            foreach ($keys as $key) {
                                try {
                                    $client->del($key);
                                } catch (\Throwable $e) {}
                                $this->forgetCleanKey($key, $prefix);
                            }
                        }
                        $loopCount++;
                    } while ($iterator > 0 && $loopCount < 1000);
                } else {
                    $iterator = 0;
                    $loopCount = 0;
                    do {
                        $response = $redis->scan($iterator, ['match' => $pattern, 'count' => 100]);
                        $iterator = $response[0];
                        $keys = $response[1];
                        if (!empty($keys)) {
                            foreach ($keys as $key) {
                                try {
                                    $redis->del($key);
                                } catch (\Throwable $e) {}
                                $this->forgetCleanKey($key, $prefix);
                            }
                        }
                        $loopCount++;
                    } while ($iterator != 0 && $loopCount < 1000);
                }
            }
        } catch (\Exception $e) {
            Log::warning('Redis cache clearing failed: ' . $e->getMessage());
        }
    }

    /**
     * Direct key delete (never KEYS *) of the customer dashboard caches the ticket appears in: the
     * creator's own (client_{id}) and their hospital's (org_{id}), since a hospital shares tickets.
     */
    public function forgetCustomerDashboardForTicket(int $ticketId): void
    {
        try {
            $createdBy = \Illuminate\Support\Facades\DB::table('tickets')
                ->where('ticket_ID', $ticketId)
                ->where('is_internal', false)
                ->value('created_by');
            if ($createdBy) {
                $scopeKeys = ["client_{$createdBy}"];
                $orgId = app(HospitalScope::class)->organizationId((int) $createdBy);
                if ($orgId !== null) {
                    $scopeKeys[] = "org_{$orgId}";
                }
                foreach ($scopeKeys as $scopeKey) {
                    Cache::forget("customer_dashboard_counts_{$scopeKey}");
                    // The ticket list too, for the page sizes the customer screens request
                    // (dashboard 5, My Tickets 100), so the next realtime refresh is fresh.
                    foreach ([5, 10, 20, 50, 100, 200] as $limit) {
                        Cache::forget("customer_dashboard_recent_{$scopeKey}_{$limit}");
                    }
                }
            }
        } catch (\Throwable $e) {
            Log::warning('Customer dashboard cache clear failed: ' . $e->getMessage());
        }
    }

    /**
     * Clean cache key prefix and forget it from the Laravel cache store.
     */
    public function forgetCleanKey(string $key, string $prefix): void
    {
        $cleanKey = $key;
        if (strpos($key, ':') !== false) {
            $parts = explode(':', $key);
            $cleanKey = end($parts);
        } else {
            if (str_starts_with($key, $prefix)) {
                $cleanKey = substr($key, strlen($prefix));
            }
        }
        Cache::forget($cleanKey);
    }
}
