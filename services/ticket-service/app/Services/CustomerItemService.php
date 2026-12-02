<?php

namespace App\Services;

use App\Exceptions\CustomerItemRuleException;
use App\Models\Contract;
use App\Support\MachineSource;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Super Admin edits and deletes of hand made customer items, and the manual contract each one
 * may carry.
 *
 * - Only machines with source = manual are changed or deleted here. Synced (cms, crms) and
 *   starter (seed) machines are refused with item_read_only, whatever the UI shows.
 * - A machine with tickets is never deleted and its serial never changes: tickets cascade on
 *   delete and old tickets show the machine's current serial. The ticket count is read while the
 *   machine row is locked; a concurrent ticket insert needs a shared lock on that row through its
 *   foreign key, so the two cannot interleave.
 * - A manual item sits on a manual contract or none. A manual contract left covering no items by
 *   an unlink or a delete is deleted in the same transaction.
 */
class CustomerItemService
{
    /** Default code of a contract created from the item form. */
    public const MANUAL_CODE_PREFIX = 'MAN-';

    public function __construct(private readonly CustomerDirectoryClient $directory)
    {
    }

    /**
     * Creates one manual contract for a machine and links it. Call inside the transaction that
     * created or locked the machine.
     *
     * @throws CustomerItemRuleException code_taken
     */
    public function attachContract(int $machineId, ?string $branchId, ?int $organizationId, ?string $code, string $startDate, string $endDate): int
    {
        $code = $code !== null && trim($code) !== '' ? trim($code) : self::MANUAL_CODE_PREFIX . $machineId;
        $now = now();

        try {
            $contractId = (int) DB::table('contracts')->insertGetId([
                'contract_code' => $code,
                'organization_id' => $organizationId,
                'branch_id' => $branchId,
                'start_date' => $startDate,
                'end_date' => $endDate,
                'source' => Contract::SOURCE_MANUAL,
                'cms_active' => null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        } catch (QueryException $e) {
            if ($this->isUniqueViolation($e)) {
                throw $this->codeTaken();
            }
            throw $e;
        }

        DB::table('machines')->where('machine_ID', $machineId)->update(['contract_id' => $contractId, 'updated_at' => $now]);

        return $contractId;
    }

    /** @throws CustomerItemRuleException code_taken */
    public function assertCodeFree(?string $code): void
    {
        if ($code !== null && trim($code) !== '' && DB::table('contracts')->where('contract_code', trim($code))->exists()) {
            throw $this->codeTaken();
        }
    }

    /**
     * Applies an edit to a manual item. Keys left out of $input are not changed. Send both
     * contract dates as null to remove the item's contract.
     *
     * @param  array{item_name?:string, brand?:?string, serial_number?:string, branch_id?:string, contract_code?:?string, contract_start_date?:?string, contract_end_date?:?string}  $input
     *
     * @throws CustomerItemRuleException
     * @throws \App\Exceptions\CustomerServiceUnavailableException when a new contract needs the account's hospital
     */
    public function update(int $machineId, array $input, int|string|null $actorId): void
    {
        $preview = $this->findOrFail($machineId);
        $this->assertManual($preview);

        $wantsDates = !empty($input['contract_start_date']) && !empty($input['contract_end_date']);
        $clearsDates = array_key_exists('contract_start_date', $input) && array_key_exists('contract_end_date', $input)
            && empty($input['contract_start_date']) && empty($input['contract_end_date']);

        // A new contract belongs to the registering account's hospital (customer-service owns that link).
        $organizationId = null;
        if ($wantsDates && $preview->contract_id === null) {
            $account = $this->directory->accountsByIds([(int) $preview->client_ID])[(int) $preview->client_ID] ?? null;
            $organizationId = isset($account['organization_id']) ? (int) $account['organization_id'] : null;
        }

        $contractId = DB::transaction(function () use ($machineId, $input, $wantsDates, $clearsDates, $organizationId) {
            $machine = DB::table('machines')->where('machine_ID', $machineId)->lockForUpdate()->first();
            if (!$machine) {
                throw new CustomerItemRuleException(404, 'not_found', 'Item not found.');
            }
            $this->assertManual($machine);

            $isSoftware = $machine->asset_type === CustomerAssetService::TYPE_SOFTWARE;
            $update = [];

            if (array_key_exists('item_name', $input)) {
                $update['machine_name'] = trim((string) $input['item_name']);
            }
            if (array_key_exists('brand', $input)) {
                $brand = trim((string) ($input['brand'] ?? ''));
                $update['brand'] = $brand !== '' ? $brand : null;
            }
            if (array_key_exists('branch_id', $input)) {
                $update['branch_id'] = $input['branch_id'];
            }

            // Software serials are generated (SW-...) and never edited.
            if (!$isSoftware && array_key_exists('serial_number', $input)) {
                $serial = trim((string) $input['serial_number']);
                if ($serial !== (string) $machine->serial_number) {
                    $tickets = $this->ticketCount($machineId);
                    if ($tickets > 0) {
                        throw new CustomerItemRuleException(409, 'serial_locked', 'Locked because this item has tickets', ['ticket_count' => $tickets]);
                    }
                    if (DB::table('machines')->where('serial_number', $serial)->where('machine_ID', '<>', $machineId)->exists()) {
                        throw $this->serialTaken($serial);
                    }
                    $update['serial_number'] = $serial;
                }
            }

            $branchId = $update['branch_id'] ?? $machine->branch_id;
            $contractId = $machine->contract_id !== null ? (int) $machine->contract_id : null;
            $contract = $contractId !== null
                ? DB::table('contracts')->where('id', $contractId)->lockForUpdate()->first()
                : null;

            $touchesContract = $wantsDates || $clearsDates || !empty($input['contract_code']);
            if ($contract && $contract->source === Contract::SOURCE_CMS && $touchesContract) {
                throw new CustomerItemRuleException(409, 'item_on_cms_contract', 'This item is covered by a CMS contract, which only the CMS can change.');
            }

            if ($update !== []) {
                try {
                    DB::table('machines')->where('machine_ID', $machineId)->update($update + ['updated_at' => now()]);
                } catch (QueryException $e) {
                    if ($this->isUniqueViolation($e) && isset($update['serial_number'])) {
                        throw $this->serialTaken($update['serial_number']);
                    }
                    throw $e;
                }
            }

            if (!$contract) {
                if ($wantsDates) {
                    return $this->attachContract($machineId, $branchId, $organizationId, $input['contract_code'] ?? null, $input['contract_start_date'], $input['contract_end_date']);
                }
                if (!empty($input['contract_code'])) {
                    throw new CustomerItemRuleException(422, 'invalid', 'Validation failed.', [], [
                        'contract_start_date' => ['Enter the contract start and end dates to add a contract.'],
                    ]);
                }

                return null;
            }

            if ($clearsDates) {
                $this->unlinkAndPrune($machineId, $contract);

                return null;
            }

            $contractUpdate = [];
            if ($wantsDates) {
                $contractUpdate['start_date'] = $input['contract_start_date'];
                $contractUpdate['end_date'] = $input['contract_end_date'];
            }
            if (!empty($input['contract_code']) && trim($input['contract_code']) !== $contract->contract_code) {
                $contractUpdate['contract_code'] = trim($input['contract_code']);
            }
            // A contract that covers only this item follows the item's branch.
            if (isset($update['branch_id']) && $update['branch_id'] !== $contract->branch_id
                && !DB::table('machines')->where('contract_id', $contract->id)->where('machine_ID', '<>', $machineId)->exists()) {
                $contractUpdate['branch_id'] = $update['branch_id'];
            }

            if ($contractUpdate !== []) {
                try {
                    DB::table('contracts')->where('id', $contract->id)->update($contractUpdate + ['updated_at' => now()]);
                } catch (QueryException $e) {
                    if ($this->isUniqueViolation($e)) {
                        throw $this->codeTaken();
                    }
                    throw $e;
                }
            }

            return (int) $contract->id;
        });

        Log::info('superadmin customer item write', [
            'actor_id' => $actorId,
            'machine_id' => $machineId,
            'action' => 'update',
            'contract_id' => $contractId ?? ($preview->contract_id !== null ? (int) $preview->contract_id : null),
        ]);
    }

    /**
     * Deletes a manual item that has no tickets, and its manual contract once that covers nothing.
     *
     * @throws CustomerItemRuleException
     */
    public function delete(int $machineId, int|string|null $actorId): void
    {
        $contractId = DB::transaction(function () use ($machineId) {
            $machine = DB::table('machines')->where('machine_ID', $machineId)->lockForUpdate()->first();
            if (!$machine) {
                throw new CustomerItemRuleException(404, 'not_found', 'Item not found.');
            }
            $this->assertManual($machine);

            // Rechecked under the row lock: never let the cascade remove tickets.
            $tickets = $this->ticketCount($machineId);
            if ($tickets > 0) {
                throw new CustomerItemRuleException(409, 'item_has_tickets', "Has {$tickets} tickets, can't be deleted", ['ticket_count' => $tickets]);
            }

            $contract = $machine->contract_id !== null
                ? DB::table('contracts')->where('id', $machine->contract_id)->lockForUpdate()->first()
                : null;

            DB::table('machines')->where('machine_ID', $machineId)->delete();

            if ($contract) {
                $this->pruneIfEmpty($contract);
            }

            return $contract ? (int) $contract->id : null;
        });

        Log::info('superadmin customer item write', [
            'actor_id' => $actorId,
            'machine_id' => $machineId,
            'action' => 'delete',
            'contract_id' => $contractId,
        ]);
    }

    /** Other machines on the same contract as this one (0 without a contract). */
    public function sharedCount(int $machineId): int
    {
        $contractId = DB::table('machines')->where('machine_ID', $machineId)->value('contract_id');
        if ($contractId === null) {
            return 0;
        }

        return DB::table('machines')->where('contract_id', $contractId)->where('machine_ID', '<>', $machineId)->count();
    }

    public function ticketCount(int $machineId): int
    {
        return DB::table('tickets')->where('machine_ID', $machineId)->count();
    }

    private function unlinkAndPrune(int $machineId, object $contract): void
    {
        DB::table('machines')->where('machine_ID', $machineId)->update(['contract_id' => null, 'updated_at' => now()]);
        $this->pruneIfEmpty($contract);
    }

    /** Deletes a manual contract that no longer covers any machine. CMS contracts are left alone. */
    private function pruneIfEmpty(object $contract): void
    {
        if ($contract->source === Contract::SOURCE_MANUAL
            && !DB::table('machines')->where('contract_id', $contract->id)->exists()) {
            DB::table('contracts')->where('id', $contract->id)->delete();
        }
    }

    /** @throws CustomerItemRuleException */
    private function findOrFail(int $machineId): object
    {
        $machine = DB::table('machines')->where('machine_ID', $machineId)->first();
        if (!$machine) {
            throw new CustomerItemRuleException(404, 'not_found', 'Item not found.');
        }

        return $machine;
    }

    /** @throws CustomerItemRuleException */
    private function assertManual(object $machine): void
    {
        $source = $machine->source ?? MachineSource::CRMS;
        if ($source !== MachineSource::MANUAL) {
            $note = match ($source) {
                MachineSource::CMS => 'Managed by CMS',
                MachineSource::SEED => 'System starter software',
                default => 'Managed by CRMS',
            };
            throw new CustomerItemRuleException(409, 'item_read_only', "{$note}. This item can't be changed here.", ['source' => $source]);
        }
    }

    private function codeTaken(): CustomerItemRuleException
    {
        return new CustomerItemRuleException(409, 'code_taken', 'Another contract already uses this code.');
    }

    private function serialTaken(string $serial): CustomerItemRuleException
    {
        return new CustomerItemRuleException(409, 'serial_taken', "Serial {$serial} is already registered to another item.", ['serial_number' => $serial]);
    }

    /** Duplicate key only (MySQL 1062, Postgres 23505); SQLSTATE 23000 alone also covers foreign key failures. */
    private function isUniqueViolation(QueryException $e): bool
    {
        $driverCode = $e->errorInfo[1] ?? null;

        return (int) $driverCode === 1062
            || (string) $e->getCode() === '23505'
            || str_contains(strtolower($e->getMessage()), 'duplicate entry');
    }
}
