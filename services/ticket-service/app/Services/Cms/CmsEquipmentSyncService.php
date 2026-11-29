<?php

namespace App\Services\Cms;

use App\Exceptions\CustomerProvisioningException;
use App\Models\Contract;
use App\Support\MachineSource;
use App\Services\CrmsMachineSyncService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Spec 3.1: pulls customers' equipment from the CMS (source of truth) into ticket-service machines.
 *
 * - Upserts on equipment_uid, falling back to serial_number (links machines the CRMS push created).
 * - Customers are found or created through customer-service (REST); a CMS customer without a valid
 *   email cannot get a portal account, so that row is skipped and counted, never half written.
 * - Each row's contract is upserted into contracts by contract_code (a row with no code but an end
 *   date gets its own "CMS-M<machine_ID>" contract) and the machine is linked to it.
 * - Incremental by default (updated_since cursor). A full run also marks every CMS contract it did
 *   not see as cms_active = false; contracts and machines are never deleted (tickets reference them).
 * - When the CMS is unreachable nothing local changes; the failure is recorded for the UI banner.
 */
class CmsEquipmentSyncService
{
    public const STATUS_KEY = 'cms_ts:status';
    public const CURSOR_KEY = 'cms_ts:cursor';
    private const LOCK_KEY = 'cms_ts:sync-lock';

    /** CMS lifecycle values that mean the contract no longer covers the machine. */
    private const INACTIVE_LIFECYCLES = ['expired', 'inactive', 'terminated', 'cancelled', 'canceled'];

    /**
     * Contracts already written in this run, by code, so rows sharing a code merge: the latest end
     * date and the earliest start date win, and the contract is active when any of its rows is.
     *
     * @var array<string, array{start_date:?string, end_date:?string, cms_active:bool}>
     */
    private array $runContracts = [];

    public function __construct(private CmsTsClient $client, private CrmsMachineSyncService $machines)
    {
    }

    /**
     * @return array{outcome:string, mode?:string, message?:string, summary?:array<string, mixed>}
     *         outcome: synced, partial (page limit hit), failed, not_configured or busy
     */
    public function run(bool $full = false, bool $includePending = false): array
    {
        if (!$this->client->isConfigured()) {
            $this->recordStatus(false, 'not_configured', 'CMS integration is not configured.');

            return ['outcome' => 'not_configured', 'message' => 'CMS integration is not configured.'];
        }

        $lock = Cache::lock(self::LOCK_KEY, 600);
        if (!$lock->get()) {
            return ['outcome' => 'busy', 'message' => 'A CMS sync is already running.'];
        }

        try {
            return $this->runLocked($full, $includePending);
        } finally {
            $lock->release();
        }
    }

    /**
     * Last recorded sync state, safe for any signed in user (no internal error details).
     *
     * @return array{configured:bool, reachable:?bool, reason:?string, message:?string, last_attempt_at:?string, last_success_at:?string, summary:?array}
     */
    public function status(): array
    {
        $stored = Cache::get(self::STATUS_KEY, []);

        return [
            'configured' => $this->client->isConfigured(),
            'reachable' => $stored['reachable'] ?? null,
            'reason' => $stored['reason'] ?? null,
            'message' => $stored['message'] ?? null,
            'last_attempt_at' => $stored['last_attempt_at'] ?? null,
            'last_success_at' => $stored['last_success_at'] ?? null,
            'summary' => $stored['summary'] ?? null,
        ];
    }

