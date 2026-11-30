<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('employee_leave_requests')) {
            return;
        }

        Schema::create('employee_leave_requests', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('emp_id')->index();
            $table->string('leave_type', 32);
            $table->date('start_date')->index();
            $table->date('end_date')->index();
            $table->text('reason');
            $table->string('status', 24)->default('pending')->index();
            $table->string('approver_tier', 32)->default('department_manager')->index();
            $table->unsignedBigInteger('approver_emp_id')->nullable()->index();
            $table->string('approver_name', 160)->nullable();
            $table->text('decision_note')->nullable();
            $table->timestamp('decided_at')->nullable();
            $table->timestamps();

            $table->index(['status', 'start_date', 'end_date'], 'idx_leave_status_dates');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('employee_leave_requests');
    }
};
