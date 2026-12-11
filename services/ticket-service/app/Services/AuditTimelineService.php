<?php

namespace App\Services;

use App\Models\Client;
use App\Models\Employee;
use App\Models\TicketAuditLog;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;

class AuditTimelineService
{
    /**
     * Record an immutable audit log entry for a ticket state change or action.
     */
    public function recordEvent(
        int $ticketId,
        string $actionType,
        string $eventType,
        ?int $actorId,
        string $actorType,
        ?string $actorRole = null,
        ?array $before = null,
        ?array $after = null,
        ?string $details = null,
        bool $isSystem = false,
        bool $isInternal = false
    ): int {
        $actorIdValue = $actorId !== null ? (int) $actorId : 0;

        // If actorRole is not provided, infer role from actor model if possible
        if (empty($actorRole)) {
            if ($isSystem) {
                $actorRole = 'system';
            } elseif ($actorType === 'customer') {
                $actorRole = 'customer';
            } elseif (in_array($actorType, ['employee', 'superadmin', 'admin', 'cs'], true)) {
                $actorRole = $actorType;
            }
        }

        $now = Carbon::now();

        $logId = DB::table('ticket_audit_logs')->insertGetId([
            'ticket_ID' => $ticketId,
            'action_type' => $actionType,
            'event_type' => $eventType,
            'action_by_ID' => $actorIdValue,
            'actor_type' => $actorType,
            'actor_role' => $actorRole ? strtolower(trim($actorRole)) : null,
            'before_state' => $before !== null ? json_encode($before) : null,
            'after_state' => $after !== null ? json_encode($after) : null,
            'details' => $details,
            'is_system' => $isSystem ? 1 : 0,
            'is_internal' => $isInternal ? 1 : 0,
            'created_at' => $now,
        ]);

        return (int) $logId;
    }

    /**
     * Retrieve the chronological event timeline for a ticket with role based privacy filters.
     *
     * @param int $ticketId
     * @param array $filters
     * @param mixed $user
     * @param int $perPage
     * @return array
     */
    public function getTicketTimeline(int $ticketId, array $filters, $user, int $perPage = 30): array
    {
        // 1. Verify ticket existence
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            throw new NotFoundHttpException("Ticket with identifier {$ticketId} not found.");
        }

        // 2. Determine caller identity and role
        $isCustomer = false;
        $userRole = 'customer';

        if ($user instanceof Client) {
            $isCustomer = true;
            $userRole = 'customer';
        } elseif ($user instanceof Employee) {
            $userRole = strtolower(trim((string) ($user->role ?? '')));
            if ($userRole === 'customer') {
                $isCustomer = true;
            }
        } elseif (is_object($user)) {
            $userRole = strtolower(trim((string) ($user->role ?? '')));
            if (in_array($userRole, ['customer', 'client'], true)) {
                $isCustomer = true;
            }
        }

        // 3. Customer scoping: enforce ticket ownership & redact internal technician logs
        if ($isCustomer) {
            $clientUserId = (int) ($user->id ?? $user->client_id ?? 0);
            // Any account of the creator's hospital may read the timeline.
            if (!app(HospitalScope::class)->sharesHospital($clientUserId, (int) $ticket->created_by)) {
                throw new AccessDeniedHttpException('Access denied: You do not have permission to view this ticket timeline.');
            }
        }

        // 4. Construct query on ticket_audit_logs joined with actor name sources
        $query = DB::table('ticket_audit_logs as tal')
            ->leftJoin('employees as e', function ($join) {
                $join->on('e.emp_id', '=', 'tal.action_by_ID')
                    // Any staff actor type (employee, superadmin, admin, "customer service", manager, engineer...) resolves to a name.
                    ->whereNotIn('tal.actor_type', ['customer', 'client', 'system']);
            })
            ->leftJoin('clients as c', function ($join) {
                $join->on('c.id', '=', 'tal.action_by_ID')
                    ->whereIn('tal.actor_type', ['customer', 'client']);
            })
            ->leftJoin('tickets as t', 't.ticket_ID', '=', 'tal.ticket_ID')
            ->select(
                'tal.log_ID as log_id',
                'tal.ticket_ID as ticket_id',
                't.ticket_number',
                'tal.action_type',
                'tal.event_type',
                'tal.action_by_ID as actor_id',
                'tal.actor_type',
                'tal.actor_role',
                'tal.before_state',
                'tal.after_state',
                'tal.details',
                'tal.is_system',
                'tal.is_internal',
                'tal.created_at',
                DB::raw("TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) as employee_name"),
                'c.client_name as customer_name',
                'c.email as customer_email'
            )
            ->where('tal.ticket_ID', $ticketId);