    private function runLocked(bool $full, bool $includePending): array
    {
        $cursor = Cache::get(self::CURSOR_KEY);
        $mode = ($full || !$cursor) ? 'full' : 'incremental';

        $query = array_filter([
            'include_pending' => $includePending ? 'true' : null,
            'updated_since' => $mode === 'incremental' ? $cursor : null,
        ]);

        $result = $this->client->fetchSync($query);
        if (!$result->ok) {
            $this->recordStatus(false, $result->reason, $result->message);

            return ['outcome' => 'failed', 'mode' => $mode, 'message' => $result->message];
        }

        $summary = ['received' => count($result->rows), 'created' => 0, 'updated' => 0, 'unchanged' => 0,
            'skipped' => 0, 'failed' => 0, 'deactivated' => 0, 'skipped_reasons' => []];
        $this->runContracts = [];
        $newestUpdate = $cursor;

        foreach ($result->rows as $row) {
            [$status, $uid, $reason] = $this->syncRow($row);
            $summary[$status]++;
            if ($status === 'skipped') {
                $summary['skipped_reasons'][$reason] = ($summary['skipped_reasons'][$reason] ?? 0) + 1;
            }

            $updatedAt = $this->isoOrNull($row['updated_at'] ?? ($row['equipment']['updated_at'] ?? null));
            if ($updatedAt !== null && ($newestUpdate === null || strcmp($updatedAt, $newestUpdate) > 0)) {
                $newestUpdate = $updatedAt;
            }
        }

        if ($mode === 'full' && $result->complete) {
            $summary['deactivated'] = $this->deactivateUnlisted(array_keys($this->runContracts), count($result->rows));
        }

        // Advance the cursor only after a complete read with no failed rows, so a cut short run or a
        // row customer-service could not provision is read again next time (unchanged rows are no-ops).
        if ($result->complete && $summary['failed'] === 0 && $newestUpdate !== null) {
            Cache::forever(self::CURSOR_KEY, $newestUpdate);
        }

        $this->recordStatus(true, null, null, $summary);
        Log::info('CMS sync finished', ['mode' => $mode] + $summary);

        return ['outcome' => $result->complete ? 'synced' : 'partial', 'mode' => $mode, 'summary' => $summary];
    }

    /**
     * @return array{0:string, 1:?string, 2:?string} status, equipment_uid (when known), skip reason
     */
    private function syncRow(array $row): array
    {
        $equipment = is_array($row['equipment'] ?? null) ? $row['equipment'] : [];
        $customer = is_array($row['customer'] ?? null) ? $row['customer'] : [];

        $uid = $this->clean($row['equipment_uid'] ?? ($equipment['equipment_uid'] ?? null));
        $serial = $this->clean($equipment['serial_number'] ?? null);
        if ($uid === null || $serial === null) {
            return ['skipped', $uid, 'missing_equipment_uid_or_serial'];
        }

        $email = $this->clean($customer['customer_email'] ?? null);
        if ($email === null || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
            return ['skipped', $uid, 'no_customer_email'];
        }

        $customerName = $this->clean($customer['customer_name'] ?? null);
        if ($customerName === null) {
            return ['skipped', $uid, 'no_customer_name'];
        }

        $branchName = $this->clean($row['sbsi_branch'] ?? ($equipment['sbsi_branch'] ?? null));
        $branch = $branchName !== null ? $this->machines->resolveBranch($branchName) : null;
        if ($branchName !== null && $branch === null) {
            Log::warning('CMS sync: unknown SBSI branch, machine saved without a branch', ['equipment_uid' => $uid, 'branch' => $branchName]);
        }

        $endDate = $this->dateOrNull($row['end_date'] ?? ($equipment['end_date'] ?? null));
        $startDate = $this->dateOrNull($row['start_date'] ?? ($equipment['start_date'] ?? null));
        $contractCode = $this->limit($this->clean($row['contract_code'] ?? ($equipment['contract_code'] ?? null)), 64);

        try {
            $outcome = $this->machines->sync([
                'machine_name' => $this->machineName($equipment, $serial),
                'brand' => $this->limit($this->clean($equipment['brand'] ?? null)),
                'serial_number' => $this->limit($serial),
                'customer_name' => $this->limit($customerName),
                'customer_email' => $email,
                'customer_contact_number' => $this->limit($this->clean($customer['contact_number'] ?? null), 50),
                'customer_address' => $this->limit($this->clean($customer['address'] ?? null), 500),
                // Off by default (CMS_TS_SEND_WELCOME_EMAIL): accounts are created silently and the
                // customer signs in through Forgot Password.
                'send_welcome_email' => (bool) config('services.cms_ts.send_welcome_email', false),
            ], $branch, MachineSource::CMS, [
                'model' => $this->limit($this->clean($equipment['model'] ?? null)),
                'cms_customer_uid' => $this->limit($this->clean($row['customer_uid'] ?? ($customer['customer_uid'] ?? null)), 64),
            ], $this->limit($uid, 64));

            $code = $contractCode ?? ($endDate !== null ? Contract::CMS_CODE_PREFIX . 'M' . $outcome['machine_ID'] : null);
            if ($code !== null) {
                $this->upsertContract($code, (int) $outcome['machine_ID'], [
                    'start_date' => $startDate,
                    'end_date' => $endDate,
                    'cms_active' => $this->contractActive($row),
                    'branch_id' => $branch?->slug,
                    'organization_id' => $outcome['organization_id'] ?? null,
                ]);
            }
        } catch (CustomerProvisioningException $e) {
            Log::warning('CMS sync: customer provisioning failed', ['equipment_uid' => $uid, 'error' => $e->getMessage()]);

            return ['failed', $uid, null];
        } catch (\Throwable $e) {
            Log::error('CMS sync: could not save machine', ['equipment_uid' => $uid, 'error' => $e->getMessage()]);

            return ['failed', $uid, null];
        }

        return [$outcome['status'], $uid, null];
    }

