<?php

namespace App\Services;

use App\Support\ContractStatus;
use App\Support\MachineSource;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Spec 0047: a customer's equipment and software ("assets"), stored together in machines.
 *
 * - Pickable items: rows registered by any account of the customer's hospital whose status is
 *   active or empty. machines.client_ID still means "registered by".
 * - Seeding: three starter software items per customer, added only when missing (AC-2).
 * - Category rule: equipment means the Service category, software means Software (AC-5).
 */
class CustomerAssetService
{
    public const TYPE_EQUIPMENT = 'equipment';
    public const TYPE_SOFTWARE = 'software';

    public function __construct(private readonly HospitalScope $hospital)
    {
    }

    /**
     * Every pickable item of the customer's hospital (machines registered by any of its accounts),
     * seeding the caller's starter software first when they have none.
     *
     * Items with an expired contract stay pickable and carry an "Expired contract" note. Starter
     * software is seeded once per account, so the hospital shows each seed code once, keeping the
     * primary account's copy.
     *
     * @return array<int, array{machine_ID:int, name:string, asset_type:string, serial_number:?string, category_name:string, label:string, contract_status:string, contract_note:?string}>
     */
    public function listFor(int $clientId): array
    {
        $this->ensureSeeded($clientId);

        $rows = $this->pickableQuery($clientId)
            ->orderByRaw("CASE WHEN m.asset_type = 'software' THEN 1 ELSE 0 END")
            ->orderBy('m.machine_name')
            ->get();

        return $this->dedupeSeededSoftware($rows, $clientId)
            ->map(fn ($row) => $this->present($row))
            ->values()
            ->all();
    }

    /**
     * The hospital's pickable item with this id (with its contract status), or null when it does
     * not belong to the customer's hospital or is not pickable.
     */
    public function findPickable(int $clientId, int $machineId): ?object
    {
        return $this->pickableQuery($clientId)
            ->where('m.machine_ID', $machineId)
            ->first();
    }

    /**
     * The seed code of a starter software row, or null when the row is not seeded software.
     *
     * Only machines.source = seed counts as starter software; the serial (SW-{client}-{CODE}) is
     * read just to tell the codes apart. Super Admin software shares the SW- serial shape, so the
     * serial alone must never decide it.
     */
    public static function seedCode(object $row): ?string
    {
        if (($row->source ?? null) !== MachineSource::SEED
            || ($row->asset_type ?? null) !== self::TYPE_SOFTWARE
            || empty($row->serial_number)) {
            return null;
        }
        if (!preg_match('/^SW-(\d+)-([A-Z0-9]+)$/', (string) $row->serial_number, $m) || (int) $m[1] !== (int) ($row->client_ID ?? 0)) {
            return null;
        }

        $codes = array_map(fn ($i) => strtoupper((string) $i['code']), (array) config('assets.seed_software', []));

        return in_array($m[2], $codes, true) ? $m[2] : null;
    }

    /** SQL condition (over machines alias m) that is true for seeded starter software rows. */
    public static function seededSoftwareSql(string $alias = 'm'): string
    {
        return "({$alias}.source = '" . MachineSource::SEED . "')";
    }

    /** Seeds the starter software only when the customer has no software at all (the lazy rule). */
    public function ensureSeeded(int $clientId): void
    {
        $hasSoftware = DB::table('machines')
            ->where('client_ID', $clientId)
            ->where('asset_type', self::TYPE_SOFTWARE)
            ->exists();

        if (!$hasSoftware) {
            $this->seedMissing($clientId);
        }
    }

