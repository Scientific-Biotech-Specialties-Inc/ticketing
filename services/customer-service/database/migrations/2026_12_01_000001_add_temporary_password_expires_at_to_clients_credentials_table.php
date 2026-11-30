<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * When the temporary password from the welcome email stops working. Set when an account is
 * created with a welcome email, cleared once the customer sets their own password. NULL means
 * no limit, so accounts that existed before this column keep signing in as they did.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('clients_credentials') && !Schema::hasColumn('clients_credentials', 'temporary_password_expires_at')) {
            Schema::table('clients_credentials', function (Blueprint $table) {
                $table->timestamp('temporary_password_expires_at')->nullable()->after('password_change_at');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('clients_credentials', 'temporary_password_expires_at')) {
            Schema::table('clients_credentials', function (Blueprint $table) {
                $table->dropColumn('temporary_password_expires_at');
            });
        }
    }
};