    /**
     * Writes one row's contract and links the machine to it.
     *
     * - The first row of a code in this run sets end_date (and start_date when the row has one);
     *   later rows of the same code keep the latest end and the earliest start.
     * - branch_id is set only while the contract has none.
     * - organization_id is set only while the contract has none and the provision returned one;
     *   a different hospital is logged as a mismatch and never overwritten.
     *
     * @param  array{start_date:?string, end_date:?string, cms_active:bool, branch_id:?string, organization_id:?int}  $row
     */
    private function upsertContract(string $code, int $machineId, array $row): void
    {
        $merged = $this->mergeRunContract($code, $row);

        DB::transaction(function () use ($code, $machineId, $row, $merged) {
            $contract = DB::table('contracts')->where('contract_code', $code)->lockForUpdate()->first();
            $now = now();

            if (!$contract) {
                $contractId = (int) DB::table('contracts')->insertGetId([
                    'contract_code' => $code,
                    'organization_id' => $row['organization_id'],
                    'branch_id' => $row['branch_id'],
                    'start_date' => $merged['start_date'],
                    'end_date' => $merged['end_date'],
                    'source' => Contract::SOURCE_CMS,
                    'cms_active' => $merged['cms_active'],
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            } else {
                $contractId = (int) $contract->id;

                if ($contract->source !== Contract::SOURCE_CMS) {
                    Log::warning('CMS sync took over a manual contract with the same code', ['contract_id' => $contractId, 'contract_code' => $code]);
                }

                $update = [
                    'source' => Contract::SOURCE_CMS,
                    'end_date' => $merged['end_date'],
                    'cms_active' => $merged['cms_active'] ? 1 : 0,
                ];
                if ($merged['start_date'] !== null) {
                    $update['start_date'] = $merged['start_date'];
                }
                if (empty($contract->branch_id) && $row['branch_id'] !== null) {
                    $update['branch_id'] = $row['branch_id'];
                }
                if ($row['organization_id'] !== null) {
                    if ($contract->organization_id === null) {
                        $update['organization_id'] = $row['organization_id'];
                    } elseif ((int) $contract->organization_id !== (int) $row['organization_id']) {
                        Log::warning('CMS sync: contract hospital mismatch, keeping the stored hospital', [
                            'contract_id' => $contractId,
                            'contract_code' => $code,
                            'stored_organization_id' => (int) $contract->organization_id,
                            'row_organization_id' => (int) $row['organization_id'],
                        ]);
                    }
                }

                // Compare as strings so an unchanged row writes nothing.
                $changed = array_filter(
                    $update,
                    fn ($value, $key) => (string) ($contract->{$key} ?? '') !== (string) ($value ?? ''),
                    ARRAY_FILTER_USE_BOTH
                );
                if ($changed !== []) {
                    DB::table('contracts')->where('id', $contractId)->update($changed + ['updated_at' => $now]);
                }
            }

            DB::table('machines')->where('machine_ID', $machineId)
                ->where(fn ($q) => $q->whereNull('contract_id')->orWhere('contract_id', '<>', $contractId))
                ->update(['contract_id' => $contractId, 'updated_at' => $now]);
        });
    }

    /** @return array{start_date:?string, end_date:?string, cms_active:bool} */
    private function mergeRunContract(string $code, array $row): array
    {
        $previous = $this->runContracts[$code] ?? null;

        $merged = $previous === null
            ? ['start_date' => $row['start_date'], 'end_date' => $row['end_date'], 'cms_active' => $row['cms_active']]
            : [
                'start_date' => $this->earliest($previous['start_date'], $row['start_date']),
                'end_date' => $this->latest($previous['end_date'], $row['end_date']),
                'cms_active' => $previous['cms_active'] || $row['cms_active'],
            ];

        return $this->runContracts[$code] = $merged;
    }

    private function earliest(?string $a, ?string $b): ?string
    {
        return $a === null ? $b : ($b === null ? $a : min($a, $b));
    }

    private function latest(?string $a, ?string $b): ?string
    {
        return $a === null ? $b : ($b === null ? $a : max($a, $b));
    }

    /**
     * A full CMS read lists every live contract, so a CMS contract missing from it no longer covers
     * anything. Contracts are never deleted.
     *
     * @param  array<int, string>  $seenCodes
     */
    private function deactivateUnlisted(array $seenCodes, int $rowsReceived): int
    {
        if ($rowsReceived === 0 || $seenCodes === []) {
            // An empty feed is far more likely a CMS fault than every contract ending at once.
            Log::warning('CMS sync: full read returned no contracts, nothing deactivated');

            return 0;
        }

        $affected = 0;
        DB::table('contracts')
            ->where('source', Contract::SOURCE_CMS)
            ->where(fn ($q) => $q->whereNull('cms_active')->orWhere('cms_active', true))
            ->orderBy('id')
            ->select(['id', 'contract_code'])
            ->chunkById(500, function ($rows) use ($seenCodes, &$affected) {
                $ids = $rows->reject(fn ($row) => in_array($row->contract_code, $seenCodes, true))->pluck('id')->all();
                if ($ids !== []) {
                    $affected += DB::table('contracts')->whereIn('id', $ids)
                        ->update(['cms_active' => false, 'updated_at' => now()]);
                }
            });

        return $affected;
    }

    /** The CMS approval and lifecycle check; dates are judged separately by ContractStatus. */
    private function contractActive(array $row): bool
    {
        $approval = strtolower((string) ($row['approval_status'] ?? 'approved'));
        $lifecycle = strtolower((string) ($row['lifecycle_status'] ?? 'active'));

        return $approval === 'approved'
            && !in_array($lifecycle, self::INACTIVE_LIFECYCLES, true);
    }

    /**
     * CMS leaves equipment_name empty for software products, but customers pick machines by name.
     */
    private function machineName(array $equipment, string $serial): string
    {
        $name = $this->clean($equipment['equipment_name'] ?? null)
            ?? $this->clean(trim(($equipment['brand'] ?? '') . ' ' . ($equipment['model'] ?? '')))
            ?? $this->clean($equipment['item_code'] ?? null)
            ?? $serial;

        return $this->limit($name);
    }

    private function recordStatus(bool $reachable, ?string $reason, ?string $message, ?array $summary = null): void
    {
        $previous = Cache::get(self::STATUS_KEY, []);
        $now = now()->toIso8601String();

        Cache::forever(self::STATUS_KEY, [
            'reachable' => $reachable,
            'reason' => $reason,
            'message' => $message,
            'last_attempt_at' => $now,
            'last_success_at' => $reachable ? $now : ($previous['last_success_at'] ?? null),
            'summary' => $summary ?? ($previous['summary'] ?? null),
        ]);
    }

    private function clean(mixed $value): ?string
    {
        if (!is_scalar($value)) {
            return null;
        }
        $value = trim((string) $value);

        return $value === '' ? null : $value;
    }

    private function limit(?string $value, int $max = 255): ?string
    {
        return $value === null ? null : mb_substr($value, 0, $max);
    }

    private function dateOrNull(mixed $value): ?string
    {
        $value = $this->clean($value);
        if ($value === null) {
            return null;
        }

        try {
            return Carbon::parse($value)->toDateString();
        } catch (\Throwable) {
            return null;
        }
    }

    private function isoOrNull(mixed $value): ?string
    {
        $value = $this->clean($value);
        if ($value === null) {
            return null;
        }

        try {
            return Carbon::parse($value)->utc()->toIso8601String();
        } catch (\Throwable) {
            return null;
        }
    }
}
