<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * What happened to one of a leaver's open tickets during one leave. Unique per (leave, ticket);
 * only a `kept` row may be replaced by a later action.
 */
class LeaveTicketHandover extends Model
{
    public const ACTION_REASSIGNED = 'reassigned';
    public const ACTION_QUEUED = 'queued';
    public const ACTION_KEPT = 'kept';
    public const ACTION_CO_ASSIGNEE_DROPPED = 'co_assignee_dropped';
    public const ACTION_ESCALATION_DROPPED = 'escalation_dropped';
    public const ACTION_RETURNED_TO_CS = 'returned_to_cs';

    public const ACTOR_USER = 'user';
    public const ACTOR_SYSTEM = 'system';

    protected $table = 'leave_ticket_handovers';

    protected $fillable = [
        'leave_request_id',
        'ticket_ID',
        'from_emp_id',
        'action',
        'to_emp_ids',
        'department_id',
        'actor_type',
        'actor_emp_id',
        'note',
    ];

    protected $casts = [
        'leave_request_id' => 'integer',
        'ticket_ID' => 'integer',
        'from_emp_id' => 'integer',
        'to_emp_ids' => 'array',
        'department_id' => 'integer',
        'actor_emp_id' => 'integer',
    ];
}
