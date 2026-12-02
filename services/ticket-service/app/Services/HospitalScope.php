<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Which customer accounts share one hospital, so every login of a hospital sees and acts on the
 * tickets any of its logins filed.
 *
 * The answer comes from customer-service (customers/{id}/hospital) and is cached per client id for
 * 300 seconds. When customer-service cannot answer, the caller is scoped to their own id only
 * (fail closed) and that fallback is not cached, so the next request tries again.
 *
 * The scope is always computed from the authenticated client id, never from request input.
 */
class HospitalScope
{
    public const CACHE_PREFIX = 'hospital_scope:';
    public const TTL_SECONDS = 300;

    /** @var array<int, array> per request memo, so one request asks the cache at most once per id */
    private array $memo = [];

    public function __construct(private readonly CustomerDirectoryClient $directory)
    {
    }

    /**
     * @return array{organization_id:?int, organization_name:?string, members:array<int, array{client_id:int, email:?string, status:bool, created_at:?string}>}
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
            $result = $this->directory->hospitalOf($clientId);
        } catch (\Throwable $e) {
            Log::warning('Hospital scope lookup failed; scoping the customer to their own account', [
                'client_id' => $clientId,
                'error' => $e->getMessage(),
            ]);

            // Memoized for this request only; never written to the cache.
            return $this->memo[$clientId] = $this->fallback();
        }

        try {
            Cache::put($key, $result, self::TTL_SECONDS);
        } catch (\Throwable $e) {
            Log::warning('Hospital scope cache write failed', ['client_id' => $clientId, 'error' => $e->getMessage()]);
        }

        return $this->memo[$clientId] = $result;
    }

    /**
     * Every account of the caller's hospital, active and inactive, always including the caller.
     *
     * @return array<int, int>
     */
    public function memberIds(int $clientId): array
    {
        $ids = array_map(fn ($m) => (int) $m['client_id'], $this->lookup($clientId)['members']);
        $ids[] = $clientId;

        return array_values(array_unique($ids));
    }

    /**
     * True when $ownerId is the caller or another account (active or inactive) of the caller's
     * hospital, i.e. the caller may act on what $ownerId filed.
     */
    public function sharesHospital(int $clientId, int $ownerId): bool
    {
        return $ownerId === $clientId || in_array($ownerId, $this->memberIds($clientId), true);
    }

    /**
     * Active accounts of the caller's hospital. An unlinked caller (or a failed lookup) counts as
     * their own only member.
     *
     * @return array<int, int>
     */
    public function activeMemberIds(int $clientId): array
    {
        $members = $this->lookup($clientId)['members'];
        if ($members === []) {
            return [$clientId];
        }

        return array_values(array_map(
            fn ($m) => (int) $m['client_id'],
            array_filter($members, fn ($m) => (bool) ($m['status'] ?? true))
        ));
    }

    public function organizationId(int $clientId): ?int
    {
        $id = $this->lookup($clientId)['organization_id'];

        return $id !== null ? (int) $id : null;
    }

    public function organizationName(int $clientId): ?string
    {
        return $this->lookup($clientId)['organization_name'] ?? null;
    }

    /** Email of a member account, when the caller's hospital includes it. */
    public function memberEmail(int $clientId, int $memberId): ?string
    {
        foreach ($this->lookup($clientId)['members'] as $member) {
            if ((int) $member['client_id'] === $memberId) {
                return $member['email'] ?? null;
            }
        }

        return null;
    }

    /**
     * Cache key part for data shared by the whole hospital: org_{id}, or client_{id} when the
     * account has no hospital.
     */
    public function scopeKey(int $clientId): string
    {
        $orgId = $this->organizationId($clientId);

        return $orgId !== null ? "org_{$orgId}" : "client_{$clientId}";
    }

    /** @param  array<int, int>  $clientIds */
    public function forget(array $clientIds): void
    {
        foreach (array_unique(array_map('intval', $clientIds)) as $id) {
            unset($this->memo[$id]);
            try {
                Cache::forget(self::CACHE_PREFIX . $id);
            } catch (\Throwable $e) {
                Log::warning('Hospital scope cache forget failed', ['client_id' => $id, 'error' => $e->getMessage()]);
            }
        }
    }

    /**
     * Clears the cached scope of every member of this account's hospital, using a fresh member
     * list from customer-service (the cached one may be missing a brand new account).
     */
    public function forgetHospitalOf(int $clientId): void
    {
        $ids = [$clientId];
        try {
            foreach ($this->directory->hospitalOf($clientId)['members'] as $member) {
                $ids[] = (int) $member['client_id'];
            }
        } catch (\Throwable $e) {
            Log::warning('Hospital scope forget could not load members; clearing the account only', [
                'client_id' => $clientId,
                'error' => $e->getMessage(),
            ]);
        }

        $this->forget($ids);
    }

    private function fallback(): array
    {
        return ['organization_id' => null, 'organization_name' => null, 'members' => []];
    }
}
