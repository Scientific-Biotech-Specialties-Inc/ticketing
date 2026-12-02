<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Which customer accounts share one hospital, so every login of a hospital can read and post in
 * the chat of any ticket its logins filed.
 *
 * Asks customer-service (customers/{id}/hospital) and caches the answer per client id for 60
 * seconds. ticket-service clears only its own cache, so this short TTL is what picks up a new or
 * deactivated account here. When customer-service cannot answer, the caller is scoped to their own
 * id only (fail closed) and that fallback is not cached.
 */
class HospitalScope
{
    public const CACHE_PREFIX = 'messaging_hospital_scope:';
    public const TTL_SECONDS = 60;

    /** @var array<int, array> per request memo */
    private array $memo = [];

    /**
     * @return array{organization_id:?int, members:array<int, array{client_id:int, email:?string, status:bool}>}
     */
    public function lookup(int $clientId): array
    {
        if (isset($this->memo[$clientId])) {
            return $this->memo[$clientId];
        }

        $key = self::CACHE_PREFIX . $clientId;
        try {
            $cached = Cache::get($key);
        } catch (\Throwable $e) {
            $cached = null;
        }
        if (is_array($cached)) {
            return $this->memo[$clientId] = $cached;
        }

        try {
            $response = Http::acceptJson()
                ->timeout((int) config('services.customer.timeout', 5))
                ->withHeaders(['X-Internal-Secret' => (string) config('services.internal.secret', '')])
                ->get(rtrim((string) config('services.customer.url'), '/') . "/api/internal/customers/{$clientId}/hospital");

            if (!$response->successful()) {
                throw new \RuntimeException('customer-service answered ' . $response->status());
            }

            $result = [
                'organization_id' => $response->json('organization_id') !== null ? (int) $response->json('organization_id') : null,
                'members' => array_values(array_map(fn ($m) => [
                    'client_id' => (int) ($m['client_id'] ?? 0),
                    'email' => $m['email'] ?? null,
                    'status' => (bool) ($m['status'] ?? true),
                ], (array) $response->json('members', []))),
            ];
        } catch (\Throwable $e) {
            Log::warning('Hospital scope lookup failed; scoping the customer to their own account', [
                'client_id' => $clientId,
                'error' => $e->getMessage(),
            ]);

            // Memoized for this request only; never written to the cache.
            return $this->memo[$clientId] = ['organization_id' => null, 'members' => []];
        }

        try {
            Cache::put($key, $result, self::TTL_SECONDS);
        } catch (\Throwable $e) {
            Log::warning('Hospital scope cache write failed', ['client_id' => $clientId, 'error' => $e->getMessage()]);
        }

        return $this->memo[$clientId] = $result;
    }

    /** @return array<int, int> every account of the caller's hospital, always including the caller */
    public function memberIds(int $clientId): array
    {
        $ids = array_map(fn ($m) => (int) $m['client_id'], $this->lookup($clientId)['members']);
        $ids[] = $clientId;

        return array_values(array_unique($ids));
    }

    /** @return array<int, int> active accounts; an unlinked caller counts as their own only member */
    public function activeMemberIds(int $clientId): array
    {
        $members = $this->lookup($clientId)['members'];
        if ($members === []) {
            return [$clientId];
        }

        return array_values(array_map(
            fn ($m) => (int) $m['client_id'],
            array_filter($members, fn ($m) => (bool) $m['status'])
        ));
    }

    /** True when $ownerId is the caller or another account of the caller's hospital. */
    public function sharesHospital(int $clientId, int $ownerId): bool
    {
        return $ownerId === $clientId || in_array($ownerId, $this->memberIds($clientId), true);
    }
}
