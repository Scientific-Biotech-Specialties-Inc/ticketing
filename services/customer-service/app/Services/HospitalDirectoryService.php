<?php

namespace App\Services;

use App\Models\Client;
use App\Models\CustomerOrganization;
use App\Models\RefreshToken;
use App\Support\OrganizationName;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Hospitals (customer_organizations) and their login accounts (clients) for other services.
 *
 * ticket-service and messaging-service never read these tables; they call the internal endpoints
 * backed by this class. A hospital's primary email is its oldest active account (by created_at),
 * falling back to its oldest account when none is active.
 */
class HospitalDirectoryService
{
    /**
     * The hospital of one account and every member account (active and inactive).
     *
     * @return array{organization_id:?int, organization_name:?string, members:array<int, array>}|null  null when the account does not exist
     */
    public function hospitalOf(int $clientId): ?array
    {
        $client = Client::query()->with('organization:id,name')->find($clientId, ['id', 'organization_id']);
        if (!$client) {
            return null;
        }

        if (!$client->organization_id || !$client->organization) {
            return ['organization_id' => null, 'organization_name' => null, 'members' => []];
        }

        $members = Client::query()
            ->where('organization_id', $client->organization_id)
            ->orderBy('created_at')
            ->orderBy('id')
            ->get(['id', 'email', 'status', 'created_at']);

        return [
            'organization_id' => (int) $client->organization_id,
            'organization_name' => $client->organization->name,
            'members' => $members->map(fn (Client $c) => $this->member($c))->values()->all(),
        ];
    }

    /**
     * @param  array<int, int>  $clientIds
     * @return array<int, array{client_id:int, organization_id:?int}>
     */
    public function organizationsForClients(array $clientIds): array
    {
        $ids = array_values(array_unique(array_map('intval', $clientIds)));
        $rows = [];

        foreach (array_chunk($ids, 1000) as $chunk) {
            foreach (Client::query()->whereIn('id', $chunk)->get(['id', 'organization_id']) as $c) {
                $rows[] = ['client_id' => (int) $c->id, 'organization_id' => $c->organization_id ? (int) $c->organization_id : null];
            }
        }

        return $rows;
    }

    public const STATUS_ACTIVE = 'active';
    public const STATUS_INACTIVE = 'inactive';
    public const STATUS_ALL = 'all';

    public const SORT_RECENT = 'recent';
    public const SORT_NAME_ASC = 'name_asc';
    public const SORT_NAME_DESC = 'name_desc';

    /**
     * One page of hospitals sorted by name. search matches the hospital name or any account email.
     * ids, when given (even empty), limits the result to those hospitals.
     *
     * status narrows by soft delete state. Without it, a lookup by ids returns every state (callers
     * asking for a known hospital must still find a deactivated one) and a listing returns active only.
     *
     * @param  array<int, int>|null  $ids
     * @return array{data:array<int, array>, meta:array{total:int, page:int, per_page:int, last_page:int}}
     */
    public function directory(?string $search, ?array $ids, int $page, int $perPage, ?string $status = null, ?string $sort = null): array
    {
        $query = CustomerOrganization::query();

        if ($ids !== null) {
            $query->whereIn('id', array_values(array_unique(array_map('intval', $ids))) ?: [0]);
        }

        $status ??= $ids !== null ? self::STATUS_ALL : self::STATUS_ACTIVE;
        if ($status === self::STATUS_ACTIVE) {
            $query->whereNull('deactivated_at');
        } elseif ($status === self::STATUS_INACTIVE) {
            $query->whereNotNull('deactivated_at');
        }

        $search = trim((string) $search);
        if ($search !== '') {
            $text = '%' . addcslashes(mb_strtolower($search), '%_\\') . '%';
            $key = str_replace(' ', '', OrganizationName::normalize($search));

            $query->where(function ($q) use ($text, $key) {
                if ($key !== '') {
                    $q->whereRaw("REPLACE(normalized_name, ' ', '') LIKE ?", ['%' . $key . '%']);
                }
                $q->orWhereHas('clients', fn ($c) => $c->whereRaw('LOWER(email) LIKE ?', [$text]));
            });
        }

        $total = (clone $query)->count();
        $lastPage = max(1, (int) ceil($total / $perPage));

        // recent: newest hospital first (id breaks ties between rows created in the same second,
        // e.g. hospitals backfilled together). name_asc / name_desc: alphabetical. Default is A to Z.
        match ($sort) {
            self::SORT_RECENT => $query->orderByDesc('created_at')->orderByDesc('id'),
            self::SORT_NAME_DESC => $query->orderByDesc('name')->orderByDesc('id'),
            default => $query->orderBy('name')->orderBy('id'),
        };

        $organizations = $query
            ->forPage($page, $perPage)
            ->get(['id', 'name', 'deactivated_at']);

        $accounts = $organizations->isEmpty()
            ? collect()
            : Client::query()
                ->whereIn('organization_id', $organizations->pluck('id'))
                ->orderBy('created_at')
                ->orderBy('id')
                ->get(['id', 'email', 'status', 'created_at', 'organization_id'])
                ->groupBy('organization_id');

        return [
            'data' => $organizations->map(function (CustomerOrganization $o) use ($accounts) {
                /** @var Collection $members */
                $members = $accounts->get($o->id, collect());

                return [
                    'id' => (int) $o->id,
                    'name' => $o->name,
                    'primary_email' => $this->primaryEmail($members),
                    'user_count' => $members->count(),
                    'client_ids' => $members->pluck('id')->map(fn ($id) => (int) $id)->values()->all(),
                    'is_active' => $o->isActive(),
                    'deactivated_at' => $o->deactivated_at?->toIso8601String(),
                ];
            })->values()->all(),
            'meta' => ['total' => $total, 'page' => $page, 'per_page' => $perPage, 'last_page' => $lastPage],
        ];
    }

