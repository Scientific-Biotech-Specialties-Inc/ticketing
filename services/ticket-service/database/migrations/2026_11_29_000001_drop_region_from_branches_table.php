<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Branches mirror the auth module, which has no region. The column was never maintained,
 * so it is dropped. Guarded so a fresh database (which never creates it) and a rerun are no ops.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('branches') && Schema::hasColumn('branches', 'region')) {
            Schema::table('branches', function (Blueprint $table) {
                $table->dropColumn('region');
            });
        }
    }

    public function down(): void
    {
        // Old values cannot be restored; the column comes back empty.
        if (Schema::hasTable('branches') && !Schema::hasColumn('branches', 'region')) {
            Schema::table('branches', function (Blueprint $table) {
                $table->string('region')->nullable()->after('code');
            });
        }
    }
};
