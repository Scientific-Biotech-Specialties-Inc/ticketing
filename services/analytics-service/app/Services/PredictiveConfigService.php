<?php

namespace App\Services;

use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Reads the global predictive_analytics toggle from configuration-service over HTTP
 * with short-lived Redis caching (invalidated by configuration-service on save/reset)
 * and a last-known-good fallback.
 */
class PredictiveConfigService
{
    public const CACHE_KEY = 'ticket:config:predictive_analytics';
    public const LAST_KNOWN_GOOD_KEY = 'analytics:config:predictive_analytics:last_known_good';

    public function isEnabled(): bool
    {
        try {
            $cached = Cache::get(self::CACHE_KEY);
            if ($cached !== null) {
                return (bool) (is_array($cached) ? ($cached['enabled'] ?? true) : $cached);
            }

            $configUrl = rtrim((string) env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000'), '/');
            $response = Http::timeout(3)->get("{$configUrl}/api/ticket-configurations/predictive-analytics");

            if ($response->successful()) {
                $json = $response->json();
                $enabled = (bool) ($json['enabled'] ?? $json['value']['enabled'] ?? true);
                Cache::put(self::CACHE_KEY, ['enabled' => $enabled], 60);
                Cache::forever(self::LAST_KNOWN_GOOD_KEY, $enabled ? 1 : 0);
                return $enabled;
            }
        } catch (\Throwable $e) {
            Log::warning('Failed fetching predictive_analytics config from configuration-service: ' . $e->getMessage());
        }

        $fallback = Cache::get(self::LAST_KNOWN_GOOD_KEY);
        if ($fallback !== null) {
            return (bool) $fallback;
        }

        return true;
    }

    public function disabledResponse(): JsonResponse
    {
        return response()->json([
            'status' => 'disabled',
            'code' => 'predictive_analytics_disabled',
            'message' => 'Predictive analytics is currently disabled by the system administrator.',
        ], 403);
    }
}