        // Strict privacy filter: redact internal staff entries for customer users (AC-11, AC-3.5)
        if ($isCustomer) {
            $query->where(function ($sub) {
                $sub->where('tal.is_internal', false)
                    ->orWhere('tal.is_internal', 0)
                    ->orWhereNull('tal.is_internal');
            })
            // Internal notes written before the is_internal flag was set per row must stay hidden from customers.
            ->whereNotIn('tal.action_type', ['internal_note', 'internal_note_added'])
            // Handovers while an assignee is on leave are staff only, even if a row lost its is_internal flag.
            ->where('tal.action_type', '!=', 'leave_handover')
            // Reassignment requests, reasons and outcomes are internal handling and never shown to customers.
            ->where('tal.action_type', 'not like', '%reassign%')
            ->where(function ($sub) {
                $sub->whereNull('tal.event_type')->orWhere('tal.event_type', 'not like', '%reassign%');
            })
            // Spec 0048 (AC-15): hold request steps are staff only, even if a row lost its is_internal flag.
            ->where('tal.action_type', 'not like', 'hold\_request%');
        }

        // Optional filtering by event type or action type
        if (!empty($filters['event_type'])) {
            $requestedEventType = trim((string) $filters['event_type']);
            $query->where(function ($sub) use ($requestedEventType) {
                $sub->where('tal.event_type', $requestedEventType)
                    ->orWhere('tal.action_type', $requestedEventType);
            });
        }

        // Date range bounding
        if (!empty($filters['date_from'])) {
            $query->where('tal.created_at', '>=', Carbon::parse($filters['date_from'])->startOfDay());
        }
        if (!empty($filters['date_to'])) {
            $query->where('tal.created_at', '<=', Carbon::parse($filters['date_to'])->endOfDay());
        }

        // Ordering (default desc)
        $order = strtolower(trim((string) ($filters['order'] ?? 'desc')));
        $order = in_array($order, ['asc', 'desc'], true) ? $order : 'desc';
        $query->orderBy('tal.created_at', $order)->orderBy('tal.log_ID', $order);

        // Pagination
        $page = max(1, (int) ($filters['page'] ?? 1));
        $effectivePerPage = min(100, max(1, (int) ($filters['per_page'] ?? $perPage)));

        $total = $query->count();
        $records = $query->forPage($page, $effectivePerPage)->get();

        $formatted = $records->map(function ($row) use ($ticket) {
            // Rows written by background jobs carry actor_type "system" even when the is_system flag was not set.
            $isSystem = (bool) $row->is_system || strtolower((string) $row->actor_type) === 'system';

            $actorName = 'System';
            if ($isSystem) {
                $actorName = 'System';
            } elseif (in_array($row->actor_type, ['customer', 'client'], true) && !empty($row->customer_name)) {
                // Several logins share one hospital, so name the exact email that acted.
                $actorName = !empty($row->customer_email)
                    ? "{$row->customer_name} ({$row->customer_email})"
                    : $row->customer_name;
            } elseif (!empty($row->employee_name)) {
                $actorName = $row->employee_name;
            } elseif ($row->actor_id > 0) {
                $actorName = 'User #' . $row->actor_id;
            }

            $beforeState = null;
            if (!empty($row->before_state)) {
                $beforeState = is_string($row->before_state) ? json_decode($row->before_state, true) : $row->before_state;
            }

            $afterState = null;
            if (!empty($row->after_state)) {
                $afterState = is_string($row->after_state) ? json_decode($row->after_state, true) : $row->after_state;
            }

            $detailsDecoded = json_decode((string) $row->details, true);
            $detailsDecoded = is_array($detailsDecoded) ? $detailsDecoded : null;

            // Older rows keep the change only inside details ({"field","old","new"}); surface it as before/after values.
            if ($beforeState === null && $afterState === null && $detailsDecoded && isset($detailsDecoded['field'])) {
                $field = (string) $detailsDecoded['field'];
                $beforeState = [$field => $this->resolveFieldValue($field, $detailsDecoded['old'] ?? null)];
                $afterState = [$field => $this->resolveFieldValue($field, $detailsDecoded['new'] ?? null)];
            }

            $eventType = ($row->action_type === 'cancel' && (empty($row->event_type) || $row->event_type === 'status_change'))
                ? 'cancel'
                : (string) ($row->event_type ?: $row->action_type);

            $description = $this->describeEvent($eventType, $detailsDecoded, $beforeState, $afterState);

            return [
                'log_id' => (int) $row->log_id,
                'ticket_id' => (int) $row->ticket_id,
                'ticket_number' => $row->ticket_number ?? ($ticket->ticket_number ?? null),
                'action_type' => $row->action_type,
                'event_type' => $eventType,
                'actor' => [
                    'id' => (int) $row->actor_id,
                    'name' => $actorName,
                    'type' => $row->actor_type,
                    'role' => $isSystem ? 'system' : ($row->actor_role ?: $row->actor_type),
                    'email' => (!$isSystem && in_array($row->actor_type, ['customer', 'client'], true)) ? ($row->customer_email ?? null) : null,
                ],
                'description' => $description,
                'before_state' => $beforeState,
                'after_state' => $afterState,
                'details' => $row->details,
                'is_system' => $isSystem,
                'is_internal' => (bool) $row->is_internal,
                'created_at' => Carbon::parse($row->created_at)->toIso8601String(),
            ];
        });

