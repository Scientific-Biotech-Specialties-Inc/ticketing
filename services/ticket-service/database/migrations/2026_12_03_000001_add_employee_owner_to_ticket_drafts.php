<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Employees save drafts too. Customer and employee ids overlap, so an employee draft is owned through
 * its own emp_id column and leaves client_id empty.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('ticket_drafts')) {
            return;
        }

        if (!Schema::hasColumn('ticket_drafts', 'emp_id')) {
            Schema::table('ticket_drafts', function (Blueprint $table) {
                $table->unsignedBigInteger('emp_id')->nullable()->index()->after('client_id');
            });
        }

        DB::statement('ALTER TABLE ticket_drafts MODIFY client_id BIGINT UNSIGNED NULL');
    }

    public function down(): void
    {
        if (!Schema::hasTable('ticket_drafts') || !Schema::hasColumn('ticket_drafts', 'emp_id')) {
            return;
        }

        // Employee drafts have no client_id, so they cannot exist under the old schema.
        DB::table('ticket_drafts')->whereNull('client_id')->delete();
        DB::statement('ALTER TABLE ticket_drafts MODIFY client_id BIGINT UNSIGNED NOT NULL');

        Schema::table('ticket_drafts', function (Blueprint $table) {
            $table->dropIndex(['emp_id']);
            $table->dropColumn('emp_id');
        });
    }
};
