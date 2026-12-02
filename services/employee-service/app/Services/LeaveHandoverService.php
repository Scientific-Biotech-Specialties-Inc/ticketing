<?php

namespace App\Services;

use App\Http\Controllers\EmployeeDirectoryController;
use App\Models\EmployeeLeaveRequest;
use App\Models\LeaveTicketHandover;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Ticketing\Auth\Access\TicketingAccess;

/**
 * Ticket handover while an employee is on leave.
 *
 * Once a leave is approved, the leaver's handover actors (their team lead, their branch admin, or
 * a superadmin, depending on who the leaver is) see the leaver's open tickets and decide per
 * ticket: reassign, return to the department queue, keep with the employee, or (for an Escalated
 * ticket) drop the leaver from the escalation. A scheduled sweep applies the same rules, as the
 * system, to every open ticket still undecided once the leave has started.
 *
 * Concurrency: each ticket is handled in its own transaction that locks the leave row first, then
 * the ticket row, rechecks that the ticket is still an open ticket of the leaver with no final
 * handover row, and only then changes anything. Manual saves and the sweep use the same order
 * (leave, then tickets in ascending ticket_ID), so they never deadlock or apply two actions.
 *
 * "Open ticket of the leaver" is the same rule as the Leave Approvals open ticket count: an active
 * ticket_assignments row for the leaver on a ticket that is not Resolved, Closed or Cancelled.
 */
class LeaveHandoverService
{
    public const ACTION_REASSIGN = 'reassign';
    public const ACTION_QUEUE = 'queue';
    public const ACTION_KEEP = 'keep';
    public const ACTION_DROP_ESCALATION = 'drop_escalation';

    public const ACTIONS = [self::ACTION_REASSIGN, self::ACTION_QUEUE, self::ACTION_KEEP, self::ACTION_DROP_ESCALATION];

    /** ticket_audit_logs action type for every handover step; staff only. */
    public const AUDIT_ACTION = 'leave_handover';

    /** Assignment statuses that no longer hold the ticket. */
    public const INACTIVE_ASSIGNMENT_STATUSES = [DepartmentRoutingService::CLOSED_STATUS, 'reassigned', 'declined', 'rejected'];

    /** Ticket statuses that are finished, by normalized name. */
    public const FINISHED_STATUS_NAMES = ['closed', 'resolved', 'cancelled'];

    public const ROLE_SUPERADMIN = 'superadmin';
    public const ROLE_BRANCH_ADMIN = 'branch_admin';
    public const ROLE_DEPARTMENT_MANAGER = 'department_manager';
    public const ROLE_SYSTEM = 'system';

    private const CATEGORY_PENDING = 'pending_assignment';
    private const CATEGORY_IN_PROGRESS = 'in_progress';
    private const CATEGORY_ON_HOLD = 'on_hold';
    private const CATEGORY_ESCALATED = 'escalated';
    private const CATEGORY_OTHER = 'other';

    private const CS_ROLES = ['customer service', 'customer support', 'cs', 'customer'];

    private const EMPLOYEE_COLUMNS = ['emp_id', 'first_name', 'last_name', 'email', 'department', 'role', 'position_level', 'technical_role', 'branch', 'branch_id', 'is_active'];

    public function __construct(
        protected ActiveLeaveLookup $leaves,
        protected DepartmentManagerResolver $resolver,
        protected DepartmentRoutingService $routing,
        protected TicketingAccessService $access,
        protected TicketNotificationService $notifications,
        protected TicketCacheService $cache,
        protected TicketStateMachine $stateMachine,
        protected AssignmentPeriodRecorder $periods,
    ) {}

    // ─── Shared open ticket rule ────────────────────────────────────────────────

    /**
     * Active assignment rows of the given employees on unfinished tickets. The one query behind
     * both the Leave Approvals count and the handover list, so the two always agree.
     *
     * @param  int[]  $empIds
     */
    public static function openAssignmentsQuery(array $empIds)
    {
        return DB::table('ticket_assignments as ta')
            ->join('tickets as t', 'ta.ticket_ID', '=', 't.ticket_ID')
            ->join('ticket_statuses as ts', 't.ticket_status_ID', '=', 'ts.ticket_status_ID')
            ->whereIn('ta.employee_ID', array_map('intval', $empIds))
            ->whereNotIn('ta.assignment_status', self::INACTIVE_ASSIGNMENT_STATUSES)
            ->whereNotIn(DB::raw('LOWER(TRIM(ts.status_name))'), self::FINISHED_STATUS_NAMES);
    }

    /** @return int[] open ticket ids of the employee, ascending */
    public function openTicketIds(int $empId): array
    {
        return self::openAssignmentsQuery([$empId])
            ->distinct()
            ->orderBy('ta.ticket_ID')
            ->pluck('ta.ticket_ID')
            ->map(fn ($id) => (int) $id)
            ->values()
            ->all();
    }

    /**
     * Open tickets with no handover decision yet, per approved leave inside its handover window.
     *
     * @param  EmployeeLeaveRequest[]|\Illuminate\Support\Collection  $leaves
     * @return array<int, int> keyed by leave id
     */
    public function pendingCounts($leaves): array
    {
        $today = $this->leaves->today();
        $counts = [];

        foreach ($leaves as $leave) {
            if ($leave->status !== EmployeeLeaveService::STATUS_APPROVED || $leave->end_date->toDateString() < $today) {
                $counts[(int) $leave->id] = 0;
                continue;
            }

            $open = $this->openTicketIds((int) $leave->emp_id);
            if (empty($open)) {
                $counts[(int) $leave->id] = 0;
                continue;
            }

            $decided = LeaveTicketHandover::where('leave_request_id', (int) $leave->id)
                ->whereIn('ticket_ID', $open)
                ->count();
            $counts[(int) $leave->id] = max(0, count($open) - $decided);
        }

        return $counts;
    }

    /**
     * Tickets moved for each leave (kept tickets are not listed), for the leaver's Profile.
     *
     * @param  int[]  $leaveIds
     * @return array<int, array<int, array{ticket_id:int, ticket_ref:string, title:string, action:string, to:string[], department:?string, at:?string}>>
     */
    public function movedTicketsByLeave(array $leaveIds): array
    {
        if (empty($leaveIds)) {
            return [];
        }

        $rows = DB::table('leave_ticket_handovers as h')
            ->join('tickets as t', 't.ticket_ID', '=', 'h.ticket_ID')
            ->leftJoin('departments as d', 'd.id', '=', 'h.department_id')
            ->whereIn('h.leave_request_id', array_map('intval', $leaveIds))
            ->where('h.action', '!=', LeaveTicketHandover::ACTION_KEPT)
            ->orderBy('h.updated_at')
            ->orderBy('h.id')
            ->get(['h.*', 't.ticket_number', 't.title', 'd.name as department_name']);

        $names = $this->names($rows->flatMap(fn ($r) => (array) json_decode((string) $r->to_emp_ids, true))->all());

        $byLeave = [];
        foreach ($rows as $row) {
            $to = array_map(fn ($id) => $names[(int) $id] ?? "Employee #{$id}", (array) json_decode((string) $row->to_emp_ids, true));
            $byLeave[(int) $row->leave_request_id][] = [
                'ticket_id' => (int) $row->ticket_ID,
                'ticket_ref' => $row->ticket_number ?: $this->ref((int) $row->ticket_ID),
                'title' => (string) $row->title,
                'action' => (string) $row->action,
                'to' => $to,
                'department' => $row->department_name,
                'at' => $row->updated_at ? \Carbon\Carbon::parse($row->updated_at)->toIso8601String() : null,
            ];
        }

        return $byLeave;
    }

