<?php

namespace App\Services;

use App\Exceptions\CustomerServiceUnavailableException;
use App\Exceptions\HospitalRuleException;
use App\Support\ContractStatus;
use App\Support\MachineSource;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * The Super Admin customer directory: one row per hospital, and the hospital drawer.
 *
 * customer-service owns hospitals and accounts; ticket-service owns items (machines) and
 * contracts. Rows are composed here: customer-service pages the hospitals and lists each one's
 * accounts, then ticket-service aggregates the machines those accounts registered.
 *
 * Seeded starter software (one copy per account) is left out of item counts, branch math and
 * contract health, and out of the drawer's Equipment tab, so the counts match the tab.
 */
class CustomerDirectoryService
{
    /** Last known account ids of a hospital, so item tabs still load while customer-service is down. */
    private const MEMBERS_CACHE_PREFIX = 'customer_directory_members:';
    private const MEMBERS_CACHE_TTL = 86400;

    private const BY_IDS_CHUNK = 100;

    public function __construct(
        private readonly CustomerDirectoryClient $directory,
        private readonly HospitalScope $hospitalScope,
    ) {
    }

    /**
     * @return array{data: array<int, array>, meta: array}
     *
     * @throws CustomerServiceUnavailableException
     */
    public function directory(?string $search, ?string $branchId, int $page, int $perPage, string $status = 'active', string $sort = 'recent'): array
    {
        $ids = null;
        if ($branchId !== null && $branchId !== '' && $branchId !== 'all') {
            $clientIds = $this->itemQuery()
                ->where('m.branch_id', $branchId)
                ->distinct()
                ->pluck('m.client_ID')
                ->map(fn ($id) => (int) $id)
                ->all();

            $ids = $clientIds === []
                ? []
                : array_values(array_unique(array_filter($this->directory->organizationsForClients($clientIds))));

            if ($ids === []) {
                return ['data' => [], 'meta' => ['total' => 0, 'page' => $page, 'per_page' => $perPage, 'last_page' => 1]];
            }
        }

        $result = $this->directory->hospitalDirectory($search, $ids, $page, $perPage, $status, $sort);
        $hospitals = $result['data'];

        foreach ($hospitals as $hospital) {
            $this->rememberMembers((int) $hospital['id'], (array) $hospital['client_ids']);
        }

        $stats = $this->itemStats(array_merge([], ...array_map(fn ($h) => (array) $h['client_ids'], $hospitals)));

        return [
            'data' => array_map(fn ($h) => $this->row($h, $stats), $hospitals),
            'meta' => $result['meta'] + ['total' => 0, 'page' => $page, 'per_page' => $perPage, 'last_page' => 1],
        ];
    }

    /**
     * Drawer header for one hospital, or null when it does not exist.
     *
     * @throws CustomerServiceUnavailableException
     */
    public function organization(int $organizationId): ?array
    {
        $hospital = $this->hospital($organizationId);
        if ($hospital === null) {
            return null;
        }

        $row = $this->row($hospital, $this->itemStats((array) $hospital['client_ids']));
        $usage = $this->usage($organizationId, array_map('intval', (array) $hospital['client_ids']));

        return ['id' => $row['organization_id']] + $row + [
            'is_cms' => $usage['is_cms'],
            // Why the hospital cannot be deleted right now (empty when it can).
            'delete_blockers' => $this->deleteBlockers($row['is_active'], $usage),
        ];
    }

