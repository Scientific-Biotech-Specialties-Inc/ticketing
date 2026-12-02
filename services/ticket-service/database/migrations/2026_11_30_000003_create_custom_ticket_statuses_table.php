<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Superadmin defined ticket statuses ("Pending Parts", "Diagnosing") that behave like a system
 * status. A ticket keeps its system ticket_status_ID; custom_status_id is only a display label on
 * top of it. The foreign keys never cascade: archived statuses are kept forever (no hard delete),
 * so old tickets and audit history still resolve.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('custom_ticket_statuses')) {
            Schema::create('custom_ticket_statuses', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('name', 40);
                $table->string('color_code', 7);
                // 'on_hold' or 'in_progress'. Never changes after create.
                $table->string('base_state', 20);
                $table->integer('sort_order')->default(0);
                $table->timestamp('archived_at')->nullable();
                $table->unsignedBigInteger('created_by')->nullable();
                $table->unsignedBigInteger('updated_by')->nullable();
                $table->timestamps();

                $table->index(['archived_at', 'sort_order'], 'custom_ticket_statuses_active_idx');
            });
        }

        if (Schema::hasTable('tickets') && !Schema::hasColumn('tickets', 'custom_status_id')) {
            Schema::table('tickets', function (Blueprint $table) {
                $table->unsignedBigInteger('custom_status_id')->nullable()->index();
                $table->foreign('custom_status_id', 'tickets_custom_status_id_fk')
                    ->references('id')->on('custom_ticket_statuses')
                    ->restrictOnDelete();
            });
        }

        if (Schema::hasTable('hold_requests') && !Schema::hasColumn('hold_requests', 'custom_status_id')) {
            Schema::table('hold_requests', function (Blueprint $table) {
                $table->unsignedBigInteger('custom_status_id')->nullable()->index();
                $table->foreign('custom_status_id', 'hold_requests_custom_status_id_fk')
                    ->references('id')->on('custom_ticket_statuses')
                    ->restrictOnDelete();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('hold_requests') && Schema::hasColumn('hold_requests', 'custom_status_id')) {
            Schema::table('hold_requests', function (Blueprint $table) {
                $table->dropForeign('hold_requests_custom_status_id_fk');
                $table->dropColumn('custom_status_id');
            });
        }

        if (Schema::hasTable('tickets') && Schema::hasColumn('tickets', 'custom_status_id')) {
            Schema::table('tickets', function (Blueprint $table) {
                $table->dropForeign('tickets_custom_status_id_fk');
                $table->dropColumn('custom_status_id');
            });
        }

        Schema::dropIfExists('custom_ticket_statuses');
    }
};
