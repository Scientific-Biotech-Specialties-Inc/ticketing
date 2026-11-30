<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Soft delete for hospitals. A deactivated hospital keeps its row, accounts and history, but is
 * hidden from hospital pickers and refuses new accounts, items and contracts. NULL means active.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('customer_organizations') && !Schema::hasColumn('customer_organizations', 'deactivated_at')) {
            Schema::table('customer_organizations', function (Blueprint $table) {
                $table->timestamp('deactivated_at')->nullable()->index()->after('normalized_name');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('customer_organizations', 'deactivated_at')) {
            Schema::table('customer_organizations', function (Blueprint $table) {
                $table->dropIndex(['deactivated_at']);
                $table->dropColumn('deactivated_at');
            });
        }
    }
};
