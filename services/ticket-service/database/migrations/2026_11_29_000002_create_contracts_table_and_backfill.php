<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Contracts become their own table: one contract covers many machines, and a machine sits on at
 * most one contract (machines.contract_id). Tickets keep a snapshot of the machine's contract
 * status at the moment they were opened.
 *
 * The legacy per machine columns (contract_code, contract_end_date, cms_contract_active) are
 * backfilled here into one contract per distinct code. A machine with no code but an end date or a
 * CMS flag gets its own contract coded "CMS-M<machine_ID>". The legacy columns are dropped by the
 * next migration, only after it confirms every machine with legacy data is linked.
 *
 * organization_id stays null here: the hospital lives in customer-service, so the
 * contracts:link-organizations command fills it afterwards over REST.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('contracts')) {
            Schema::create('contracts', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('contract_code', 64)->unique();
                // The hospital is owned by customer-service, so there is no foreign key.
                $table->unsignedBigInteger('organization_id')->nullable()->index();
                $table->string('branch_id', 64)->nullable()->index();
                $table->date('start_date')->nullable();
                $table->date('end_date')->nullable();
                $table->string('source', 16);
                // Null for manual contracts; false once the CMS stops listing the contract.
                $table->boolean('cms_active')->nullable();
                $table->timestamps();
            });
        }

        if (Schema::hasTable('machines') && !Schema::hasColumn('machines', 'contract_id')) {
            Schema::table('machines', function (Blueprint $table) {
                $table->unsignedBigInteger('contract_id')->nullable()->index()->after('client_ID');
                $table->foreign('contract_id')->references('id')->on('contracts')->nullOnDelete();
            });
        }

        if (Schema::hasTable('tickets') && !Schema::hasColumn('tickets', 'contract_status_at_open')) {
            Schema::table('tickets', function (Blueprint $table) {
                $table->string('contract_status_at_open', 16)->nullable()->after('machine_ID');
            });
        }

        $this->backfill();
    }

    public function down(): void
    {
        if (Schema::hasTable('tickets') && Schema::hasColumn('tickets', 'contract_status_at_open')) {
            Schema::table('tickets', function (Blueprint $table) {
                $table->dropColumn('contract_status_at_open');
            });
        }

        if (Schema::hasTable('machines') && Schema::hasColumn('machines', 'contract_id')) {
            Schema::table('machines', function (Blueprint $table) {
                $table->dropForeign(['contract_id']);
                $table->dropIndex(['contract_id']);
                $table->dropColumn('contract_id');
            });
        }

        Schema::dropIfExists('contracts');
    }

    private function backfill(): void
    {
        if (!Schema::hasTable('machines') || !Schema::hasColumn('machines', 'contract_code')) {
            return;
        }

        $now = now();

        // One contract per distinct non empty code.
        $codes = DB::table('machines')
            ->whereNotNull('contract_code')
            ->whereRaw("TRIM(contract_code) <> ''")
            ->whereNull('contract_id')
            ->selectRaw('TRIM(contract_code) as code, MAX(contract_end_date) as end_date, MAX(cms_contract_active) as cms_active')
            ->groupByRaw('TRIM(contract_code)')
            ->get();

        foreach ($codes as $row) {
            $machineIds = DB::table('machines')
                ->whereRaw('TRIM(contract_code) = ?', [$row->code])
                ->pluck('machine_ID')
                ->all();

            $contractId = $this->upsertContract($row->code, [
                'end_date' => $row->end_date,
                'cms_active' => $row->cms_active === null ? null : (bool) $row->cms_active,
                'branch_id' => $this->mostCommonBranch($machineIds),
            ], $now);

            foreach (array_chunk($machineIds, 500) as $chunk) {
                DB::table('machines')->whereIn('machine_ID', $chunk)->update(['contract_id' => $contractId]);
            }
        }

        // Machines with contract data but no code each get their own contract.
        DB::table('machines')
            ->where(fn ($q) => $q->whereNull('contract_code')->orWhereRaw("TRIM(contract_code) = ''"))
            ->where(fn ($q) => $q->whereNotNull('contract_end_date')->orWhereNotNull('cms_contract_active'))
            ->whereNull('contract_id')
            ->orderBy('machine_ID')
            ->select(['machine_ID', 'branch_id', 'contract_end_date', 'cms_contract_active'])
            ->chunkById(500, function ($machines) use ($now) {
                foreach ($machines as $machine) {
                    $contractId = $this->upsertContract('CMS-M' . $machine->machine_ID, [
                        'end_date' => $machine->contract_end_date,
                        'cms_active' => $machine->cms_contract_active === null ? null : (bool) $machine->cms_contract_active,
                        'branch_id' => $machine->branch_id ?: null,
                    ], $now);
                    DB::table('machines')->where('machine_ID', $machine->machine_ID)->update(['contract_id' => $contractId]);
                }
            }, 'machine_ID');
    }

    private function upsertContract(string $code, array $attributes, $now): int
    {
        $existing = DB::table('contracts')->where('contract_code', $code)->value('id');
        if ($existing) {
            return (int) $existing;
        }

        return (int) DB::table('contracts')->insertGetId($attributes + [
            'contract_code' => $code,
            'organization_id' => null,
            'start_date' => null,
            'source' => 'cms',
            'created_at' => $now,
            'updated_at' => $now,
        ]);
    }

    /** The branch holding most of these machines; ties go to the alphabetically first slug. */
    private function mostCommonBranch(array $machineIds): ?string
    {
        if ($machineIds === []) {
            return null;
        }

        $branch = DB::table('machines')
            ->whereIn('machine_ID', $machineIds)
            ->whereNotNull('branch_id')
            ->where('branch_id', '<>', '')
            ->selectRaw('branch_id, COUNT(*) as total')
            ->groupBy('branch_id')
            ->orderByDesc('total')
            ->orderBy('branch_id')
            ->value('branch_id');

        return $branch ? (string) $branch : null;
    }
};
