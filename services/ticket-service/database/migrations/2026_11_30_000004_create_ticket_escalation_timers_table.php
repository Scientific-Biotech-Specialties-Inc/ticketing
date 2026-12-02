<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * One row per team lead escalation: the countdown after which the ticket steps up to the branch
 * admin on its own. open_ticket_id holds the ticket id only while the timer is running or paused
 * and is nulled when it ends, so its UNIQUE index allows at most one open timer per ticket while
 * keeping every finished timer as history.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ticket_escalation_timers')) {
            return;
        }

        Schema::create('ticket_escalation_timers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('open_ticket_id')->nullable()->unique();
            $table->foreignId('ticket_ID')->constrained('tickets', 'ticket_ID')->cascadeOnDelete();
            // The escalated_to_managers audit row that started it; no FK so audit rows never cascade.
            $table->unsignedBigInteger('audit_log_id')->nullable();
            $table->integer('branch_id');
            $table->integer('priority_ID');
            $table->json('team_lead_ids');
            $table->integer('window_minutes');
            $table->enum('clock', ['wall', 'business']);
            $table->unsignedTinyInteger('reminder_percent');
            $table->dateTime('started_at');
            $table->dateTime('due_at')->nullable();
            $table->dateTime('reminder_at')->nullable();
            $table->dateTime('paused_at')->nullable();
            $table->integer('remaining_minutes')->nullable();
            $table->dateTime('reminder_sent_at')->nullable();
            $table->enum('state', ['running', 'paused', 'stopped', 'stepped_up']);
            $table->string('stop_reason', 32)->nullable();
            $table->unsignedBigInteger('stopped_by')->nullable();
            $table->dateTime('stopped_at')->nullable();
            $table->dateTime('stepped_up_at')->nullable();
            $table->string('step_up_reason', 32)->nullable();
            $table->timestamps();

            $table->index(['state', 'due_at']);
            $table->index(['state', 'reminder_at']);
            $table->index(['ticket_ID', 'state']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ticket_escalation_timers');
    }
};
