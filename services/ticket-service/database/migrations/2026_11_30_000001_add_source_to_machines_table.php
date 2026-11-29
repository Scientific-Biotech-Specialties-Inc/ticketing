<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Records where each machine came from, so the Super Admin pages know which items they may edit
 * and starter software is no longer guessed from its serial.
 *
 *   cms     synced from the CMS (equipment_uid set); the CMS owns it
 *   crms    pushed by the CRMS; the CRMS owns it
 *   manual  created by hand on the Super Admin Customers page; editable there
 *   seed    starter software added by the system
 *
 * The default is crms, so a writer that forgets to set the column produces a read only row
 * instead of an editable one. The backfill runs in order and only ever moves a row away from the
 * default when the evidence is unambiguous; everything else stays crms (read only).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('machines') || Schema::hasColumn('machines', 'source')) {
            return;
        }

        Schema::table('machines', function (Blueprint $table) {
            $table->string('source', 16)->default('crms')->after('asset_type');
            $table->index('source', 'machines_source_index');
        });

        $this->backfill();
    }

    /**
     * Ordered backfill. Public so a test can run it inside a transaction (no DDL involved).
     */
    public function backfill(): void
    {
        // 1. The CMS sync is the only writer of equipment_uid.
        DB::table('machines')->whereNotNull('equipment_uid')->update(['source' => 'cms']);

        // 2. Starter software: serial is exactly SW-<client_ID>-<seed code>.
        $codes = array_values(array_filter(array_map(
            fn ($item) => strtoupper(trim((string) ($item['code'] ?? ''))),
            (array) config('assets.seed_software', [])
        )));
        foreach ($codes as $code) {
            DB::table('machines')
                ->whereNull('equipment_uid')
                ->where('asset_type', 'software')
                ->whereRaw("serial_number = CONCAT('SW-', client_ID, '-', ?)", [$code])
                ->update(['source' => 'seed']);
        }

        // 3. Super Admin software: SW-<client_ID>-<8 letters or digits> that is not a seed code.
        $manual = DB::table('machines')
            ->whereNull('equipment_uid')
            ->where('asset_type', 'software')
            ->where('source', 'crms')
            ->whereRaw("serial_number LIKE CONCAT('SW-', client_ID, '-%')")
            ->whereRaw("CHAR_LENGTH(serial_number) = CHAR_LENGTH(CONCAT('SW-', client_ID, '-')) + 8")
            ->whereRaw("serial_number REGEXP '^SW-[0-9]+-[A-Za-z0-9]+$'");
        if ($codes !== []) {
            $manual->whereNotIn(DB::raw("SUBSTRING(serial_number, CHAR_LENGTH(CONCAT('SW-', client_ID, '-')) + 1)"), $codes);
        }
        $manual->update(['source' => 'manual']);

        // 4. Everything else keeps the default, crms.
    }

    public function down(): void
    {
        if (!Schema::hasTable('machines') || !Schema::hasColumn('machines', 'source')) {
            return;
        }

        Schema::table('machines', function (Blueprint $table) {
            $table->dropIndex('machines_source_index');
            $table->dropColumn('source');
        });
    }
};
