<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('tickets')) {
            DB::table('tickets')
                ->whereNull('updated_at')
                ->whereNotNull('created_at')
                ->update(['updated_at' => DB::raw('created_at')]);

            $existing = $this->existingIndexes('tickets');
            Schema::table('tickets', function (Blueprint $table) use ($existing) {
                if (!in_array('idx_tickets_branch_updated_at', $existing, true) && Schema::hasColumn('tickets', 'branch_id')) {
                    $table->index(['branch_id', 'updated_at'], 'idx_tickets_branch_updated_at');
                }
                if (!in_array('idx_tickets_customer_recent', $existing, true) && Schema::hasColumn('tickets', 'is_internal')) {
                    $table->index(['created_by', 'is_internal', 'created_at', 'ticket_ID'], 'idx_tickets_customer_recent');
                }
                if (!in_array('idx_tickets_assigned_to_updated_at', $existing, true)) {
                    $table->index(['assigned_to', 'updated_at'], 'idx_tickets_assigned_to_updated_at');
                }
            });
        }

        if (Schema::hasTable('ticket_assignments')) {
            $existing = $this->existingIndexes('ticket_assignments');
            Schema::table('ticket_assignments', function (Blueprint $table) use ($existing) {
                if (!in_array('idx_ta_emp_status_ticket', $existing, true)) {
                    $table->index(['employee_ID', 'assignment_status', 'ticket_ID'], 'idx_ta_emp_status_ticket');
                }
                if (!in_array('idx_ta_ticket_completed_id', $existing, true)) {
                    $table->index(['ticket_ID', 'completed_at', 'assignment_ID'], 'idx_ta_ticket_completed_id');
                }
            });
        }

        if (Schema::hasTable('ticket_audit_logs')) {
            $existing = $this->existingIndexes('ticket_audit_logs');
            Schema::table('ticket_audit_logs', function (Blueprint $table) use ($existing) {
                if (!in_array('idx_tal_action_type_ticket', $existing, true)) {
                    $table->index(['action_type', 'ticket_ID'], 'idx_tal_action_type_ticket');
                }
            });
        }

        if (Schema::hasTable('reassignment_requests')) {
            $existing = $this->existingIndexes('reassignment_requests');
            Schema::table('reassignment_requests', function (Blueprint $table) use ($existing) {
                if (!in_array('idx_rr_ticket_status', $existing, true)) {
                    $table->index(['ticket_id', 'status'], 'idx_rr_ticket_status');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('tickets')) {
            $existing = $this->existingIndexes('tickets');
            Schema::table('tickets', function (Blueprint $table) use ($existing) {
                foreach (['idx_tickets_branch_updated_at', 'idx_tickets_customer_recent', 'idx_tickets_assigned_to_updated_at'] as $name) {
                    if (in_array($name, $existing, true)) {
                        $table->dropIndex($name);
                    }
                }
            });
        }

        if (Schema::hasTable('ticket_assignments')) {
            $existing = $this->existingIndexes('ticket_assignments');
            Schema::table('ticket_assignments', function (Blueprint $table) use ($existing) {
                foreach (['idx_ta_emp_status_ticket', 'idx_ta_ticket_completed_id'] as $name) {
                    if (in_array($name, $existing, true)) {
                        $table->dropIndex($name);
                    }
                }
            });
        }

        if (Schema::hasTable('ticket_audit_logs')) {
            $existing = $this->existingIndexes('ticket_audit_logs');
            Schema::table('ticket_audit_logs', function (Blueprint $table) use ($existing) {
                if (in_array('idx_tal_action_type_ticket', $existing, true)) {
                    $table->dropIndex('idx_tal_action_type_ticket');
                }
            });
        }

        if (Schema::hasTable('reassignment_requests')) {
            $existing = $this->existingIndexes('reassignment_requests');
            Schema::table('reassignment_requests', function (Blueprint $table) use ($existing) {
                if (in_array('idx_rr_ticket_status', $existing, true)) {
                    $table->dropIndex('idx_rr_ticket_status');
                }
            });
        }
    }

    /** @return string[] */
    private function existingIndexes(string $table): array
    {
        try {
            return array_map(fn (array $index) => $index['name'], Schema::getIndexes($table));
        } catch (\Throwable $e) {
            return [];
        }
    }
};
