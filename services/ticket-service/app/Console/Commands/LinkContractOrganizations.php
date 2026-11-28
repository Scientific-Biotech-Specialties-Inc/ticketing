<?php

namespace App\Console\Commands;

use App\Services\CustomerDirectoryClient;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Fills contracts.organization_id for contracts that have none (mostly the ones backfilled from
 * the old per machine contract columns).
 *
 * A contract's hospital is the hospital that owns most of its machines (machines.client_ID is the
 * registering account; customer-service maps accounts to hospitals). Ties go to the lowest
 * hospital id. Contracts that already have a hospital are never touched, so a rerun is safe.
 *
 *   php artisan contracts:link-organizations
 *   php artisan contracts:link-organizations --dry-run
 */
class LinkContractOrganizations extends Command
{
    protected $signature = 'contracts:link-organizations {--dry-run : Print what would change without writing}';

    protected $description = 'Set the hospital of contracts that have none, from the hospital owning most of their machines.';

    public function handle(CustomerDirectoryClient $directory): int
    {
        $dryRun = (bool) $this->option('dry-run');

        $pairs = DB::table('contracts as c')
            ->join('machines as m', 'm.contract_id', '=', 'c.id')
            ->whereNull('c.organization_id')
            ->whereNotNull('m.client_ID')
            ->select(['c.id as contract_id', 'm.client_ID as client_id'])
            ->get();

        if ($pairs->isEmpty()) {
            $this->info('Every contract with machines already has a hospital. Nothing to do.');
            return self::SUCCESS;
        }

        try {
            $orgByClient = [];
            foreach (array_chunk($pairs->pluck('client_id')->map(fn ($id) => (int) $id)->unique()->values()->all(), 1000) as $chunk) {
                $orgByClient += $directory->organizationsForClients($chunk);
            }
        } catch (\Throwable $e) {
            $this->error('Customer service is unavailable: ' . $e->getMessage());
            return self::FAILURE;
        }

        $votes = [];
        foreach ($pairs as $pair) {
            $orgId = $orgByClient[(int) $pair->client_id] ?? null;
            if ($orgId !== null) {
                $votes[(int) $pair->contract_id][$orgId] = ($votes[(int) $pair->contract_id][$orgId] ?? 0) + 1;
            }
        }

        $linked = 0;
        foreach ($votes as $contractId => $counts) {
            uksort($counts, fn ($a, $b) => ($counts[$b] <=> $counts[$a]) ?: ($a <=> $b));
            $orgId = (int) array_key_first($counts);

            if (count($counts) > 1) {
                $this->warn("Contract {$contractId} covers machines of " . count($counts) . " hospitals; linking it to hospital {$orgId} (most machines).");
            }

            if (!$dryRun) {
                // Only fill an empty hospital, so a rerun or a concurrent sync never overwrites one.
                $linked += DB::table('contracts')->where('id', $contractId)->whereNull('organization_id')
                    ->update(['organization_id' => $orgId, 'updated_at' => now()]);
            } else {
                $linked++;
            }
        }

        $this->info(($dryRun ? 'Contracts that would be linked: ' : 'Contracts linked: ') . $linked);

        return self::SUCCESS;
    }
}