    /**
     * Soft deletes (active=false) or restores a hospital. A hospital with CMS items or contracts
     * is managed by the CMS and cannot be deactivated here; restoring is always allowed.
     *
     * @return array{organization_id:int, is_active:bool, deactivated_at:?string}
     *
     * @throws HospitalRuleException
     * @throws CustomerServiceUnavailableException
     */
    public function setOrganizationStatus(int $organizationId, bool $active, int $actorId): array
    {
        $hospital = $this->hospital($organizationId);
        if ($hospital === null) {
            throw new HospitalRuleException(404, 'not_found', 'Hospital not found.');
        }

        $clientIds = array_map('intval', (array) $hospital['client_ids']);
        if (!$active && $this->usage($organizationId, $clientIds)['is_cms']) {
            throw new HospitalRuleException(409, 'cms_hospital', 'This hospital is managed by the CMS and cannot be deactivated here.');
        }

        $result = $this->directory->setOrganizationStatus($organizationId, $active);
        if ($result === null) {
            throw new HospitalRuleException(404, 'not_found', 'Hospital not found.');
        }

        $this->hospitalScope->forget($clientIds);
        $this->audit($actorId, 'config_update', (string) $hospital['name'], ($active ? 'Reactivated' : 'Deactivated') . " hospital '{$hospital['name']}'");

        return [
            'organization_id' => $organizationId,
            'is_active' => $result['is_active'],
            'deactivated_at' => $result['deactivated_at'],
        ];
    }

    /**
     * Permanently deletes a hospital and its accounts. Allowed only for a deactivated, hand made
     * hospital with nothing attached: no items besides seeded starter software, no contracts and no
     * tickets. Removing an account cascades to its machines, so the item check is what keeps real
     * items safe.
     *
     * @return array{deleted_accounts:int}
     *
     * @throws HospitalRuleException
     * @throws CustomerServiceUnavailableException
     */
    public function deleteOrganization(int $organizationId, int $actorId): array
    {
        $hospital = $this->hospital($organizationId);
        if ($hospital === null) {
            throw new HospitalRuleException(404, 'not_found', 'Hospital not found.');
        }

        $clientIds = array_map('intval', (array) $hospital['client_ids']);
        $usage = $this->usage($organizationId, $clientIds);
        $blockers = $this->deleteBlockers((bool) ($hospital['is_active'] ?? true), $usage);
        if ($blockers !== []) {
            $first = $blockers[0];
            throw new HospitalRuleException(409, $first['code'], $first['message'], ['delete_blockers' => $blockers]);
        }

        $result = $this->directory->deleteOrganization($organizationId);
        if ($result['status'] === 'not_found') {
            throw new HospitalRuleException(404, 'not_found', 'Hospital not found.');
        }
        if ($result['status'] !== 'deleted') {
            throw new HospitalRuleException(409, $result['status'], $result['status'] === 'hospital_active'
                ? 'Deactivate the hospital before deleting it.'
                : 'The hospital still has records that point at its accounts.');
        }

        // Unsent ticket drafts of the removed accounts have no owner left.
        if ($clientIds !== []) {
            DB::table('ticket_drafts')->whereIn('client_id', $clientIds)->delete();
        }
        $this->hospitalScope->forget($clientIds);
        try {
            Cache::forget(self::MEMBERS_CACHE_PREFIX . $organizationId);
        } catch (\Throwable $ignored) {
        }

        $this->audit($actorId, 'config_delete', (string) $hospital['name'], "Deleted hospital '{$hospital['name']}' and {$result['deleted_accounts']} account(s)");

        return ['deleted_accounts' => $result['deleted_accounts']];
    }

    /**
     * True when the hospital exists and is not deactivated. Unknown hospitals answer false.
     *
     * @throws CustomerServiceUnavailableException
     */
    public function isHospitalActive(int $organizationId): bool
    {
        $hospital = $this->hospital($organizationId);

        return $hospital !== null && (bool) ($hospital['is_active'] ?? true);
    }