    // ─── Who may hand over ──────────────────────────────────────────────────────

    /**
     * The caller's handover role for this leaver, or null when they are not a handover actor.
     *
     *  - staff leave: the leaver's department managers (same branch), the branch admin of the
     *    leaver's branch, any superadmin
     *  - team lead leave: the branch admin of their branch, any superadmin
     *  - branch admin leave: any superadmin
     */
    public function actorRole($user, ?object $actorEmp, object $leaver): ?string
    {
        if (!$user || $user instanceof \App\Models\Client) {
            return null;
        }
        if ($actorEmp && (int) $actorEmp->emp_id === (int) $leaver->emp_id) {
            return null;
        }

        if ($this->access->isSuperAdmin($user)) {
            return self::ROLE_SUPERADMIN;
        }

        $kind = $this->leaverKind($leaver);
        if ($kind === 'superadmin' || $kind === 'branch_admin') {
            return null;
        }

        if ($this->access->isBranchAdmin($user)) {
            return $this->adminSharesBranch($user, $actorEmp, $leaver) ? self::ROLE_BRANCH_ADMIN : null;
        }

        if ($kind === 'staff'
            && $actorEmp
            && (bool) ($actorEmp->is_active ?? true)
            && $this->resolver->isManager($actorEmp)
            && $this->sameDepartment($actorEmp, $leaver)
            && $this->sameBranch($actorEmp, $leaver)) {
            return self::ROLE_DEPARTMENT_MANAGER;
        }

        return null;
    }

    public function employeeFor($user): ?object
    {
        if (!$user || $user instanceof \App\Models\Client) {
            return null;
        }

        $empId = $user->emp_id ?? $user->id ?? null;
        if ($empId) {
            $row = DB::table('employees')->where('emp_id', (int) $empId)->first(self::EMPLOYEE_COLUMNS);
            if ($row) {
                return $row;
            }
        }

        $email = strtolower(trim((string) ($user->email ?? '')));

        return $email === '' ? null : DB::table('employees')->whereRaw('LOWER(email) = ?', [$email])->first(self::EMPLOYEE_COLUMNS);
    }

    /**
     * Tickets can be handed over from the moment the leave is requested until its end date: a
     * pending leave must have every open ticket moved off the employee before it can be approved,
     * and an approved leave stays open for tickets that reach the employee later.
     */
    public function windowOpen(object $leave): bool
    {
        $end = $leave->end_date instanceof \DateTimeInterface
            ? $leave->end_date->format('Y-m-d')
            : \Carbon\Carbon::parse($leave->end_date)->toDateString();

        return in_array($leave->status, [EmployeeLeaveService::STATUS_PENDING, EmployeeLeaveService::STATUS_APPROVED], true)
            && $end >= $this->leaves->today();
    }

    /**
     * The actions offered for a ticket on this leave. Before approval a ticket must be moved off
     * the employee, so Keep with employee is only offered once the leave is approved.
     *
     * @return string[]
     */
    private function allowedFor(array $situation, object $leave): array
    {
        if ($leave->status !== EmployeeLeaveService::STATUS_PENDING) {
            return $situation['allowed'];
        }

        return array_values(array_diff($situation['allowed'], [self::ACTION_KEEP]));
    }

    // ─── GET /leave-requests/{id}/handover ──────────────────────────────────────