    /**
     * Soft deletes (active=false) or restores a hospital. Its accounts are not touched.
     *
     * @return array{id:int, is_active:bool, deactivated_at:?string}|null  null when the hospital does not exist
     */
    public function setOrganizationStatus(int $organizationId, bool $active): ?array
    {
        $organization = CustomerOrganization::query()->find($organizationId);
        if (!$organization) {
            return null;
        }

        if ($active !== $organization->isActive()) {
            $organization->forceFill(['deactivated_at' => $active ? null : now()])->save();

            Log::info('Hospital status changed', ['organization_id' => $organization->id, 'active' => $active]);
        }

        return [
            'id' => (int) $organization->id,
            'is_active' => $organization->isActive(),
            'deactivated_at' => $organization->deactivated_at?->toIso8601String(),
        ];
    }

    /**
     * Permanently removes a deactivated hospital and every one of its accounts.
     *
     * The caller (ticket-service) must first confirm the accounts have no tickets, items or
     * contracts: removing an account also removes the rows that cascade from it there. A hospital
     * that is still active is refused, so it can never be removed in one careless step, and a
     * database refusal (a row still pointing at an account) leaves everything in place.
     *
     * @return array{status:string, deleted_accounts?:int}  status: deleted, not_found, active, in_use
     */
    public function deleteOrganization(int $organizationId): array
    {
        $organization = CustomerOrganization::query()->find($organizationId);
        if (!$organization) {
            return ['status' => 'not_found'];
        }
        if ($organization->isActive()) {
            return ['status' => 'active'];
        }

        try {
            $deleted = DB::transaction(function () use ($organization) {
                $clients = Client::query()->where('organization_id', $organization->id)->lockForUpdate()->get();

                foreach ($clients as $client) {
                    $client->tokens()->delete();
                    RefreshToken::where('client_id', $client->id)->delete();
                    DB::table('clients_credentials')->where('client_id', $client->id)->delete();
                    $client->delete();
                }

                $organization->delete();

                return $clients->count();
            });
        } catch (\Illuminate\Database\QueryException $e) {
            Log::warning('Hospital delete refused by the database', ['organization_id' => $organizationId, 'error' => $e->getMessage()]);

            return ['status' => 'in_use'];
        }

        Log::info('Hospital deleted', ['organization_id' => $organizationId, 'deleted_accounts' => $deleted]);

        return ['status' => 'deleted', 'deleted_accounts' => $deleted];
    }

    /**
     * Activates or deactivates one account. Deactivating revokes its Passport access tokens and
     * its refresh tokens at once, so an open session stops working immediately.
     *
     * @return array{client_id:int, status:bool, organization_id:?int, is_last_active:bool}|null  null when the account does not exist
     */
    public function setStatus(int $clientId, bool $active): ?array
    {
        $client = Client::query()->find($clientId);
        if (!$client) {
            return null;
        }

        DB::transaction(function () use ($client, $active) {
            $client->forceFill(['status' => $active])->save();

            if (!$active) {
                $client->tokens()->delete();
                RefreshToken::where('client_id', $client->id)->delete();
            }
        });

        $otherActive = $client->organization_id
            ? Client::query()
                ->where('organization_id', $client->organization_id)
                ->where('id', '<>', $client->id)
                ->where('status', true)
                ->exists()
            : false;

        Log::info('Customer account status changed', [
            'client_id' => $client->id,
            'organization_id' => $client->organization_id,
            'active' => $active,
        ]);

        return [
            'client_id' => (int) $client->id,
            'status' => $active,
            'organization_id' => $client->organization_id ? (int) $client->organization_id : null,
            // True when no other account of the hospital can sign in.
            'is_last_active' => !$otherActive,
        ];
    }

    private function primaryEmail(Collection $members): ?string
    {
        $primary = $members->first(fn (Client $c) => $c->status !== false) ?? $members->first();

        return $primary?->email;
    }

    private function member(Client $c): array
    {
        return [
            'client_id' => (int) $c->id,
            'email' => $c->email,
            'status' => $c->status !== false,
            'created_at' => $c->created_at?->toIso8601String(),
        ];
    }
}
