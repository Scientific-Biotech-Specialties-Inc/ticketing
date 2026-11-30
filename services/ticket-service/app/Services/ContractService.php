<?php

namespace App\Services;

use App\Exceptions\ContractRuleException;
use App\Models\Contract;
use App\Support\ContractStatus;
use Carbon\CarbonImmutable;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Contracts and the machines they cover.
 *
 * Reads: a machine's contract and its derived status, for ticket payloads and the snapshot taken
 * when a ticket is opened.
 *
 * Writes (Super Admin, manual contracts only):
 * - CMS contracts are read only here; only the CMS sync changes them, and the "CMS-" code prefix
 *   is reserved for it.
 * - A contract and every item it covers belong to one hospital (the contract's organization_id);
 *   the hospital's items are the machines registered by any of its accounts.
 * - Delete and items replacement lock the contract and the affected machines, and recheck inside
 *   the lock that no item sits on a CMS contract, so concurrent edits cannot leave an item on two
 *   contracts or take one from the CMS.
 */
class ContractService
{
    public function __construct(private readonly ?CustomerDirectoryService $directory = null)
    {
    }

    /**
     * @param  array{organization_id:int, contract_code:string, branch_id:?string, start_date:string, end_date:string, machine_ids?:array<int,int>}  $input
     *
     * @throws ContractRuleException
     */
    public function create(array $input, int $actorId): array
    {
        $code = trim((string) $input['contract_code']);
        $this->assertManualCode($code);
        $this->assertDates($input['start_date'] ?? null, $input['end_date'] ?? null);

        $organizationId = (int) $input['organization_id'];
        $machineIds = array_values(array_unique(array_map('intval', (array) ($input['machine_ids'] ?? []))));
        // Also confirms the hospital exists.
        $this->assertItemsInHospital($organizationId, $machineIds);
        if ($this->directory && !$this->directory->isHospitalActive($organizationId)) {
            throw new ContractRuleException(409, 'hospital_inactive', 'This hospital is deactivated. Reactivate it before adding contracts.');
        }

        try {
            $contractId = DB::transaction(function () use ($input, $code, $organizationId, $machineIds) {
                $now = now();
                $id = (int) DB::table('contracts')->insertGetId([
                    'contract_code' => $code,
                    'organization_id' => $organizationId,
                    'branch_id' => $input['branch_id'] ?? null,
                    'start_date' => $input['start_date'],
                    'end_date' => $input['end_date'],
                    'source' => Contract::SOURCE_MANUAL,
                    'cms_active' => null,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);

                if ($machineIds !== []) {
                    $this->replaceItemsLocked($id, $machineIds);
                }

                return $id;
            });
        } catch (QueryException $e) {
            if ($this->isUniqueViolation($e)) {
                throw new ContractRuleException(409, 'code_taken', 'Another contract already uses this code.');
            }
            throw $e;
        }

        Log::info('Superadmin contract write', ['actor_id' => $actorId, 'contract_id' => $contractId, 'action' => 'create']);

        return $this->present($contractId);
    }

    /**
     * @param  array{contract_code?:string, branch_id?:?string, start_date?:string, end_date?:string}  $input
     *
     * @throws ContractRuleException
     */
    public function update(int $contractId, array $input, int $actorId): array
    {
        $contract = $this->findManual($contractId);

        $update = [];
        if (array_key_exists('contract_code', $input)) {
            $code = trim((string) $input['contract_code']);
            $this->assertManualCode($code);
            $update['contract_code'] = $code;
        }
        if (array_key_exists('branch_id', $input)) {
            $update['branch_id'] = $input['branch_id'] ?: null;
        }
        foreach (['start_date', 'end_date'] as $field) {
            if (array_key_exists($field, $input)) {
                $update[$field] = $input[$field];
            }
        }

        $this->assertDates(
            $update['start_date'] ?? ($contract->start_date ? substr((string) $contract->start_date, 0, 10) : null),
            $update['end_date'] ?? ($contract->end_date ? substr((string) $contract->end_date, 0, 10) : null)
        );

        if ($update !== []) {
            try {
                DB::table('contracts')->where('id', $contractId)->update($update + ['updated_at' => now()]);
            } catch (QueryException $e) {
                if ($this->isUniqueViolation($e)) {
                    throw new ContractRuleException(409, 'code_taken', 'Another contract already uses this code.');
                }
                throw $e;
            }
        }

        Log::info('Superadmin contract write', ['actor_id' => $actorId, 'contract_id' => $contractId, 'action' => 'update']);

        return $this->present($contractId);
    }

    /** @throws ContractRuleException */
    public function delete(int $contractId, int $actorId): void
    {
        DB::transaction(function () use ($contractId) {
            $contract = DB::table('contracts')->where('id', $contractId)->lockForUpdate()->first();
            $this->assertManualRow($contract);

            DB::table('machines')->where('contract_id', $contractId)->lockForUpdate()->pluck('machine_ID');
            DB::table('machines')->where('contract_id', $contractId)->update(['contract_id' => null, 'updated_at' => now()]);
            DB::table('contracts')->where('id', $contractId)->delete();
        });

        Log::info('Superadmin contract write', ['actor_id' => $actorId, 'contract_id' => $contractId, 'action' => 'delete']);
    }

    /**
     * Replaces the full set of items a manual contract covers.
     *
     * @param  array<int, int>  $machineIds
     *
     * @throws ContractRuleException
     */
    public function setItems(int $contractId, array $machineIds, int $actorId): array
    {
        $contract = $this->findManual($contractId);
        $machineIds = array_values(array_unique(array_map('intval', $machineIds)));

        if ($machineIds !== []) {
            $this->assertItemsInHospital((int) $contract->organization_id, $machineIds);
        }

        DB::transaction(function () use ($contractId, $machineIds) {
            $locked = DB::table('contracts')->where('id', $contractId)->lockForUpdate()->first();
            $this->assertManualRow($locked);
            $this->replaceItemsLocked($contractId, $machineIds);
        });

        Log::info('Superadmin contract write', ['actor_id' => $actorId, 'contract_id' => $contractId, 'action' => 'set_items', 'items' => count($machineIds)]);

        return $this->present($contractId);
    }

    /** One contract as the drawer shows it. */
    public function present(int $contractId): array
    {
        $c = DB::table('contracts as c')
            ->leftJoin('branches as b', 'b.slug', '=', 'c.branch_id')
            ->where('c.id', $contractId)
            ->first(['c.*', 'b.name as branch_name']);

        $items = DB::table('machines')->where('contract_id', $contractId)->orderBy('machine_name')
            ->get(['machine_ID', 'machine_name', 'serial_number', 'asset_type']);

        return [
            'id' => (int) $c->id,
            'contract_code' => $c->contract_code,
            'organization_id' => $c->organization_id !== null ? (int) $c->organization_id : null,
            'status' => ContractStatus::for($c),
            'start_date' => $c->start_date ? substr((string) $c->start_date, 0, 10) : null,
            'end_date' => $c->end_date ? substr((string) $c->end_date, 0, 10) : null,
            'branch_id' => $c->branch_id,
            'branch_name' => $c->branch_name,
            'source' => $c->source,
            'items' => $items->map(fn ($m) => [
                'machine_id' => (int) $m->machine_ID,
                'item_name' => $m->machine_name,
                'serial_number' => $m->asset_type === CustomerAssetService::TYPE_SOFTWARE ? null : $m->serial_number,
            ])->values()->all(),
        ];
    }

    /**
     * Inside a transaction holding the contract lock: locks the current and requested machines,
     * refuses any requested machine on a CMS contract, then moves the set.
     */
    private function replaceItemsLocked(int $contractId, array $machineIds): void
    {
        $affected = DB::table('machines')
            ->where(fn ($q) => $q->where('contract_id', $contractId)->orWhereIn('machine_ID', $machineIds ?: [0]))
            ->orderBy('machine_ID')
            ->lockForUpdate()
            ->get(['machine_ID', 'contract_id']);

        $requested = $affected->whereIn('machine_ID', $machineIds);
        $otherContractIds = $requested->pluck('contract_id')->filter(fn ($id) => $id !== null && (int) $id !== $contractId)->unique()->values()->all();
        if ($otherContractIds !== []) {
            $onCms = DB::table('contracts')->whereIn('id', $otherContractIds)->where('source', Contract::SOURCE_CMS)->lockForUpdate()->exists();
            if ($onCms) {
                throw new ContractRuleException(409, 'item_on_cms_contract', 'An item is covered by a CMS contract and cannot be moved.');
            }
        }

        $now = now();
        $removed = $affected->filter(fn ($m) => (int) $m->contract_id === $contractId && !in_array((int) $m->machine_ID, $machineIds, true))
            ->pluck('machine_ID')->all();
        if ($removed !== []) {
            DB::table('machines')->whereIn('machine_ID', $removed)->update(['contract_id' => null, 'updated_at' => $now]);
        }
        if ($machineIds !== []) {
            DB::table('machines')->whereIn('machine_ID', $machineIds)->update(['contract_id' => $contractId, 'updated_at' => $now]);
        }
    }

    /** @throws ContractRuleException */
    private function findManual(int $contractId): object
    {
        $contract = DB::table('contracts')->where('id', $contractId)->first();
        $this->assertManualRow($contract);

        return $contract;
    }

    /** @throws ContractRuleException */
    private function assertManualRow(?object $contract): void
    {
        if (!$contract) {
            throw new ContractRuleException(404, 'not_found', 'Contract not found.');
        }
        if ($contract->source === Contract::SOURCE_CMS) {
            throw new ContractRuleException(409, 'cms_contract_read_only', 'This contract is managed by the CMS and cannot be changed here.');
        }
    }

    /** @throws ContractRuleException */
    private function assertManualCode(string $code): void
    {
        if ($code === '') {
            throw new ContractRuleException(422, 'invalid', 'Validation failed.', ['contract_code' => ['Contract code is required.']]);
        }
        if (stripos($code, Contract::CMS_CODE_PREFIX) === 0) {
            throw new ContractRuleException(422, 'invalid', 'Validation failed.', ['contract_code' => ['Codes starting with CMS- are reserved for the CMS.']]);
        }
    }

    /** @throws ContractRuleException */
    private function assertDates(?string $start, ?string $end): void
    {
        if ($start !== null && $end !== null && $start > $end) {
            throw new ContractRuleException(422, 'invalid', 'Validation failed.', ['end_date' => ['End date must be on or after the start date.']]);
        }
    }

    /**
     * @param  array<int, int>  $machineIds
     *
     * @throws ContractRuleException
     */
    private function assertItemsInHospital(int $organizationId, array $machineIds): void
    {
        $clientIds = $this->directory?->hospitalClientIds($organizationId);
        if ($clientIds === null) {
            throw new ContractRuleException(404, 'not_found', 'Hospital not found.');
        }

        if ($machineIds === []) {
            return;
        }

        $inHospital = DB::table('machines')
            ->whereIn('machine_ID', $machineIds)
            ->whereIn('client_ID', $clientIds ?: [0])
            ->count();

        if ($inHospital !== count($machineIds)) {
            throw new ContractRuleException(422, 'item_not_in_hospital', 'Every item must belong to this hospital.', [
                'machine_ids' => ['Every item must belong to this hospital.'],
            ]);
        }
    }

    private function isUniqueViolation(QueryException $e): bool
    {
        return in_array((string) $e->getCode(), ['23000', '23505'], true)
            || str_contains(strtolower($e->getMessage()), 'unique');
    }
    /** The contract row covering a machine (with the branch name), or null. */
    public function contractForMachine(?int $machineId): ?object
    {
        if (!$machineId) {
            return null;
        }

        return DB::table('machines as m')
            ->join('contracts as c', 'c.id', '=', 'm.contract_id')
            ->leftJoin('branches as b', 'b.slug', '=', 'c.branch_id')
            ->where('m.machine_ID', $machineId)
            ->first(['c.id', 'c.contract_code', 'c.organization_id', 'c.branch_id', 'b.name as branch_name',
                'c.start_date', 'c.end_date', 'c.source', 'c.cms_active']);
    }

    /** The machine's contract status now; null when there is no machine. */
    public function statusForMachine(?int $machineId): ?string
    {
        if (!$machineId) {
            return null;
        }

        return ContractStatus::for($this->contractForMachine($machineId));
    }

    /**
     * The contract block of a ticket payload, or null for a ticket with no machine.
     *
     * Staff see the full contract; customers only its status and end date.
     */
    public function ticketContract(?int $machineId, ?string $statusAtOpen, bool $forStaff): ?array
    {
        if (!$machineId) {
            return null;
        }

        $contract = $this->contractForMachine($machineId);
        $today = ContractStatus::today();
        $status = ContractStatus::for($contract, $today);
        $endDate = $contract?->end_date ? substr((string) $contract->end_date, 0, 10) : null;

        if (!$forStaff) {
            return ['status' => $status, 'end_date' => $endDate];
        }

        return [
            'code' => $contract?->contract_code,
            'status' => $status,
            'start_date' => $contract?->start_date ? substr((string) $contract->start_date, 0, 10) : null,
            'end_date' => $endDate,
            // Negative once the contract has ended ("Ended N days ago").
            'days_left' => $endDate !== null ? (int) $today->diffInDays(CarbonImmutable::parse($endDate), false) : null,
            'branch_name' => $contract?->branch_name ?? $contract?->branch_id,
            'status_at_open' => $statusAtOpen,
        ];
    }
}
