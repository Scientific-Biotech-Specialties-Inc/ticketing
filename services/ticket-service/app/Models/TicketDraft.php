<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class TicketDraft extends Model
{
    protected $table = 'ticket_drafts';

    protected $fillable = [
        'client_id',
        'emp_id',
        'title',
        'description',
        'machine_ID',
        'equipment_name',
        'problem_category_ID',
        'priority_ID',
        'attachments',
    ];

    protected $casts = [
        'attachments' => 'array',
        'machine_ID' => 'integer',
        'problem_category_ID' => 'integer',
        'priority_ID' => 'integer',
        'client_id' => 'integer',
        'emp_id' => 'integer',
    ];
}
