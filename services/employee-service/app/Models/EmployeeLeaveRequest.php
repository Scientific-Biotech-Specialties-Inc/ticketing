<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class EmployeeLeaveRequest extends Model
{
    protected $table = 'employee_leave_requests';

    protected $fillable = [
        'emp_id',
        'leave_type',
        'start_date',
        'end_date',
        'reason',
        'status',
        'approver_tier',
        'approver_emp_id',
        'approver_name',
        'decision_note',
        'decided_at',
        'handover_processed_at',
    ];

    protected $casts = [
        'emp_id' => 'integer',
        'approver_emp_id' => 'integer',
        'start_date' => 'date:Y-m-d',
        'end_date' => 'date:Y-m-d',
        'decided_at' => 'datetime',
        'handover_processed_at' => 'datetime',
    ];

    public function handovers()
    {
        return $this->hasMany(LeaveTicketHandover::class, 'leave_request_id');
    }
}