    /**
     * Every item of the hospital with its contract status and registering email.
     *
     * @return array{data: array<int, array>, directory_available: bool}|null  null when the hospital does not exist
     */
    public function equipment(int $organizationId): ?array
    {
        [$clientIds, $available] = $this->memberIdsWithFallback($organizationId);
        if ($clientIds === null) {
            return null;
        }

        [$statusSql, $bindings] = ContractStatus::sql('c');
        $rows = $this->itemQuery()
            ->leftJoin('branches as b', 'b.slug', '=', 'm.branch_id')
            ->whereIn('m.client_ID', $clientIds ?: [0])
            ->select(['m.machine_ID', 'm.machine_name', 'm.brand', 'm.asset_type', 'm.source', 'm.serial_number', 'm.client_ID',
                'm.branch_id', 'b.name as branch_name', 'm.contract_id', 'c.contract_code', 'c.start_date', 'c.end_date'])
            ->selectRaw("({$statusSql}) as contract_status", $bindings)
            ->selectRaw('(SELECT COUNT(*) FROM tickets t WHERE t.machine_ID = m.machine_ID) as ticket_count')
            ->selectRaw('(SELECT COUNT(*) FROM machines sm WHERE sm.contract_id = m.contract_id AND sm.machine_ID <> m.machine_ID) as contract_shared_count')
            ->orderBy('m.machine_name')
            ->get();

        $emails = [];
        if ($available) {
            try {
                $emails = $this->emailsFor($rows->pluck('client_ID')->all());
            } catch (CustomerServiceUnavailableException $e) {
                $available = false;
            }
        }

        return [
            'data' => $rows->map(fn ($r) => [
                'machine_id' => (int) $r->machine_ID,
                'item_name' => $r->machine_name,
                'brand' => $r->brand,
                'type' => $r->asset_type === CustomerAssetService::TYPE_SOFTWARE ? 'software' : 'service',
                'serial_number' => $r->asset_type === CustomerAssetService::TYPE_SOFTWARE ? null : $r->serial_number,
                'source' => $r->source,
                'ticket_count' => (int) $r->ticket_count,
                'branch_id' => $r->branch_id,
                'branch_name' => $r->branch_name,
                'client_id' => (int) $r->client_ID,
                'contract_id' => $r->contract_id !== null ? (int) $r->contract_id : null,
                'contract_code' => $r->contract_code,
                'contract_start_date' => $r->start_date ? substr((string) $r->start_date, 0, 10) : null,
                'contract_end_date' => $r->end_date ? substr((string) $r->end_date, 0, 10) : null,
                'contract_status' => $r->contract_status,
                'contract_shared_count' => $r->contract_id !== null ? (int) $r->contract_shared_count : 0,
                'registered_by_email' => $available ? ($emails[(int) $r->client_ID] ?? null) : null,
            ])->values()->all(),
            'directory_available' => $available,
        ];
    }

    /**
     * Contracts of the hospital: those it owns, plus those covering any of its items (flagged
     * shared when another hospital owns them).
     *
     * @return array{data: array<int, array>, directory_available: bool}|null
     */
    public function contracts(int $organizationId): ?array
    {
        [$clientIds, $available] = $this->memberIdsWithFallback($organizationId);
        if ($clientIds === null) {
            return null;
        }

        $coveringIds = DB::table('machines')
            ->whereIn('client_ID', $clientIds ?: [0])
            ->whereNotNull('contract_id')
            ->distinct()
            ->pluck('contract_id')
            ->all();

        $contracts = DB::table('contracts as c')
            ->leftJoin('branches as b', 'b.slug', '=', 'c.branch_id')
            ->where(fn ($q) => $q->where('c.organization_id', $organizationId)->orWhereIn('c.id', $coveringIds ?: [0]))
            ->orderBy('c.contract_code')
            ->get(['c.id', 'c.contract_code', 'c.organization_id', 'c.branch_id', 'b.name as branch_name',
                'c.start_date', 'c.end_date', 'c.source', 'c.cms_active']);

        $items = DB::table('machines')
            ->whereIn('contract_id', $contracts->pluck('id')->all() ?: [0])
            ->orderBy('machine_name')
            ->get(['machine_ID', 'machine_name', 'serial_number', 'asset_type', 'contract_id'])
            ->groupBy('contract_id');

        $today = ContractStatus::today();

        return [
            'data' => $contracts->map(fn ($c) => [
                'id' => (int) $c->id,
                'contract_code' => $c->contract_code,
                'organization_id' => $c->organization_id !== null ? (int) $c->organization_id : null,
                'status' => ContractStatus::for($c, $today),
                'start_date' => $c->start_date ? substr((string) $c->start_date, 0, 10) : null,
                'end_date' => $c->end_date ? substr((string) $c->end_date, 0, 10) : null,
                'branch_id' => $c->branch_id,
                'branch_name' => $c->branch_name,
                'source' => $c->source,
                'shared_with_other_hospital' => $c->organization_id !== null && (int) $c->organization_id !== $organizationId,
                'items' => ($items->get($c->id) ?? collect())->map(fn ($m) => [
                    'machine_id' => (int) $m->machine_ID,
                    'item_name' => $m->machine_name,
                    'serial_number' => $m->asset_type === CustomerAssetService::TYPE_SOFTWARE ? null : $m->serial_number,
                ])->values()->all(),
            ])->values()->all(),
            'directory_available' => $available,
        ];
    }