    public function show($user, int $leaveId): array
    {
        $leave = EmployeeLeaveRequest::find($leaveId);
        if (!$leave) {
            return $this->error(404, 'Leave request not found.');
        }

        $leaver = DB::table('employees')->where('emp_id', (int) $leave->emp_id)->first(self::EMPLOYEE_COLUMNS);
        if (!$leaver) {
            return $this->error(404, 'Leave request not found.');
        }

        $actorEmp = $this->employeeFor($user);
        $actorRole = $this->actorRole($user, $actorEmp, $leaver);
        if ($actorRole === null) {
            return $this->error(403, 'Only this employee\'s team lead, branch admin, or a superadmin can hand over their tickets.');
        }

        $canAct = $this->windowOpen($leave);
        $decisions = LeaveTicketHandover::where('leave_request_id', (int) $leave->id)->get()->keyBy('ticket_ID');
        $openIds = $this->openTicketIds((int) $leaver->emp_id);
        $ticketIds = array_values(array_unique(array_merge($openIds, $decisions->keys()->map(fn ($id) => (int) $id)->all())));
        sort($ticketIds);

        $tickets = empty($ticketIds) ? collect() : DB::table('tickets as t')
            ->leftJoin('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->whereIn('t.ticket_ID', $ticketIds)
            ->orderBy('t.ticket_ID')
            ->get(['t.*', 'ts.status_name', 'tp.priority_name', 'tp.color_code as priority_color']);

        $people = $this->names($decisions->flatMap(fn ($d) => array_merge((array) $d->to_emp_ids, [$d->actor_emp_id]))->filter()->all());
        $departments = DB::table('departments')->pluck('name', 'id');

        $rows = $tickets->map(function ($ticket) use ($leave, $leaver, $decisions, $openIds, $canAct, $people, $departments) {
            $ticketId = (int) $ticket->ticket_ID;
            $decision = $decisions->get($ticketId);
            $isOpen = in_array($ticketId, $openIds, true);
            $situation = $this->situation($ticket, $leaver);
            $target = $this->departmentTarget($ticket, $leaver);

            $allowed = [];
            if ($canAct && $isOpen && (!$decision || $decision->action === LeaveTicketHandover::ACTION_KEPT)) {
                $allowed = $this->allowedFor($situation, $leave);
            }

            return [
                'ticket_id' => $ticketId,
                'ticket_ref' => $ticket->ticket_number ?: $this->ref($ticketId),
                'title' => (string) $ticket->title,
                'status' => $ticket->status_name,
                'priority' => $ticket->priority_name,
                'priority_color' => $ticket->priority_color ?? null,
                'sla_label' => app(EmployeeAssignmentService::class)->slaLabel($ticket->created_at, $ticket),
                'still_with_employee' => $isOpen,
                'other_assignees' => array_map(fn ($o) => [
                    'emp_id' => $o['emp_id'],
                    'name' => $o['name'],
                    'accepted' => $o['accepted'],
                    'on_leave' => $o['on_leave'],
                ], $situation['others']),
                'department_target' => $target ? [
                    'id' => $target['department'] ? (int) $target['department']->id : null,
                    'name' => $target['department'] ? (string) $target['department']->name : null,
                    'routable' => $target['routable'],
                    'reason' => $target['reason'],
                ] : null,
                'allowed_actions' => $allowed,
                'decision' => $decision ? [
                    'action' => $decision->action,
                    'to' => array_map(fn ($id) => ['id' => (int) $id, 'name' => $people[(int) $id] ?? "Employee #{$id}"], (array) $decision->to_emp_ids),
                    'department' => $decision->department_id ? ($departments[$decision->department_id] ?? null) : null,
                    'actor' => $decision->actor_type === LeaveTicketHandover::ACTOR_SYSTEM
                        ? 'System'
                        : ($people[(int) $decision->actor_emp_id] ?? 'A manager'),
                    'actor_type' => $decision->actor_type,
                    'note' => $decision->note,
                    'at' => $decision->updated_at ? $decision->updated_at->toIso8601String() : null,
                ] : null,
            ];
        })->values()->all();

        return [
            'status' => 200,
            'data' => [
                'leave' => [
                    'id' => (int) $leave->id,
                    'emp_id' => (int) $leave->emp_id,
                    'employee_name' => $this->name($leaver),
                    'status' => $leave->status,
                    'start_date' => $leave->start_date->format('Y-m-d'),
                    'end_date' => $leave->end_date->format('Y-m-d'),
                    'handover_processed_at' => $leave->handover_processed_at ? $leave->handover_processed_at->toIso8601String() : null,
                ],
                'can_act' => $canAct,
                // Who the caller may reassign to: a team lead only to people of their own department
                // (the save enforces the same rule), a branch admin within their branch.
                'reassign_scope' => [
                    'role' => $actorRole,
                    'department' => $actorRole === self::ROLE_DEPARTMENT_MANAGER ? ($actorEmp->department ?? null) : null,
                    'branch_id' => $actorRole === self::ROLE_BRANCH_ADMIN ? ($this->access->adminBranchId($user) ?: 1) : null,
                ],
                'tickets' => $rows,
                'remaining_count' => $this->remainingCount($leave),
            ],
        ];
    }

    // ─── POST /leave-requests/{id}/handover ─────────────────────────────────────

    /**
     * @param  array<int, array{ticket_id:int, action:string, employee_ids?:int[], override_reason?:string|null}>  $items
     */
    public function apply($user, int $leaveId, array $items): array
    {
        $leave = EmployeeLeaveRequest::find($leaveId);
        if (!$leave) {
            return $this->error(404, 'Leave request not found.');
        }

        $leaver = DB::table('employees')->where('emp_id', (int) $leave->emp_id)->first(self::EMPLOYEE_COLUMNS);
        if (!$leaver) {
            return $this->error(404, 'Leave request not found.');
        }

        $actorEmp = $this->employeeFor($user);
        $role = $this->actorRole($user, $actorEmp, $leaver);
        if ($role === null) {
            return $this->error(403, 'Only this employee\'s team lead, branch admin, or a superadmin can hand over their tickets.');
        }

        if (!$this->windowOpen($leave)) {
            return $this->error(409, 'Tickets can be handed over only while the leave is pending or approved and has not ended.', 'HANDOVER_WINDOW_CLOSED');
        }

        $actor = [
            'type' => LeaveTicketHandover::ACTOR_USER,
            'role' => $role,
            'emp_id' => (int) ($actorEmp->emp_id ?? $user->emp_id ?? 0),
            'name' => $actorEmp ? $this->name($actorEmp) : trim((string) ($user->name ?? 'A manager')),
            'emp' => $actorEmp,
            'user' => $user,
        ];

        // Duplicates are refused per item; the first occurrence of each ticket is applied.
        $results = [];
        $toRun = [];
        $seen = [];
        foreach (array_values($items) as $index => $item) {
            $ticketId = (int) $item['ticket_id'];
            if (isset($seen[$ticketId])) {
                $results[$index] = $this->itemResult($ticketId, false, null, 'DUPLICATE_ITEM', 'This ticket appears more than once in the request.', 422);
                continue;
            }
            $seen[$ticketId] = true;
            $toRun[$index] = $item;
        }

        // Lock order: leave, then tickets in ascending ticket_ID.
        uasort($toRun, fn ($a, $b) => (int) $a['ticket_id'] <=> (int) $b['ticket_id']);

        $moved = 0;
        $changed = false;
        $orphanCheck = false;
        $touched = [];
        foreach ($toRun as $index => $item) {
            $outcome = $this->handleTicket($leave, $leaver, $actor, (string) $item['action'], $item);
            $results[$index] = $outcome['result'];
            if ($outcome['result']['ok']) {
                $this->runEffects($outcome['effects']);
                $changed = true;
                if ($outcome['moved']) {
                    $moved++;
                    $touched[] = (int) $item['ticket_id'];
                }
                $orphanCheck = $orphanCheck || $outcome['orphan_check'];
            }
        }

        if ($orphanCheck) {
            $this->returnOrphans(array_fill_keys($touched, (int) $leave->id));
        }
        if ($moved > 0) {
            $this->notifyLeaver($leave, $moved);
        }
        if ($changed) {
            $this->cache->clearTicketCaches();
        }

        ksort($results);

        return [
            'status' => 200,
            'data' => [
                'results' => array_values($results),
                'remaining_count' => $this->remainingCount($leave->fresh()),
            ],
        ];
    }

    // ─── Safety net ─────────────────────────────────────────────────────────────

    /**
     * Sweep every active leave and hand over each open ticket of the leaver that has no handover
     * row for that leave, as the system: Escalated tickets drop the leaver from the escalation,
     * everything else returns to the department queue (or to CS when nobody can take it).
     *
     * Runs on every tick so tickets that reach the leaver mid leave are caught too. A leave's
     * handover_processed_at is set only once a sweep of it finished with no failed ticket.
     *
     * @return array{leaves:int, moved:int, failed:int, returned_to_cs:int, closed_past:int}
     */
    public function sweep(): array
    {
        $today = $this->leaves->today();
        $summary = ['leaves' => 0, 'moved' => 0, 'failed' => 0, 'returned_to_cs' => 0, 'closed_past' => 0];

        // A leave that already ended before the sweep first saw it is marked with no ticket moves.
        $summary['closed_past'] = EmployeeLeaveRequest::where('status', EmployeeLeaveService::STATUS_APPROVED)
            ->whereNull('handover_processed_at')
            ->where('end_date', '<', $today)
            ->update(['handover_processed_at' => now()]);

        $active = EmployeeLeaveRequest::where('status', EmployeeLeaveService::STATUS_APPROVED)
            ->where('start_date', '<=', $today)
            ->where('end_date', '>=', $today)
            ->orderBy('id')
            ->get();

        $actor = ['type' => LeaveTicketHandover::ACTOR_SYSTEM, 'role' => self::ROLE_SYSTEM, 'emp_id' => 0, 'name' => 'System', 'emp' => null, 'user' => null];
        $changedAny = false;
        $touched = [];

        foreach ($active as $leave) {
            $summary['leaves']++;
            $leaver = DB::table('employees')->where('emp_id', (int) $leave->emp_id)->first(self::EMPLOYEE_COLUMNS);
            if (!$leaver) {
                continue;
            }

            $decided = LeaveTicketHandover::where('leave_request_id', (int) $leave->id)->pluck('ticket_ID')->map(fn ($id) => (int) $id)->all();
            $pending = array_values(array_diff($this->openTicketIds((int) $leaver->emp_id), $decided));

            $moved = 0;
            $failed = 0;
            foreach ($pending as $ticketId) {
                $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
                if (!$ticket) {
                    continue;
                }
                $action = $this->situation($ticket, $leaver)['category'] === self::CATEGORY_ESCALATED
                    ? self::ACTION_DROP_ESCALATION
                    : self::ACTION_QUEUE;

                $outcome = $this->handleTicket($leave, $leaver, $actor, $action, ['ticket_id' => $ticketId]);
                if ($outcome['skipped']) {
                    continue;
                }
                if (!$outcome['result']['ok']) {
                    $failed++;
                    Log::warning("Leave handover sweep could not hand over ticket {$ticketId} for leave {$leave->id}: " . ($outcome['result']['message'] ?? 'unknown error'));
                    continue;
                }

                $this->runEffects($outcome['effects']);
                $changedAny = true;
                if ($outcome['moved']) {
                    $moved++;
                    $touched[(int) $ticketId] = (int) $leave->id;
                }
            }

            if ($moved > 0) {
                $this->notifyLeaver($leave, $moved);
            }
            if ($failed === 0 && $leave->handover_processed_at === null) {
                $leave->forceFill(['handover_processed_at' => now()])->save();
            }

            $summary['moved'] += $moved;
            $summary['failed'] += $failed;
            if ($moved > 0 || $failed > 0) {
                Log::info("Leave handover sweep: leave {$leave->id} (employee {$leave->emp_id}) moved {$moved}, failed {$failed}.");
            }
        }

        // Runs that changed nothing skip the orphan scan.
        if ($changedAny) {
            $summary['returned_to_cs'] = count($this->returnOrphans($touched));
            $this->cache->clearTicketCaches();
        }

        return $summary;
    }

    // ─── One ticket, one transaction ────────────────────────────────────────────

    /**
     * @return array{result: array, effects: callable[], moved: bool, skipped: bool, orphan_check: bool}
     */
    private function handleTicket(EmployeeLeaveRequest $leave, object $leaver, array $actor, string $action, array $item): array
    {
        $ticketId = (int) $item['ticket_id'];
        $isSystem = $actor['type'] === LeaveTicketHandover::ACTOR_SYSTEM;

        try {
            return DB::transaction(function () use ($leave, $leaver, $actor, $action, $item, $ticketId, $isSystem) {
                $lockedLeave = EmployeeLeaveRequest::whereKey((int) $leave->id)->lockForUpdate()->first();
                if (!$lockedLeave || !$this->windowOpen($lockedLeave)) {
                    return $this->outcome($this->itemResult($ticketId, false, null, 'HANDOVER_WINDOW_CLOSED', 'The handover window for this leave has closed.', 409), skipped: $isSystem);
                }

                $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
                $existing = LeaveTicketHandover::where('leave_request_id', (int) $leave->id)
                    ->where('ticket_ID', $ticketId)
                    ->lockForUpdate()
                    ->first();

                $notLeavers = $this->itemResult($ticketId, false, null, 'NOT_LEAVERS_TICKET', 'This ticket is no longer with this employee.', 409);
                if (!$ticket || ($existing && $existing->action !== LeaveTicketHandover::ACTION_KEPT)) {
                    return $this->outcome($notLeavers, skipped: $isSystem);
                }
                if (!$this->isOpenTicketOf($ticketId, (int) $leaver->emp_id)) {
                    return $this->outcome($notLeavers, skipped: $isSystem);
                }
                // The safety net never moves a ticket an approver chose to keep.
                if ($isSystem && $existing) {
                    return $this->outcome($this->itemResult($ticketId, false, null, 'KEPT', 'Kept with the employee.', 200), skipped: true);
                }

                $situation = $this->situation($ticket, $leaver);
                if (!in_array($action, $this->allowedFor($situation, $lockedLeave), true)) {
                    return $this->outcome($this->itemResult($ticketId, false, null, 'ACTION_NOT_ALLOWED', 'That action is not available for this ticket.', 422));
                }

                return match ($action) {
                    self::ACTION_KEEP => $this->keep($leave, $leaver, $ticket, $actor),
                    self::ACTION_QUEUE => $this->queue($leave, $leaver, $ticket, $actor, $situation),
                    self::ACTION_DROP_ESCALATION => $this->dropEscalation($leave, $leaver, $ticket, $actor, $situation),
                    self::ACTION_REASSIGN => $this->reassign($leave, $leaver, $ticket, $actor, $situation, $item),
                };
            });
        } catch (\Throwable $e) {
            Log::error("Leave handover failed for ticket {$ticketId} on leave {$leave->id}: " . $e->getMessage());

            return $this->outcome($this->itemResult($ticketId, false, null, 'HANDOVER_FAILED', 'This ticket could not be handed over. Try again.', 500));
        }
    }

    private function keep(EmployeeLeaveRequest $leave, object $leaver, object $ticket, array $actor): array
    {
        $ticketId = (int) $ticket->ticket_ID;
        $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_KEPT, $actor);
        $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_KEPT, 'kept with ' . $this->name($leaver));

