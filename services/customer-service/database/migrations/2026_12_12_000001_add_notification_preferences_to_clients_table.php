<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The customer's own notification channel choices. They used to live only in Redis, which the
 * Azure deployment does not persist, so every Redis restart silently switched every customer
 * back to both channels on. Both default to on, matching what customers got before they chose.
 * Services that send customer notifications read these columns; only customer-service writes them.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('clients')) {
            return;
        }

        Schema::table('clients', function (Blueprint $table) {
            if (!Schema::hasColumn('clients', 'notify_email')) {
                $table->boolean('notify_email')->default(true);
            }
            if (!Schema::hasColumn('clients', 'notify_in_app')) {
                $table->boolean('notify_in_app')->default(true);
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('clients')) {
            return;
        }

        Schema::table('clients', function (Blueprint $table) {
            if (Schema::hasColumn('clients', 'notify_in_app')) {
                $table->dropColumn('notify_in_app');
            }
            if (Schema::hasColumn('clients', 'notify_email')) {
                $table->dropColumn('notify_email');
            }
        });
    }
};