    /**
     * Every account of the hospital with its ticket count.
     *
     * @return array<int, array>|null
     *
     * @throws CustomerServiceUnavailableException
     */
    public function users(int $organizationId): ?array
    {
        $hospital = $this->hospital($organizationId);
        if ($hospital === null) {
            return null;
        }

        $clientIds = array_map('intval', (array) $hospital['client_ids']);
        if ($clientIds === []) {
            return [];
        }

        $members = $this->directory->hospitalOf($clientIds[0])['members'];

        $ticketCounts = DB::table('tickets')
            ->whereIn('created_by', array_map(fn ($m) => (int) $m['client_id'], $members) ?: [0])
            ->where('is_internal', false)
            ->selectRaw('created_by, COUNT(*) as total')
            ->groupBy('created_by')
            ->pluck('total', 'created_by');

        return array_map(fn ($m) => [
            'client_id' => (int) $m['client_id'],
            'email' => $m['email'] ?? null,
            'status' => (bool) ($m['status'] ?? true) ? 'active' : 'inactive',
            'created_at' => $m['created_at'] ?? null,
            'ticket_count' => (int) ($ticketCounts[(int) $m['client_id']] ?? 0),
        ], $members);
    }

    /**
     * Activates or deactivates one account (customer-service revokes its tokens), then clears the
     * cached hospital scope of every account of that hospital.
     *
     * @return array{client_id:int, status:string, is_last_active:bool}|null  null when the account does not exist
     *
     * @throws CustomerServiceUnavailableException
     */
    public function setAccountStatus(int $clientId, bool $active, int $actorId): ?array
    {
        $result = $this->directory->setAccountStatus($clientId, $active);
        if ($result === null) {
            return null;
        }

        $this->hospitalScope->forgetHospitalOf($clientId);

        Log::info('Superadmin changed a customer account status', [
            'actor_id' => $actorId,
            'client_id' => $clientId,
            'action' => $active ? 'reactivate' : 'deactivate',
        ]);

        return [
            'client_id' => $result['client_id'],
            'status' => $result['status'] ? 'active' : 'inactive',
            'is_last_active' => $result['is_last_active'],
        ];
    }