        return $this->outcome($this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_KEPT, null, 'Kept with the employee.'));
    }

    /**
     * Return to department queue, or the co-assignee / queue row / CS fallbacks that replace it.
     */
    private function queue(EmployeeLeaveRequest $leave, object $leaver, object $ticket, array $actor, array $situation): array
    {
        $ticketId = (int) $ticket->ticket_ID;
        $leaverId = (int) $leaver->emp_id;
        $isSystem = $actor['type'] === LeaveTicketHandover::ACTOR_SYSTEM;
        $broadcast = fn (string $event, array $removed) => fn () => $this->broadcast($event, $ticketId, $actor, $removed);

        // The leaver only sits in a department queue for this ticket: drop their pending row. If no
        // other available manager is left, the orphan sweep sends the ticket back to CS afterwards.
        if ($situation['queue_row']) {
            $this->routing->closeRows($ticketId, [$leaverId]);
            $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_CO_ASSIGNEE_DROPPED, $actor);
            $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_CO_ASSIGNEE_DROPPED, 'removed from the department queue');

            return $this->outcome(
                $this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_CO_ASSIGNEE_DROPPED, null, 'Removed from the department queue.'),
                [$broadcast('assigned', [$leaverId])],
                moved: true,
                orphanCheck: true,
            );
        }

        // A ticket already with CS (Open, Reopened): only the leaver's row closes.
        if ($situation['category'] === self::CATEGORY_OTHER) {
            $this->closeLeaverRow($ticketId, $leaverId);
            $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_RETURNED_TO_CS, $actor);
            $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_RETURNED_TO_CS, 'left with Customer Service');
            $effects = [$broadcast('assigned', [$leaverId])];
            if ($isSystem) {
                $effects[] = fn () => $this->notifyBranchCs($ticketId, 'left with CS because its assignee is on leave');
            }

            return $this->outcome($this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_RETURNED_TO_CS, null, 'Left with Customer Service.'), $effects, moved: true);
        }

        // A working co-assignee carries on: only the leaver's row closes, ownership passes to the heir.
        if ($situation['heir'] !== null) {
            $this->closeLeaverRow($ticketId, $leaverId);
            $this->passOwnership($ticket, $leaverId, $situation['heir']);
            $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_CO_ASSIGNEE_DROPPED, $actor);
            $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_CO_ASSIGNEE_DROPPED, 'removed; ' . $situation['heir']['name'] . ' carries on');
            $effects = [$broadcast('assigned', [$leaverId])];
            if ($isSystem) {
                $effects[] = fn () => $this->notifyBranchCs($ticketId, 'continues with ' . $situation['heir']['name'] . ' because its other assignee is on leave');
            }

            return $this->outcome($this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_CO_ASSIGNEE_DROPPED, null, $situation['heir']['name'] . ' carries on with this ticket.'), $effects, moved: true);
        }

        $target = $this->departmentTarget($ticket, $leaver);
        $onHold = $situation['category'] === self::CATEGORY_ON_HOLD;

        if ($target && $target['routable']) {
            if (!$onHold && ($error = $this->transitionError($ticket, TicketStateMachine::STATE_ASSIGNED))) {
                return $this->outcome($error);
            }

            $department = $target['department'];
            $managerIds = $target['manager_ids'];
            $note = 'Handed over while ' . $this->name($leaver) . ' is on leave.';
            $closed = $this->routing->queueLockedTicket($ticket, $department, $managerIds, $actor['emp_id'], $actor['name'], $isSystem, $note);
            $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_QUEUED, $actor, departmentId: (int) $department->id);
            $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_QUEUED, 'returned to the ' . $department->name . ' queue');

            $effects = [
                fn () => $this->routing->notifyQueuedManagers($ticketId, $department, $managerIds, $actor['name']),
                $broadcast('department_assigned', $closed),
            ];
            if ($isSystem) {
                $effects[] = fn () => $this->notifyBranchCs($ticketId, 'was returned to the ' . $department->name . ' queue because its assignee is on leave');
            }

            return $this->outcome($this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_QUEUED, null, 'Returned to the ' . $department->name . ' queue.'), $effects, moved: true);
        }

        // Nobody in the department can take it: back to CS (an On Hold ticket stays On Hold).
        $reason = 'Returned to CS: ' . $this->name($leaver) . ' is on leave and ' . ($target['department']->name ?? 'the department') . ' has no available manager.';
        $closed = $this->routing->returnLockedTicketToCs($ticket, $actor['emp_id'], $actor['name'], $isSystem, $reason);
        $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_RETURNED_TO_CS, $actor);
        $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_RETURNED_TO_CS, 'returned to Customer Service' . ($onHold ? ' (still On Hold)' : ''));

        return $this->outcome(
            $this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_RETURNED_TO_CS, null, 'Returned to Customer Service: the department has no available manager.'),
            [
                fn () => $this->notifyBranchCs($ticketId, 'was returned to CS because its assignee is on leave and the department has no available manager'),
                $broadcast('department_returned', $closed),
            ],
            moved: true,
        );
    }

    /**
     * Drop the leaver from an Escalated ticket. The escalation, its level and its step up timer stay
     * exactly as they are, so this never counts as a team lead reassign.
     */
    private function dropEscalation(EmployeeLeaveRequest $leave, object $leaver, object $ticket, array $actor, array $situation): array
    {
        $ticketId = (int) $ticket->ticket_ID;
        $leaverId = (int) $leaver->emp_id;

        $this->closeLeaverRow($ticketId, $leaverId);
        if ((int) $ticket->assigned_to === $leaverId) {
            $next = $situation['heir']['emp_id']
                ?? ($this->routing->openRows($ticketId)->pluck('employee_ID')->map(fn ($id) => (int) $id)->first());
            if ($next) {
                DB::table('tickets')->where('ticket_ID', $ticketId)->update(['assigned_to' => (int) $next, 'updated_at' => now()]);
            }
        }

        $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_ESCALATION_DROPPED, $actor);
        $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_ESCALATION_DROPPED, 'dropped from the escalation');

        $effects = [
            fn () => $this->notifyEscalationHolders($ticketId, $leaver),
            fn () => $this->broadcast('assigned', $ticketId, $actor, [$leaverId]),
        ];
        if ($actor['type'] === LeaveTicketHandover::ACTOR_SYSTEM) {
            $effects[] = fn () => $this->notifyBranchCs($ticketId, 'stays Escalated; its assignee went on leave and was removed');
        }

        return $this->outcome($this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_ESCALATION_DROPPED, null, 'Removed from the escalation. It stays Escalated.'), $effects, moved: true);
    }

    private function reassign(EmployeeLeaveRequest $leave, object $leaver, object $ticket, array $actor, array $situation, array $item): array
    {
        $ticketId = (int) $ticket->ticket_ID;
        $leaverId = (int) $leaver->emp_id;
        $employeeIds = array_values(array_unique(array_map('intval', (array) ($item['employee_ids'] ?? []))));
        $overrideReason = $this->cleanText($item['override_reason'] ?? null);

        if (empty($employeeIds)) {
            return $this->outcome($this->itemResult($ticketId, false, null, 'EMPLOYEE_IDS_REQUIRED', 'Choose at least one person to reassign to.', 422));
        }
        if (in_array($leaverId, $employeeIds, true)) {
            return $this->outcome($this->itemResult($ticketId, false, null, 'EMPLOYEE_ON_LEAVE', 'Choose someone other than the employee going on leave.', 422));
        }
        // The manager handing over never reassigns a ticket to themselves.
        if ($actor['emp_id'] > 0 && in_array((int) $actor['emp_id'], $employeeIds, true)) {
            return $this->outcome($this->itemResult($ticketId, false, null, 'SELF_REASSIGN', 'Choose someone other than yourself.', 422));
        }

        if ($error = $this->reassignTargetError($ticket, $actor, $employeeIds, $overrideReason)) {
            return $this->outcome($error);
        }

        $category = $situation['category'];
        $hasHeir = $situation['heir'] !== null;
        if (!$hasHeir && in_array($category, [self::CATEGORY_PENDING, self::CATEGORY_IN_PROGRESS], true)
            && ($error = $this->transitionError($ticket, TicketStateMachine::STATE_ASSIGNED))) {
            return $this->outcome($error);
        }

        $this->closeLeaverRow($ticketId, $leaverId);
        $added = $this->routing->addPendingAssignees($ticketId, $employeeIds, $actor['emp_id']);

        if ($hasHeir) {
            $this->passOwnership($ticket, $leaverId, $situation['heir']);
        } else {
            $update = ['updated_at' => now()];
            if ($category === self::CATEGORY_ON_HOLD) {
                $update['assigned_to'] = $employeeIds[0];
                $update['held_from_status_ID'] = $this->routing->statusId('pending assignment', TicketStateMachine::STATUS_ID_PENDING_ASSIGNMENT);
            } elseif ($category === self::CATEGORY_ESCALATED) {
                if ((int) $ticket->assigned_to === $leaverId) {
                    $update['assigned_to'] = $employeeIds[0];
                }
            } else {
                $update['assigned_to'] = $employeeIds[0];
                $update['ticket_status_ID'] = $this->routing->statusId('pending assignment', TicketStateMachine::STATUS_ID_PENDING_ASSIGNMENT);
                // Leaving the label's base: clear the custom status label (reads ignore it anyway).
                $update['custom_status_id'] = null;
                $update['in_progress_owner'] = null;
            }
            DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);
        }

        $names = $this->names($employeeIds);
        $toNames = implode(', ', array_map(fn ($id) => $names[$id] ?? "Employee #{$id}", $employeeIds));
        $this->record($leave, $leaver, $ticketId, LeaveTicketHandover::ACTION_REASSIGNED, $actor, toEmpIds: $employeeIds, note: $overrideReason);
        $this->auditHandover($ticketId, $leave, $leaver, $actor, LeaveTicketHandover::ACTION_REASSIGNED, 'reassigned to ' . $toNames, [
            'to' => array_map(fn ($id) => ['id' => $id, 'name' => $names[$id] ?? "Employee #{$id}"], $employeeIds),
            'override_reason' => $overrideReason,
        ]);

        if ($overrideReason !== null) {
            Log::warning("Leave handover by [{$actor['name']}] bypassed track eligibility for ticket #{$ticketId}. Reason: {$overrideReason}");
        }

        return $this->outcome(
            $this->itemResult($ticketId, true, LeaveTicketHandover::ACTION_REASSIGNED, null, 'Reassigned to ' . $toNames . '.'),
            [
                fn () => $this->routing->notifyNewAssignees(DB::table('tickets')->where('ticket_ID', $ticketId)->first(), $added),
                fn () => $this->broadcast('assigned', $ticketId, $actor, [$leaverId]),
            ],
            moved: true,
        );
    }

    /**
     * The same checks a manual assignment makes: designated ticketing employees, not CS, active,
     * not on leave, inside the actor's scope, and eligible for the category track unless an
     * override reason (10 to 500 characters) is given.
     */
    private function reassignTargetError(object $ticket, array $actor, array $employeeIds, ?string $overrideReason): ?array
    {
        $ticketId = (int) $ticket->ticket_ID;

        if ($denied = app(EmployeeAssignmentService::class)->rejectNonTicketingEmployees($employeeIds)) {
            return $this->itemResult($ticketId, false, null, $denied['data']['code'] ?? 'NOT_TICKETING_EMPLOYEE', $denied['data']['message'] ?? 'Not a ticketing employee.', $denied['status']);
        }

        $members = DB::table('employees')
            ->whereIn('emp_id', $employeeIds)
            ->select('emp_id as id', 'first_name', 'last_name', 'role', 'department', 'position_level', 'technical_role', 'branch', 'branch_id', 'is_active')
            ->get();

        if ($members->count() !== count($employeeIds) || $members->contains(fn ($m) => !(bool) $m->is_active)) {
            return $this->itemResult($ticketId, false, null, 'INACTIVE_EMPLOYEE', 'Every selected person must be an active employee.', 422);
        }
        if ($members->contains(fn ($m) => in_array(strtolower(trim((string) $m->role)), self::CS_ROLES, true))) {
            return $this->itemResult($ticketId, false, null, 'INELIGIBLE_EMPLOYEE', 'Customer-service users cannot be assignees.', 422);
        }

        if ($actor['role'] === self::ROLE_DEPARTMENT_MANAGER) {
            $dept = $this->resolver->normalize((string) ($actor['emp']->department ?? ''));
            if ($members->contains(fn ($m) => $this->resolver->normalize((string) $m->department) !== $dept)) {
                return $this->itemResult($ticketId, false, null, 'OUT_OF_SCOPE', 'You can only reassign to people in your own department.', 403);
            }
        } elseif ($actor['role'] === self::ROLE_BRANCH_ADMIN) {
            $adminBranch = $this->access->adminBranchId($actor['user']) ?: 1;
            if ($members->contains(fn ($m) => ((int) $m->branch_id > 0 ? (int) $m->branch_id : 1) !== $adminBranch)) {
                return $this->itemResult($ticketId, false, null, 'OUT_OF_SCOPE', 'You can only reassign to people in your own branch.', 403);
            }
        }

        if ($refusal = $this->leaves->assignmentRefusal($employeeIds)) {
            return $this->itemResult($ticketId, false, null, 'EMPLOYEE_ON_LEAVE', $refusal['data']['message'], 422);
        }

        $track = EmployeeDirectoryController::resolveCategoryTrack($ticket);
        foreach ($members as $member) {
            $eligibility = EmployeeDirectoryController::checkEligibility($member, $ticket, $track);
            if ($eligibility['eligible']) {
                continue;
            }
            if ($overrideReason === null || mb_strlen($overrideReason) < 10) {
                return $this->itemResult($ticketId, false, null, 'OVERRIDE_REASON_REQUIRED', 'Give an override reason (at least 10 characters) to reassign someone outside the category track.', 422)
                    + ['employee_id' => (int) $member->id, 'reason' => $eligibility['reason'] ?? null];
            }
        }

        return null;
    }

    // ─── Ticket situation ───────────────────────────────────────────────────────

    /**
     * Where the ticket stands for the leaver: status category, other assignees (accepted and on
     * leave flags), the heir (working co-assignee with the earliest accepted row), whether the
     * leaver only sits in a department queue for it, and the actions that make sense.
     */
    private function situation(object $ticket, object $leaver): array
    {
        $ticketId = (int) $ticket->ticket_ID;
        $leaverId = (int) $leaver->emp_id;

        $state = $this->stateMachine->resolveState($ticket);
        $category = match ($state) {
            TicketStateMachine::STATE_ASSIGNED, TicketStateMachine::STATE_REASSIGNED => self::CATEGORY_PENDING,
            TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE, TicketStateMachine::STATE_IN_PROGRESS_CS => self::CATEGORY_IN_PROGRESS,
            TicketStateMachine::STATE_ON_HOLD => self::CATEGORY_ON_HOLD,
            TicketStateMachine::STATE_ESCALATED => self::CATEGORY_ESCALATED,
            default => self::CATEGORY_OTHER,
        };

        $rows = DB::table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->whereNull('completed_at')
            ->whereNotIn('assignment_status', self::INACTIVE_ASSIGNMENT_STATUSES)
            ->orderBy('assignment_ID')
            ->get(['assignment_ID', 'employee_ID', 'assignment_status', 'accepted_at']);

        $otherRows = $rows->filter(fn ($r) => (int) $r->employee_ID !== $leaverId)->values();
        $otherIds = $otherRows->pluck('employee_ID')->map(fn ($id) => (int) $id)->unique()->values()->all();
        $onLeave = $this->leaves->onLeaveIds($otherIds);
        $names = $this->names($otherIds);

        $others = $otherRows->map(fn ($r) => [
            'emp_id' => (int) $r->employee_ID,
            'name' => $names[(int) $r->employee_ID] ?? 'Employee #' . $r->employee_ID,
            'accepted' => $r->assignment_status === 'accepted' || $r->accepted_at !== null,
            'on_leave' => in_array((int) $r->employee_ID, $onLeave, true),
            'accepted_at' => $r->accepted_at,
            'assignment_id' => (int) $r->assignment_ID,
        ])->values()->all();

        $working = array_values(array_filter($others, fn ($o) => $o['accepted'] && !$o['on_leave']));
        usort($working, fn ($a, $b) => [(string) $a['accepted_at'], $a['assignment_id']] <=> [(string) $b['accepted_at'], $b['assignment_id']]);
        $heir = $working[0] ?? null;

        $route = $this->routing->waitingRoute($ticket);
        $leaverRow = $rows->first(fn ($r) => (int) $r->employee_ID === $leaverId);
        $queueRow = $route !== null
            && in_array($leaverId, $route->manager_ids, true)
            && $leaverRow
            && $leaverRow->assignment_status === 'assigned';

        if ($queueRow) {
            $allowed = [self::ACTION_QUEUE, self::ACTION_KEEP];
        } elseif ($category === self::CATEGORY_ESCALATED) {
            $allowed = [self::ACTION_REASSIGN, self::ACTION_DROP_ESCALATION, self::ACTION_KEEP];
        } elseif ($category === self::CATEGORY_OTHER) {
            $allowed = [self::ACTION_QUEUE, self::ACTION_KEEP];
        } else {
            $allowed = [self::ACTION_REASSIGN, self::ACTION_QUEUE, self::ACTION_KEEP];
        }

        return [
            'category' => $category,
            'others' => $others,
            'heir' => $heir,
            'queue_row' => $queueRow,
            'allowed' => $allowed,
        ];
    }

    /**
     * The department a Return to department queue would use: the ticket's routed department, else
     * the leaver's own department. Routable when it accepts routed tickets and has an available
     * manager in the ticket's branch other than the leaver.
     *
     * @return array{department:?object, routable:bool, reason:?string, manager_ids:int[]}|null
     */
    private function departmentTarget(object $ticket, object $leaver): ?array
    {
        $department = null;
        if (!empty($ticket->assigned_department_id)) {
            $department = DB::table('departments')->where('id', (int) $ticket->assigned_department_id)->first();
        }
        if (!$department) {
            $name = $this->resolver->normalize((string) ($leaver->department ?? ''));
            if ($name !== '') {
                $department = DB::table('departments')->whereRaw('LOWER(TRIM(name)) = ?', [$name])->first();
            }
        }

        if (!$department) {
            return ['department' => null, 'routable' => false, 'reason' => 'no_department', 'manager_ids' => []];
        }
        if (!$this->routing->acceptsRoutedTickets($department)) {
            return ['department' => $department, 'routable' => false, 'reason' => 'not_accepting', 'manager_ids' => []];
        }

        $managerIds = $this->resolver->managersFor($department, $this->resolver->ticketBranchId($ticket))
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->reject(fn ($id) => $id === (int) $leaver->emp_id)
            ->values()
            ->all();

        return [
            'department' => $department,
            'routable' => !empty($managerIds),
            'reason' => empty($managerIds) ? 'no_available_manager' : null,
            'manager_ids' => $managerIds,
        ];
    }

    private function isOpenTicketOf(int $ticketId, int $empId): bool
    {
        return self::openAssignmentsQuery([$empId])->where('ta.ticket_ID', $ticketId)->exists();
    }

    // ─── Writes ─────────────────────────────────────────────────────────────────

    /** Close every active row the leaver holds on the ticket and end their holding period. */
    private function closeLeaverRow(int $ticketId, int $leaverId): void
    {
        DB::table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->where('employee_ID', $leaverId)
            ->whereNotIn('assignment_status', self::INACTIVE_ASSIGNMENT_STATUSES)
            ->update(['assignment_status' => DepartmentRoutingService::CLOSED_STATUS, 'completed_at' => now(), 'updated_at' => now()]);
        $this->periods->release($ticketId, AssignmentPeriodRecorder::REASON_REASSIGNED, [$leaverId]);
    }

    /** When the leaver held assigned_to, it passes to the heir; the status stays as it is. */
    private function passOwnership(object $ticket, int $leaverId, array $heir): void
    {
        if ((int) $ticket->assigned_to === $leaverId) {
            DB::table('tickets')->where('ticket_ID', (int) $ticket->ticket_ID)->update(['assigned_to' => (int) $heir['emp_id'], 'updated_at' => now()]);
        }
    }

    /** One handover row per (leave, ticket); only a kept row is ever replaced. */
    private function record(EmployeeLeaveRequest $leave, object $leaver, int $ticketId, string $action, array $actor, ?int $departmentId = null, ?array $toEmpIds = null, ?string $note = null): void
    {
        LeaveTicketHandover::updateOrCreate(
            ['leave_request_id' => (int) $leave->id, 'ticket_ID' => $ticketId],
            [
                'from_emp_id' => (int) $leaver->emp_id,
                'action' => $action,
                'to_emp_ids' => $toEmpIds,
                'department_id' => $departmentId,
                'actor_type' => $actor['type'],
                'actor_emp_id' => $actor['type'] === LeaveTicketHandover::ACTOR_SYSTEM ? null : $actor['emp_id'],
                'note' => $note,
            ]
        );
    }

    /**
     * One staff only timeline row per handover action. The sentence is stored at write time so it
     * reads correctly after renames: "Handed over while <leaver> is on leave: <what> by <actor>".
     */
    private function auditHandover(int $ticketId, EmployeeLeaveRequest $leave, object $leaver, array $actor, string $action, string $what, array $extra = []): void
    {
        $isSystem = $actor['type'] === LeaveTicketHandover::ACTOR_SYSTEM;
        $leaverName = $this->name($leaver);

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $ticketId,
            'action_type' => self::AUDIT_ACTION,
            'event_type' => self::AUDIT_ACTION,
            'action_by_ID' => $isSystem ? 0 : (int) $actor['emp_id'],
            'actor_type' => $isSystem ? 'system' : 'employee',
            'details' => json_encode([
                'leave_request_id' => (int) $leave->id,
                'leaver_id' => (int) $leaver->emp_id,
                'leaver_name' => $leaverName,
                'action' => $action,
                'actor_name' => $actor['name'],
                'message' => "Handed over while {$leaverName} is on leave: {$what} by {$actor['name']}",
            ] + $extra),
            'is_system' => $isSystem ? 1 : 0,
            'is_internal' => 1,
            'created_at' => now(),
        ]);
    }

    /**
     * After queueing, tickets left waiting on a department with no available manager go back to
     * CS; their handover rows then read returned_to_cs.
     *
     * @param  array<int, int>  $ticketToLeave  tickets handed over in this run, mapped to their leave id
     * @return int[] handed over tickets that went back to CS
     */
    private function returnOrphans(array $ticketToLeave): array
    {
        $returned = $this->routing->returnOrphanedRoutes();
        $mine = [];
        foreach ($returned as $ticketId) {
            $leaveId = $ticketToLeave[(int) $ticketId] ?? null;
            if ($leaveId === null) {
                continue;
            }
            LeaveTicketHandover::where('leave_request_id', $leaveId)
                ->where('ticket_ID', (int) $ticketId)
                ->update(['action' => LeaveTicketHandover::ACTION_RETURNED_TO_CS, 'department_id' => null, 'updated_at' => now()]);
            $mine[] = (int) $ticketId;
        }

        return $mine;
    }

    private function remainingCount(EmployeeLeaveRequest $leave): int
    {
        return $this->pendingCounts([$leave])[(int) $leave->id] ?? 0;
    }

    // ─── Notifications ──────────────────────────────────────────────────────────

    private function notifyLeaver(EmployeeLeaveRequest $leave, int $moved): void
    {
        $noun = $moved === 1 ? 'ticket was' : 'tickets were';
        $this->notifications->notifyRecipient(
            (int) $leave->emp_id,
            'employee',
            'Tickets Handed Over',
            $leave->status === EmployeeLeaveService::STATUS_PENDING
                ? "{$moved} of your {$noun} handed over ahead of your leave."
                : "{$moved} of your {$noun} handed over while you are on leave.",
            null,
            ['type' => 'leave_handover', 'leave_request_id' => (int) $leave->id, 'count' => $moved],
            'reassignment',
            true
        );
    }

    /** One bell per ticket to the active CS staff of the ticket's branch. */
    private function notifyBranchCs(int $ticketId, string $what): void
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return;
        }

        $branchId = $this->resolver->ticketBranchId($ticket);
        $context = $this->routing->ticketContext($ticket);
        $csIds = DB::table('employees')
            ->where('is_active', 1)
            ->where(function ($q) {
                $q->whereRaw('LOWER(TRIM(COALESCE(role, \'\'))) IN (?, ?, ?, ?, ?, ?)', ['customer service', 'cs', 'customer support', 'head of cs', 'head of customer service', 'cs_manager'])
                    ->orWhereRaw('LOWER(TRIM(COALESCE(department, \'\'))) IN (?, ?)', ['customer service', 'customer support']);
            })
            ->where(function ($q) use ($branchId) {
                $q->where('branch_id', $branchId);
                if ($branchId === 1) {
                    $q->orWhereNull('branch_id')->orWhere('branch_id', 0);
                }
            })
            ->pluck('emp_id');

        foreach ($csIds as $csId) {
            $this->notifications->notifyRecipient(
                (int) $csId,
                'employee',
                'Ticket Handed Over',
                "Ticket {$context['ref']}: \"{$ticket->title}\" {$what}.",
                $ticketId,
                $context['data'] + ['type' => 'leave_handover'],
                'reassignment',
                true
            );
        }
    }

    /**
     * Bell to whoever holds the escalation: the managers it was escalated to at its current level
     * (branch admin level when it reached the branch admin, else team lead level), leaving out
     * anyone inactive or on leave.
     */
    private function notifyEscalationHolders(int $ticketId, object $leaver): void
    {
        $records = DB::table('ticket_audit_logs')
            ->where('ticket_ID', $ticketId)
            ->where('action_type', 'escalated_to_managers')
            ->orderBy('log_ID')
            ->get(['details']);

        $branchAdminIds = [];
        $teamLeadIds = [];
        foreach ($records as $row) {
            $details = json_decode((string) $row->details, true) ?: [];
            $ids = array_map('intval', (array) ($details['manager_ids'] ?? []));
            if (($details['level'] ?? null) === 'branch_admin') {
                $branchAdminIds = array_merge($branchAdminIds, $ids);
            } else {
                $teamLeadIds = array_merge($teamLeadIds, $ids);
            }
        }

        $holders = array_values(array_unique(!empty($branchAdminIds) ? $branchAdminIds : $teamLeadIds));
        $holders = array_values(array_diff($holders, $this->leaves->onLeaveIds($holders), [(int) $leaver->emp_id]));
        $holders = DB::table('employees')->whereIn('emp_id', $holders ?: [0])->where('is_active', 1)->pluck('emp_id')->map(fn ($id) => (int) $id)->all();
        if (empty($holders)) {
            return;
        }

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $context = $this->routing->ticketContext($ticket);
        foreach ($holders as $holderId) {
            $this->notifications->notifyRecipient(
                $holderId,
                'employee',
                'Escalated Ticket Assignee On Leave',
                "{$this->name($leaver)} went on leave and was removed from escalated Ticket {$context['ref']}: \"{$ticket->title}\". The escalation stays with you.",
                $ticketId,
                $context['data'] + ['type' => 'leave_handover_escalation'],
                'escalation_delegation',
                true
            );
        }
    }

    private function broadcast(string $event, int $ticketId, array $actor, array $removedIds): void
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        // The ticket-updates channel also reaches customers, so the event uses the generic assignment
        // action names and carries nothing that says a handover or a leave happened.
        $this->notifications->broadcastTicketChange($event, $ticketId, [
            'ticket_id' => $ticketId,
            'assigned_to' => $ticket->assigned_to ?? null,
            'assigned_department_id' => $ticket->assigned_department_id ?? null,
            'acted_by' => $actor['emp_id'] ?: null,
            'removed_employee_ids' => array_values(array_map('intval', $removedIds)),
        ]);
    }

    // ─── Helpers ────────────────────────────────────────────────────────────────

    private function transitionError(object $ticket, string $target): ?array
    {
        try {
            $this->stateMachine->validateTransition($ticket, $this->stateMachine->resolveState($ticket), $target);
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return $this->itemResult((int) $ticket->ticket_ID, false, null, 'ACTION_NOT_ALLOWED', $e->getMessage(), 422);
        }

        return null;
    }

    /** @param callable[] $effects */
    private function runEffects(array $effects): void
    {
        foreach ($effects as $effect) {
            try {
                $effect();
            } catch (\Throwable $e) {
                Log::warning('Leave handover follow up failed: ' . $e->getMessage());
            }
        }
    }

    private function outcome(array $result, array $effects = [], bool $moved = false, bool $skipped = false, bool $orphanCheck = false): array
    {
        return ['result' => $result, 'effects' => $effects, 'moved' => $moved, 'skipped' => $skipped, 'orphan_check' => $orphanCheck];
    }

    private function itemResult(int $ticketId, bool $ok, ?string $recorded, ?string $code, string $message, int $status = 200): array
    {
        return [
            'ticket_id' => $ticketId,
            'ok' => $ok,
            'action_recorded' => $recorded,
            'code' => $code,
            'message' => $message,
            'status' => $ok ? 200 : $status,
        ];
    }

    private function leaverKind(object $leaver): string
    {
        if (TicketingAccess::normalizeRole($leaver->role ?? '') === 'superadmin') {
            return 'superadmin';
        }
        if (TicketingAccess::isAdmin($leaver)) {
            return 'branch_admin';
        }
        if (EmployeeDirectoryController::isTeamLeadOrManager($leaver) || $this->resolver->isManager($leaver)) {
            return 'team_lead';
        }

        return 'staff';
    }

    private function sameDepartment(object $a, object $b): bool
    {
        $deptA = $this->resolver->normalize((string) ($a->department ?? ''));

        return $deptA !== '' && $deptA === $this->resolver->normalize((string) ($b->department ?? ''));
    }

    /** branch_id first, else the normalized branch name. */
    private function sameBranch(object $a, object $b): bool
    {
        if (!empty($a->branch_id) && !empty($b->branch_id)) {
            return (int) $a->branch_id === (int) $b->branch_id;
        }

        $nameA = strtolower(trim((string) ($a->branch ?? '')));

        return $nameA !== '' && $nameA === strtolower(trim((string) ($b->branch ?? '')));
    }

    private function adminSharesBranch($user, ?object $actorEmp, object $leaver): bool
    {
        $adminBranchId = $this->access->adminBranchId($user);
        if ($adminBranchId && !empty($leaver->branch_id)) {
            return $adminBranchId === (int) $leaver->branch_id;
        }

        $actorBranch = strtolower(trim((string) ($user->branch ?? $actorEmp->branch ?? '')));

        return $actorBranch !== '' && $actorBranch === strtolower(trim((string) ($leaver->branch ?? '')));
    }

    private function name(object $employee): string
    {
        return trim(($employee->first_name ?? '') . ' ' . ($employee->last_name ?? '')) ?: ($employee->email ?? 'An employee');
    }

    /**
     * @param  array<int, int|string|null>  $ids
     * @return array<int, string>
     */
    private function names(array $ids): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if (empty($ids)) {
            return [];
        }

        return DB::table('employees')->whereIn('emp_id', $ids)
            ->selectRaw("emp_id, TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) as name")
            ->pluck('name', 'emp_id')
            ->mapWithKeys(fn ($name, $id) => [(int) $id => $name])
            ->all();
    }

    private function cleanText(?string $text): ?string
    {
        if ($text === null) {
            return null;
        }
        $clean = trim(strip_tags($text));

        return $clean === '' ? null : mb_substr($clean, 0, 500);
    }

    private function ref(int $ticketId): string
    {
        return 'TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT);
    }

    private function error(int $status, string $message, ?string $code = null): array
    {
        return ['status' => $status, 'data' => array_filter(['message' => $message, 'code' => $code])];
    }
}
