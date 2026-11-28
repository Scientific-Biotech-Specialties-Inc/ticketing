<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Drops the per machine contract columns now that contracts live in their own table.
 *
 * Destructive, so it first proves the previous backfill linked every machine that carried legacy
 * contract data. If any such machine has no contract_id it aborts and changes nothing.
 * down() adds the columns back and fills them from each machine's contract.
 */
return new class extends Migration
{
    private const LEGACY = ['contract_code', 'contract_end_date', 'cms_contract_active'];

    public function up(): void
    {
        if (!Schema::hasTable('machines') || !Schema::hasColumn('machines', 'contract_code')) {
            return;
        }

        $withLegacyData = fn () => DB::table('machines')->where(fn ($q) => $q
            ->where(fn ($c) => $c->whereNotNull('contract_code')->whereRaw("TRIM(contract_code) <> ''"))
            ->orWhereNotNull('contract_end_date')
            ->orWhereNotNull('cms_contract_active'));

        $total = $withLegacyData()->count();
        $linked = $withLegacyData()->whereNotNull('contract_id')->count();

        if ($total !== $linked) {
            throw new \RuntimeException(sprintf(
                'Refusing to drop legacy contract columns: %d of %d machines with contract data have no contract_id. '
                . 'Rerun the contracts backfill (2026_11_29_000002) and check those machines before migrating again.',
                $total - $linked,
                $total
            ));
        }

        Schema::table('machines', function (Blueprint $table) {
            $table->dropColumn(self::LEGACY);
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('machines') || Schema::hasColumn('machines', 'contract_code')) {
            return;
        }

        Schema::table('machines', function (Blueprint $table) {
            $table->string('contract_code', 64)->nullable()->after('cms_customer_uid');
            $table->date('contract_end_date')->nullable()->after('contract_code');
            $table->boolean('cms_contract_active')->nullable()->after('contract_end_date');
        });

        if (Schema::hasTable('contracts')) {
            DB::table('machines')
                ->join('contracts', 'contracts.id', '=', 'machines.contract_id')
                ->update([
                    'machines.contract_code' => DB::raw('contracts.contract_code'),
                    'machines.contract_end_date' => DB::raw('contracts.end_date'),
                    'machines.cms_contract_active' => DB::raw('contracts.cms_active'),
                ]);
        }
    }
};