    /**
     * Account ids of a hospital (fresh, else the last known list), or null when it does not exist.
     *
     * @return array<int, int>|null
     */
    public function hospitalClientIds(int $organizationId): ?array
    {
        return $this->memberIdsWithFallback($organizationId)[0];
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * What is attached to a hospital: CMS ownership and the item, contract and ticket counts that
     * decide whether it may be deleted. Seeded starter software is not an item here.
     *
     * @param  array<int, int>  $clientIds
     * @return array{is_cms:bool, items:int, contracts:int, tickets:int}
     */
    private function usage(int $organizationId, array $clientIds): array
    {
        $ids = $clientIds ?: [0];

        $machineIds = DB::table('machines')->whereIn('client_ID', $ids)->pluck('machine_ID')->all();
        $coveringIds = DB::table('machines')->whereIn('client_ID', $ids)->whereNotNull('contract_id')
            ->distinct()->pluck('contract_id')->all();
        $contracts = DB::table('contracts')
            ->where(fn ($q) => $q->where('organization_id', $organizationId)->orWhereIn('id', $coveringIds ?: [0]));

        $cmsItems = DB::table('machines')->whereIn('client_ID', $ids)->where('source', MachineSource::CMS)->exists();
        $cmsContracts = (clone $contracts)->where('source', \App\Models\Contract::SOURCE_CMS)->exists();

        return [
            'is_cms' => $cmsItems || $cmsContracts,
            'items' => DB::table('machines')->whereIn('client_ID', $ids)->where('source', '<>', MachineSource::SEED)->count(),
            'contracts' => (clone $contracts)->count(),
            'tickets' => DB::table('tickets')
                ->where(fn ($q) => $q->whereIn('created_by', $ids)->orWhereIn('machine_ID', $machineIds ?: [0]))
                ->count(),
        ];
    }

    /**
     * Reasons a hospital cannot be deleted, most important first.
     *
     * @return array<int, array{code:string, message:string}>
     */
    private function deleteBlockers(bool $isActive, array $usage): array
    {
        $blockers = [];
        if ($usage['is_cms']) {
            $blockers[] = ['code' => 'cms_hospital', 'message' => 'This hospital is managed by the CMS and cannot be deleted here.'];
        }
        if ($isActive) {
            $blockers[] = ['code' => 'hospital_active', 'message' => 'Deactivate the hospital before deleting it.'];
        }
        if ($usage['tickets'] > 0) {
            $blockers[] = ['code' => 'hospital_has_tickets', 'message' => "Has {$usage['tickets']} ticket(s), so it can only be deactivated."];
        }
        if ($usage['items'] > 0) {
            $blockers[] = ['code' => 'hospital_has_items', 'message' => "Has {$usage['items']} item(s). Delete or move them first."];
        }
        if ($usage['contracts'] > 0) {
            $blockers[] = ['code' => 'hospital_has_contracts', 'message' => "Has {$usage['contracts']} contract(s). Delete them first."];
        }

        return $blockers;
    }

    /** A Super Admin History entry for a hospital change. */
    private function audit(int $actorId, string $actionType, string $target, string $text): void
    {
        try {
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => null,
                'action_type' => $actionType,
                'action_by_ID' => $actorId,
                'actor_type' => 'superadmin',
                'details' => json_encode(['module' => 'Customers', 'target' => $target, 'text' => $text]),
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('Hospital audit entry failed', ['target' => $target, 'error' => $e->getMessage()]);
        }
    }

    /** The machines that count as hospital items (seeded starter software excluded), contracts left joined. */
    private function itemQuery()
    {
        return DB::table('machines as m')
            ->leftJoin('contracts as c', 'c.id', '=', 'm.contract_id')
            ->whereRaw('NOT ' . CustomerAssetService::seededSoftwareSql('m'));
    }

    /** @throws CustomerServiceUnavailableException */
    private function hospital(int $organizationId): ?array
    {
        $hospital = $this->directory->hospitalDirectory(null, [$organizationId], 1, 1)['data'][0] ?? null;
        if ($hospital === null) {
            return null;
        }

        $this->rememberMembers($organizationId, (array) $hospital['client_ids']);

        return $hospital;
    }

    /** @return array{0: ?array<int, int>, 1: bool} account ids (null = no such hospital) and whether customer-service answered */
    private function memberIdsWithFallback(int $organizationId): array
    {
        try {
            $hospital = $this->hospital($organizationId);

            return [$hospital === null ? null : array_map('intval', (array) $hospital['client_ids']), true];
        } catch (CustomerServiceUnavailableException $e) {
            $cached = null;
            try {
                $cached = Cache::get(self::MEMBERS_CACHE_PREFIX . $organizationId);
            } catch (\Throwable $ignored) {
            }

            if (!is_array($cached)) {
                throw $e;
            }

            return [array_map('intval', $cached), false];
        }
    }

    private function rememberMembers(int $organizationId, array $clientIds): void
    {
        try {
            Cache::put(self::MEMBERS_CACHE_PREFIX . $organizationId, array_values(array_map('intval', $clientIds)), self::MEMBERS_CACHE_TTL);
        } catch (\Throwable $e) {
            Log::warning('Customer directory member cache write failed', ['organization_id' => $organizationId, 'error' => $e->getMessage()]);
        }
    }

    /**
     * Item counts per contract status and per branch, for each account.
     *
     * @param  array<int, int>  $clientIds
     * @return array{status: array<int, array<string, int>>, branch: array<int, array<string, int>>, names: array<string, string>}
     */
    private function itemStats(array $clientIds): array
    {
        $clientIds = array_values(array_unique(array_map('intval', $clientIds)));
        $stats = ['status' => [], 'branch' => [], 'names' => []];
        if ($clientIds === []) {
            return $stats;
        }

        [$statusSql, $bindings] = ContractStatus::sql('c');

        foreach (array_chunk($clientIds, 1000) as $chunk) {
            // The status is derived per row first, then grouped (strict GROUP BY rejects the CASE alias).
            $perItem = $this->itemQuery()
                ->whereIn('m.client_ID', $chunk)
                ->selectRaw("m.client_ID as client_id, m.branch_id as branch_id, ({$statusSql}) as status", $bindings);

            $rows = DB::query()->fromSub($perItem, 'i')
                ->selectRaw('i.client_id, i.branch_id, i.status, COUNT(*) as total')
                ->groupBy('i.client_id', 'i.branch_id', 'i.status')
                ->get();

            foreach ($rows as $row) {
                $cid = (int) $row->client_id;
                $stats['status'][$cid][$row->status] = ($stats['status'][$cid][$row->status] ?? 0) + (int) $row->total;
                if ($row->branch_id !== null && $row->branch_id !== '') {
                    $stats['branch'][$cid][$row->branch_id] = ($stats['branch'][$cid][$row->branch_id] ?? 0) + (int) $row->total;
                }
            }
        }

        $slugs = array_unique(array_merge([], ...array_map('array_keys', array_values($stats['branch']))));
        if ($slugs !== []) {
            $stats['names'] = DB::table('branches')->whereIn('slug', $slugs)->pluck('name', 'slug')->all();
        }

        return $stats;
    }

    /** One directory row from a customer-service hospital and the item stats. */
    private function row(array $hospital, array $stats): array
    {
        $counts = array_fill_keys(ContractStatus::ALL, 0);
        $branches = [];

        foreach ((array) $hospital['client_ids'] as $cid) {
            foreach ($stats['status'][(int) $cid] ?? [] as $status => $n) {
                $counts[$status] = ($counts[$status] ?? 0) + $n;
            }
            foreach ($stats['branch'][(int) $cid] ?? [] as $slug => $n) {
                $branches[$slug] = ($branches[$slug] ?? 0) + $n;
            }
        }

        // Most items first; ties go to the alphabetically first branch name.
        $ordered = collect($branches)
            ->map(fn ($n, $slug) => ['slug' => (string) $slug, 'name' => $stats['names'][$slug] ?? (string) $slug, 'count' => $n])
            ->sort(fn ($a, $b) => ($b['count'] <=> $a['count']) ?: strcasecmp($a['name'], $b['name']))
            ->values();

        $main = $ordered->first();

        return [
            'organization_id' => (int) $hospital['id'],
            'name' => $hospital['name'],
            'primary_email' => $hospital['primary_email'] ?? null,
            'branch' => $main ? ['slug' => $main['slug'], 'name' => $main['name']] : null,
            'other_branches' => $ordered->slice(1)->map(fn ($b) => ['slug' => $b['slug'], 'name' => $b['name']])->values()->all(),
            'user_count' => (int) ($hospital['user_count'] ?? count((array) $hospital['client_ids'])),
            'equipment_count' => array_sum($counts),
            'health' => ['worst' => ContractStatus::worst($counts), 'counts' => $counts],
            'is_active' => (bool) ($hospital['is_active'] ?? true),
            'deactivated_at' => $hospital['deactivated_at'] ?? null,
        ];
    }

    /** @return array<int, string> email by client id */
    private function emailsFor(array $clientIds): array
    {
        $ids = array_values(array_unique(array_map('intval', $clientIds)));
        $emails = [];
        foreach (array_chunk($ids, self::BY_IDS_CHUNK) as $chunk) {
            foreach ($this->directory->accountsByIds($chunk) as $id => $account) {
                $emails[(int) $id] = $account['email'] ?? null;
            }
        }

        return $emails;
    }
}
