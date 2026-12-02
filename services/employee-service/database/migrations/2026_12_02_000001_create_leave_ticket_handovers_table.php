<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * One row per (leave, ticket) recording what happened to a leaver's open ticket: reassigned,
 * queued to the department, kept, dropped because a co-assignee carries on, dropped from an
 * escalation, or returned to CS. Only a `kept` row may later change; every other action is final
 * for that leave and ticket. The full history lives in ticket_audit_logs.
 *
 * handover_processed_at on the leave marks that the safety net finished its first full sweep.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('employee_leave_requests', 'handover_processed_at')) {
            Schema::table('employee_leave_requests', function (Blueprint $table) {
                $table->timestamp('handover_processed_at')->nullable()->after('decided_at');
            });
        }

        if (Schema::hasTable('leave_ticket_handovers')) {
            return;
        }

        Schema::create('leave_ticket_handovers', function (Blueprint $table) {
            $table->id();
            // Leaves are cancelled, never deleted, so a handover row never loses its leave.
            $table->foreignId('leave_request_id')->constrained('employee_leave_requests')->restrictOnDelete();
            $table->unsignedBigInteger('ticket_ID');
            $table->unsignedBigInteger('from_emp_id')->index();
            $table->enum('action', ['reassigned', 'queued', 'kept', 'co_assignee_dropped', 'escalation_dropped', 'returned_to_cs']);
            $table->json('to_emp_ids')->nullable();
            $table->unsignedBigInteger('department_id')->nullable();
            $table->enum('actor_type', ['user', 'system']);
            $table->unsignedBigInteger('actor_emp_id')->nullable();
            $table->string('note', 500)->nullable();
            $table->timestamps();

            $table->unique(['leave_request_id', 'ticket_ID'], 'uniq_leave_ticket_handover');
            $table->foreign('ticket_ID')->references('ticket_ID')->on('tickets');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('leave_ticket_handovers');

        if (Schema::hasColumn('employee_leave_requests', 'handover_processed_at')) {
            Schema::table('employee_leave_requests', function (Blueprint $table) {
                $table->dropColumn('handover_processed_at');
            });
        }
    }
};