        $lastPage = (int) ceil($total / max(1, $effectivePerPage));

        return [
            'status' => 'success',
            'data' => $formatted->values()->all(),
            'pagination' => [
                'current_page' => $page,
                'per_page' => $effectivePerPage,
                'total' => $total,
                'last_page' => $lastPage,
                'from' => $total > 0 ? (($page - 1) * $effectivePerPage) + 1 : null,
                'to' => $total > 0 ? min($total, $page * $effectivePerPage) : null,
            ],
        ];
    }

    /** Friendly labels for the ticket columns that appear as {"field","old","new"} in details. */
    private const FIELD_LABELS = [
        'ticket_status_ID' => 'Status',
        'priority_ID' => 'Priority',
        'problem_category_ID' => 'Category',
        'assigned_to' => 'Assigned employee',
        'ticket_type_ID' => 'Ticket type',
        'machine_ID' => 'Equipment',
    ];

    /** @var array<string, array<int|string, string>> per request lookup cache */
    private array $lookupCache = [];

    /**
     * Turn a stored id into a readable name for the fields that reference lookup tables.
     */
    private function resolveFieldValue(string $field, $value)
    {
        if ($value === null || $value === '') {
            return null;
        }

        $lookups = [
            'ticket_status_ID' => ['ticket_statuses', 'ticket_status_ID', 'status_name'],
            'priority_ID' => ['ticket_priorities', 'priority_ID', 'priority_name'],
            'problem_category_ID' => ['problem_categories', 'problem_category_ID', 'category_name'],
        ];

        if (isset($lookups[$field]) && is_numeric($value)) {
            [$table, $idCol, $nameCol] = $lookups[$field];
            $this->lookupCache[$field] ??= DB::table($table)->pluck($nameCol, $idCol)->all();
            return $this->lookupCache[$field][(int) $value] ?? $value;
        }

        if ($field === 'assigned_to' && is_numeric($value)) {
            $this->lookupCache[$field] ??= DB::table('employees')
                ->selectRaw("emp_id, TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) as full_name")
                ->pluck('full_name', 'emp_id')->all();
            $name = $this->lookupCache[$field][(int) $value] ?? '';
            return $name !== '' ? $name : $value;
        }

        return $value;
    }

    /**
     * One plain language sentence for a timeline entry.
     */
    private function describeEvent(string $eventType, ?array $details, ?array $before, ?array $after): string
    {
        if ($details && isset($details['field']) && $before !== null && $after !== null) {
            $field = (string) $details['field'];
            $label = self::FIELD_LABELS[$field] ?? ucfirst(str_replace('_', ' ', preg_replace('/_ID$/i', '', $field)));
            $old = $before[$field] ?? null;
            $new = $after[$field] ?? null;

            if ($old === null) {
                return "{$label} set to " . ($new ?? 'none');
            }
            return "{$label} changed from {$old} to " . ($new ?? 'none');
        }

        $reason = $details['reason'] ?? null;

        switch ($eventType) {
            case 'create':
                return 'Ticket created';
            case 'sla_breached':
                return 'SLA breached' . (!empty($details['overdue_duration']) ? ' (' . $details['overdue_duration'] . ')' : '');
            case 'sla_breached_reassigned':
                return 'SLA breached and ticket reassigned';
            case 'manager_reassigned':
                $names = fn ($list) => implode(', ', array_filter(array_map(fn ($p) => $p['name'] ?? null, (array) $list)));
                $who = trim(($details['department'] ?? '') . ' Manager ' . ($details['manager_name'] ?? ''));
                $added = $names($details['added'] ?? []);
                $removed = $names($details['removed'] ?? []);
                return "{$who} reassigned the ticket"
                    . ($added !== '' ? ". Added: {$added}" : '')
                    . ($removed !== '' ? ". Removed: {$removed}" : '');
            case 'escalated_to_managers':
                $managerNames = implode(', ', array_filter(array_map(fn ($m) => $m['name'] ?? null, (array) ($details['managers'] ?? []))));
                return 'Escalated to ' . ($managerNames !== '' ? $managerNames : 'the department managers')
                    . ($reason ? ": {$reason}" : '');
            // Spec 0051 (AC-14): department routing with manager triage.
            case 'department_assigned':
                return 'Routed to ' . ($details['department'] ?? 'a department')
                    . (!empty($details['actor_name']) ? ' by ' . $details['actor_name'] : '')
                    . (!empty($details['note']) ? '. Note: ' . $details['note'] : '');
            case 'department_claimed':
                return 'Claimed by ' . ($details['manager_name'] ?? $details['actor_name'] ?? 'a manager')
                    . (!empty($details['department']) ? " ({$details['department']})" : '');
            case 'department_delegated':
                $members = implode(', ', array_filter(array_map(fn ($p) => $p['name'] ?? null, (array) ($details['members'] ?? []))));
                return 'Assigned to ' . ($members !== '' ? $members : 'department members')
                    . ' by ' . ($details['manager_name'] ?? $details['actor_name'] ?? 'a manager')
                    . (!empty($details['override_reason']) ? '. Override reason: ' . $details['override_reason'] : '');
            case 'department_returned':
                return 'Returned to CS by ' . ($details['manager_name'] ?? $details['actor_name'] ?? 'a manager')
                    . ($reason ? ": {$reason}" : '');
            case 'department_rerouted':
                $target = ($details['to'] ?? '') === 'members' ? 'members' : ($details['to_department'] ?? 'another department');
                return 'Rerouted from ' . ($details['from_department'] ?? 'the department') . " to {$target}"
                    . (!empty($details['actor_name']) ? ' by ' . $details['actor_name'] : '');
            // A ticket handed over while its assignee is on leave; the sentence is stored at write time.
            case 'leave_handover':
                return $details['message'] ?? 'Handed over while the assignee is on leave';
            case 'manager_reassignment_acknowledged':
                return 'Manager reassignment acknowledged by Customer Service';
            // The escalation countdown to the branch admin; the sentence is stored at write time.
            case 'escalation_timer_acknowledged':
                return $details['message'] ?? 'Escalation acknowledged by the team lead';
            case 'escalation_timer_stopped':
                return $details['message'] ?? 'Automatic step up to the branch admin cancelled';
            case 'escalation_stepped_up':
                return $details['message'] ?? 'Moved automatically to the branch admin';
            // The branch admin sent the escalation back down; the sentence is stored at write time.
            case 'escalation_returned':
                return $details['message'] ?? 'Returned by the branch admin';
            case 'accept':
                return 'Ticket accepted';
            case 'reassign_request':
                return 'Reassignment requested' . ($reason ? ": {$reason}" : '');
            case 'reassign_approve':
                return 'Reassignment approved';
            case 'reassign_deny':
            case 'reassign_reject':
                return 'Reassignment denied' . ($reason ? ": {$reason}" : '');
            case 'hold_requested':
                $remarks = $details['remarks'] ?? null;
                return 'On Hold requested' . ($remarks ? ": {$remarks}" : '');
            case 'hold_request_cancelled':
                return 'On Hold request cancelled' . (!empty($details['details']) ? " ({$details['details']})" : '');
            case 'hold_request_approved':
                $note = $details['note'] ?? null;
                $via = ($details['via'] ?? '') === 'direct_hold' ? ' by a direct hold' : '';
                return "On Hold request approved{$via}" . ($note ? ": {$note}" : '');
            case 'hold_request_rejected':
                return 'On Hold request rejected' . ($reason ? ": {$reason}" : '');
            case 'internal_note':
            case 'internal_note_added':
                return 'Internal note added';
            case 'reopen':
                return 'Ticket reopened' . ($reason ? ": {$reason}" : '');
            case 'reminder_sent':
                return 'Reminder sent';
            case 'proof_uploaded':
                return 'Proof of resolution uploaded';
            case 'message_edit':
                return 'Message edited';
            case 'cancel':
                return 'Ticket cancelled' . ($reason ? ": {$reason}" : '');
            case 'status_change':
                return 'Status changed';
            case 'custom_status_change':
                // Names were stored at write time, so renames and archives do not rewrite history.
                $from = $details['from_label'] ?? null;
                $to = $details['to_label'] ?? null;
                if ($from && $to) {
                    return "Status changed from {$from} to {$to}" . ($reason ? " ({$reason})" : '');
                }
                return 'Status changed' . ($to ? " to {$to}" : '');
            case 'hold':
                $label = $details['to_label'] ?? null;
                $note = $details['custom_status_note'] ?? null;
                return ($label ? "Put on hold as {$label}" : 'Put on hold')
                    . ($reason ? ": {$reason}" : '')
                    . ($note ? " ({$note})" : '');
            default:
                return ucfirst(str_replace('_', ' ', $eventType));
        }
    }
}