    /**
     * Adds whichever starter software items this customer is missing (matched on the serial code).
     *
     * @return array<int, string> the serial codes that were added (or would be, when $dryRun)
     */
    public function seedMissing(int $clientId, bool $dryRun = false): array
    {
        if (!DB::table('clients')->where('id', $clientId)->exists()) {
            return [];
        }

        $categoryId = $this->softwareMachineCategoryId();
        if ($categoryId === null) {
            return [];
        }

        // Every machine must have a branch (machines.branch_id is NOT NULL). Seeded software has no
        // real location, so it gets the default branch, the same one TicketBranchResolver falls back to.
        $branchId = $this->defaultBranchId();
        if ($branchId === null) {
            \Illuminate\Support\Facades\Log::warning('Starter software not seeded: the default branch does not exist.', [
                'client_id' => $clientId,
                'default_branch' => config('services.tickets.default_branch'),
            ]);

            return [];
        }

        $added = [];
        foreach ((array) config('assets.seed_software', []) as $item) {
            $serial = self::seedSerial($clientId, (string) $item['code']);
            if (DB::table('machines')->where('serial_number', $serial)->exists()) {
                continue;
            }
            if (!$dryRun) {
                DB::table('machines')->insertOrIgnore([
                    'client_ID' => $clientId,
                    'asset_type' => self::TYPE_SOFTWARE,
                    'source' => MachineSource::SEED,
                    'category_ID' => $categoryId,
                    'machine_name' => (string) $item['name'],
                    'serial_number' => $serial,
                    'status' => 'active',
                    'branch_id' => $branchId,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            }
            $added[] = $serial;
        }

        return $added;
    }

    /** The active Service or Software problem category for this asset type, or null if missing. */
    public function categoryIdFor(string $assetType): ?int
    {
        $name = $assetType === self::TYPE_SOFTWARE ? 'software' : 'service';

        $base = DB::table('problem_categories')
            ->whereRaw('LOWER(category_name) = ?', [$name])
            ->where('is_active', true);

        // Prefer the system default row: it is always visible to every branch.
        $id = (clone $base)->where('is_system_default', true)->orderBy('problem_category_ID')->value('problem_category_ID')
            ?? $base->orderBy('problem_category_ID')->value('problem_category_ID');

        return $id !== null ? (int) $id : null;
    }

    public static function seedSerial(int $clientId, string $code): string
    {
        return 'SW-' . $clientId . '-' . strtoupper($code);
    }

    /** The label the customer sees: equipment shows its serial, software never does (AC-3). */
    public static function label(object $row): string
    {
        $isSoftware = ($row->asset_type ?? self::TYPE_EQUIPMENT) === self::TYPE_SOFTWARE;

        return $isSoftware || empty($row->serial_number)
            ? (string) $row->machine_name
            : $row->machine_name . ' - ' . $row->serial_number;
    }

    private function pickableQuery(int $clientId)
    {
        $statuses = array_map('strtolower', (array) config('assets.pickable_statuses', ['active']));
        [$statusSql, $statusBindings] = ContractStatus::sql('c');

        return DB::table('machines as m')
            ->leftJoin('contracts as c', 'c.id', '=', 'm.contract_id')
            ->whereIn('m.client_ID', $this->hospital->memberIds($clientId))
            ->where(function ($q) use ($statuses) {
                $q->whereNull('m.status')
                  ->orWhere('m.status', '')
                  ->orWhereIn(DB::raw('LOWER(m.status)'), $statuses);
            })
            ->select(['m.machine_ID', 'm.machine_name', 'm.asset_type', 'm.source', 'm.serial_number', 'm.branch_id', 'm.client_ID', 'm.contract_id'])
            ->selectRaw("({$statusSql}) as contract_status", $statusBindings);
    }

    /**
     * Keeps one copy of each starter software seed code across the hospital: the primary account's
     * (oldest active, else oldest), then the next account in that order.
     */
    private function dedupeSeededSoftware(Collection $rows, int $clientId): Collection
    {
        $order = $this->memberPriority($clientId);
        $kept = [];

        foreach ($rows as $index => $row) {
            $code = self::seedCode($row);
            if ($code === null) {
                continue;
            }
            $rank = $order[(int) $row->client_ID] ?? PHP_INT_MAX;
            if (!isset($kept[$code]) || $rank < $kept[$code]['rank']) {
                $kept[$code] = ['rank' => $rank, 'index' => $index];
            }
        }

        $keepIndexes = array_column($kept, 'index');

        return $rows->filter(fn ($row, $index) => self::seedCode($row) === null || in_array($index, $keepIndexes, true));
    }

    /** @return array<int, int> client id => rank, primary account first */
    private function memberPriority(int $clientId): array
    {
        $members = $this->hospital->lookup($clientId)['members'];
        if ($members === []) {
            return [$clientId => 0];
        }

        usort($members, function ($a, $b) {
            $activeA = (bool) ($a['status'] ?? true);
            $activeB = (bool) ($b['status'] ?? true);
            if ($activeA !== $activeB) {
                return $activeA ? -1 : 1;
            }

            return strcmp((string) ($a['created_at'] ?? ''), (string) ($b['created_at'] ?? '')) ?: ((int) $a['client_id'] <=> (int) $b['client_id']);
        });

        $rank = [];
        foreach (array_values($members) as $i => $member) {
            $rank[(int) $member['client_id']] = $i;
        }

        return $rank;
    }

    private function present(object $row): array
    {
        $isSoftware = $row->asset_type === self::TYPE_SOFTWARE;
        $status = (string) ($row->contract_status ?? ContractStatus::NONE);

        return [
            'machine_ID' => (int) $row->machine_ID,
            'name' => (string) $row->machine_name,
            'asset_type' => $isSoftware ? self::TYPE_SOFTWARE : self::TYPE_EQUIPMENT,
            'serial_number' => $isSoftware ? null : $row->serial_number,
            'category_name' => $isSoftware ? 'Software' : 'Service',
            'label' => self::label($row),
            'contract_status' => $status,
            'contract_note' => $status === ContractStatus::EXPIRED ? 'Expired contract' : null,
        ];
    }

    /** The configured default branch slug, or null when that branch does not exist (machines.branch_id is a foreign key). */
    private function defaultBranchId(): ?string
    {
        $slug = (string) config('services.tickets.default_branch', '');

        return $slug !== '' && DB::table('branches')->where('slug', $slug)->exists() ? $slug : null;
    }

    public function softwareMachineCategoryId(): ?int
    {
        $id = DB::table('machine_categories')->where('category_name', 'Software')->value('category_ID');

        // The migration adds this row, but a database reset or reseed can lose it. Without it no
        // software is seeded, the customer's list stays empty and they cannot report a problem.
        if ($id === null) {
            DB::table('machine_categories')->insertOrIgnore([
                'category_name' => 'Software',
                'description' => 'Customer software, seeded or imported.',
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            $id = DB::table('machine_categories')->where('category_name', 'Software')->value('category_ID');
        }

        return $id !== null ? (int) $id : null;
    }
}
