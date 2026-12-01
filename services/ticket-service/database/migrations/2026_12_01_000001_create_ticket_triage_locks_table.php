<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ticket_triage_locks')) {
            return;
        }

        Schema::create('ticket_triage_locks', function (Blueprint $table) {
            $table->unsignedBigInteger('ticket_id')->primary();
            $table->unsignedBigInteger('locked_by')->index();
            $table->string('locked_by_name', 150);
            $table->timestamp('locked_at');
            $table->timestamp('expires_at')->index();

            $table->foreign('ticket_id')
                ->references('ticket_ID')
                ->on('tickets')
                ->cascadeOnDelete();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ticket_triage_locks');
    }
};
