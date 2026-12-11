<?php

namespace App\Services;

use Ticketing\Reporting\TechnicalDepartments;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Ticketing\Reporting\BranchScope;
use Ticketing\Reporting\SlaOutcomeService;

/**
 * Live summary and breached queue for Service, IT and Customer Service managers (spec 0031 AC-7, AC-8).
 *
 * Scope always comes from the manager's own employees row, never from the request:
 *   Service or IT manager  tickets whose assignee's department is the manager's department
 *   CS manager             every ticket in the branch, unassigned ones included
 * Every scope is limited to the manager's branch. Breaches use SlaOutcomeService (open, past due, not on hold).
 */
class ManagerDashboardService
{
    public const CACHE_TTL = 30;
    public const CUSTOMER_SERVICE = 'Customer Service';

    private const NOT_OPEN_STATUSES = ['resolved', 'closed', 'discarded', 'cancelled'];

    protected SlaOutcomeService $slaOutcomes;
    protected SLAService $slaService;

    public function __construct(
        ?SlaOutcomeService $slaOutcomes = null,
        ?SLAService $slaService = null
    ) {
        $this->slaOutcomes = $slaOutcomes ?? app(SlaOutcomeService::class);
        $this->slaService = $slaService ?? app(SLAService::class);
    }

    /**
     * The department a manager may see, or null when the manager's department has no dashboard.
     * Returns the canonical name ("Service", "IT", "Customer Service").
     */
    public static function supportedDepartment(?string $department): ?string
    {
        if ($department !== null && strcasecmp(trim($department), self::CUSTOMER_SERVICE) === 0) {
            return self::CUSTOMER_SERVICE;
        }

        return TechnicalDepartments::canonical($department);
    }

    public static function isManager(object $employee): bool
    {
        return strcasecmp(trim((string) ($employee->position_level ?? '')), 'Manager') === 0;
    }

    /**
     * Build the AC-7 payload for a manager's employees row. Callers check isManager and supportedDepartment first.
     */
    public function forManager(object $manager, bool $forceRefresh = false): array
    {
        $department = self::supportedDepartment($manager->department ?? null);
        $isBranchMode = $department === self::CUSTOMER_SERVICE;
        $branch = $this->resolveBranch($manager);

        $cacheKey = 'manager_dash_' . ($isBranchMode ? 'all' : strtolower((string) $department)) . '_' . $branch->id;
        if ($forceRefresh) {
            Cache::forget($cacheKey);
        }

        $cached = Cache::get($cacheKey);
        if ($cached !== null) {
            return $cached;
        }

        try {
            $lock = Cache::lock("lock:{$cacheKey}", 10);
            if ($lock->block(5)) {
                try {
                    $cached = Cache::get($cacheKey);
                    if ($cached !== null) {
                        return $cached;
                    }
                    $value = $this->compute($department, $isBranchMode, $branch);
                    Cache::put($cacheKey, $value, self::CACHE_TTL);
                    return $value;
                } finally {
                    $lock->release();
                }
            }
        } catch (\Throwable $e) {
            // Fall through to standard Cache::remember
        }

        return Cache::remember($cacheKey, self::CACHE_TTL, function () use ($department, $isBranchMode, $branch) {
            return $this->compute($department, $isBranchMode, $branch);
        });
    }

    protected function compute(string $department, bool $isBranchMode, object $branch): array
    {
        $now = now();

        $query = DB::table('tickets as t')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->leftJoin('employees as e', 'e.emp_id', '=', 't.assigned_to')
            ->whereNotIn(DB::raw('LOWER(TRIM(ts.status_name))'), self::NOT_OPEN_STATUSES);

        BranchScope::applyTicketFilter($query, $branch);

        if (!$isBranchMode) {
            // AC-8: Service and IT scopes are by the assignee's department; unassigned tickets are not in them.
            // Same rule as the manager's ticket list: any open assignment, or assigned_to, in the department.
            // (A ticket can have a Service engineer in ticket_assignments while assigned_to is someone else.)
            $this->applyDepartmentScope($query, $department);
        }

        $openTickets = $query->select(
            't.ticket_ID',
            't.ticket_number',
            't.title',
            't.ticket_status_ID',
            't.custom_status_id',
            'ts.status_name',
            'tp.priority_name',
            'tp.color_code as priority_color',
            't.assigned_to',
            'e.first_name as assignee_first_name',
            'e.last_name as assignee_last_name',
            'e.email as assignee_email',
            'e.department as assignee_department',
            't.resolution_due_at',
            't.resolved_at',
            't.closed_at',
            't.sla_status',
            't.created_at'
        )->get();

        // Service / IT: the assignee to show is the one from the manager's own department.
        $deptAssignees = $isBranchMode
            ? []
            : $this->departmentAssignees($openTickets->pluck('ticket_ID')->map(fn ($id) => (int) $id)->all(), $department);

        $unassigned = 0;
        $withinSla = 0;
        $breachedQueue = [];

        foreach ($openTickets as $t) {
            $deptAssignee = $deptAssignees[(int) $t->ticket_ID] ?? null;
            if ($deptAssignee) {
                $t->assigned_to = $deptAssignee->emp_id;
                $t->assignee_first_name = $deptAssignee->first_name;
                $t->assignee_last_name = $deptAssignee->last_name;
                $t->assignee_email = $deptAssignee->email;
                $t->assignee_department = $deptAssignee->department;
            }

            if (empty($t->assigned_to)) {
                $unassigned++;
            }

            if ($this->slaOutcomes->isOpenBreach($t, $now)) {
                $dueAt = Carbon::parse($t->resolution_due_at);
                $breachedQueue[] = [
                    'ticket_ID' => (int) $t->ticket_ID,
                    'ticket_number' => TicketNumberGeneratorService::refFor($t->ticket_ID, $t->ticket_number ?? null),
                    'title' => $t->title,
                    'status_name' => $t->status_name,
                    'priority_name' => $t->priority_name,
                    'priority_color' => $t->priority_color ?? null,
                    'department' => empty($t->assigned_to) ? null : ($t->assignee_department ?: null),
                    'assignee_id' => empty($t->assigned_to) ? null : (int) $t->assigned_to,
                    'assignee_name' => empty($t->assigned_to) ? null : $this->assigneeName($t),
                    'resolution_due_at' => $dueAt->toIso8601String(),
                    'overdue_minutes' => (int) $dueAt->diffInMinutes($now),
                    'created_at' => $t->created_at ? Carbon::parse($t->created_at)->toIso8601String() : null,
                ];
                continue;
            }

            if ($this->isWithinSla($t, $now)) {
                $withinSla++;
            }
        }

        // Most overdue first.
        usort($breachedQueue, fn ($a, $b) => strcmp($a['resolution_due_at'], $b['resolution_due_at']));

        return [
            'scope' => [
                'department' => $department,
                'branch_id' => $branch->id,
                'branch_name' => $branch->name,
                'mode' => $isBranchMode ? 'branch' : 'department',
            ],
            'summary' => [
                'total_open' => $openTickets->count(),
                'unassigned' => $unassigned,
                'within_sla' => $withinSla,
                'breached' => count($breachedQueue),
            ],
            'breached_queue' => $breachedQueue,
            'generated_at' => $now->toIso8601String(),
        ];
    }

    /**
     * The manager's ticket list (Service / IT manager tickets page): open tickets in the
     * manager's scope, with their assignees and whether each is escalated or breached.
     * Same scope as the dashboard: assignee department (any open assignment, or assigned_to)
     * for Service and IT managers, the whole branch for the CS manager. Not cached, so a
     * reassignment shows on the next load.
     *
     * @return array{scope: array, tickets: array<int, array>}
     */
    public function ticketsForManager(object $manager): array
    {
        $department = self::supportedDepartment($manager->department ?? null);
        $isBranchMode = $department === self::CUSTOMER_SERVICE;
        $branch = $this->resolveBranch($manager);
        $now = now();

        $query = DB::table('tickets as t')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->leftJoin('problem_categories as pc', 'pc.problem_category_ID', '=', 't.problem_category_ID')
            // Requester: the client, or the employee who raised an internal ticket.
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->leftJoin('employees as req', 'req.emp_id', '=', 't.requested_by')
            ->whereNotIn(DB::raw('LOWER(TRIM(ts.status_name))'), self::NOT_OPEN_STATUSES);

        // Tickets escalated to this manager show (and can be reassigned): those naming them in an escalation
        // record, or Escalated tickets worked by their department in their own branch.
        $escalatedToMe = $isBranchMode
            ? []
            : app(EscalationParticipants::class)->ticketIdsForManager((int) ($manager->emp_id ?? 0), $department, (int) ($branch->id ?? 1));

        $scoped = function ($scope) use ($branch, $isBranchMode, $department) {
            BranchScope::applyTicketFilter($scope, $branch);

            if (!$isBranchMode) {
                $this->applyDepartmentScope($scope, $department);
            }
        };

        $query->where(function ($outer) use ($scoped, $escalatedToMe) {
            $outer->where(fn ($scope) => $scoped($scope));
            if (!empty($escalatedToMe)) {
                $outer->orWhereIn('t.ticket_ID', $escalatedToMe);
            }
        });

        $rows = $query->select(
            't.ticket_ID',
            't.ticket_number',
            't.title',
            't.description',
            't.ticket_status_ID',
            't.custom_status_id',
            'ts.status_name',
            't.priority_ID',
            'tp.priority_name',
            'tp.color_code as priority_color',
            'pc.category_name',
            't.assigned_to',
            't.assigned_department_id',
            't.branch_id',
            't.in_progress_owner',
            't.resolution_due_at',
            't.resolved_at',
            't.closed_at',
            't.sla_status',
            't.escalation_reason',
            't.created_by',
            't.requested_by',
            't.is_internal',
            'c.client_name',
            'c.email as client_email',
            DB::raw("TRIM(CONCAT(COALESCE(req.first_name, ''), ' ', COALESCE(req.last_name, ''))) as requester_employee_name"),
            'req.email as requester_employee_email',
            't.created_at',
            't.updated_at'
        )->orderByDesc('t.updated_at')->get();

        $ticketIds = $rows->pluck('ticket_ID')->map(fn ($id) => (int) $id)->all();
        $assigneesByTicket = [];
        $onlineSince = $now->copy()->subSeconds(max(1, (int) config('presence.online_window_seconds', 90)));
        if (!empty($ticketIds)) {
            DB::table('ticket_assignments as ta')
                ->join('employees as e', 'e.emp_id', '=', 'ta.employee_ID')
                ->whereIn('ta.ticket_ID', $ticketIds)
                ->whereNull('ta.completed_at')
                ->select('ta.ticket_ID', 'e.emp_id', 'e.first_name', 'e.last_name', 'e.department', 'e.is_active', 'e.last_seen_at', 'ta.assignment_status')
                ->orderBy('ta.assigned_at')
                ->get()
                ->each(function ($a) use (&$assigneesByTicket, $onlineSince) {
                    $name = trim("{$a->first_name} {$a->last_name}");
                    // Presence comes from heartbeat freshness (spec 0035); no heartbeat means offline.
                    $isOnline = (bool) $a->is_active
                        && !empty($a->last_seen_at)
                        && Carbon::parse($a->last_seen_at)->greaterThanOrEqualTo($onlineSince);
                    $assigneesByTicket[(int) $a->ticket_ID][] = [
                        'id' => (int) $a->emp_id,
                        'name' => $name !== '' ? $name : 'Engineer #' . $a->emp_id,
                        'department' => $a->department,
                        'assignment_status' => $a->assignment_status,
                        'presence' => !$a->is_active ? 'inactive' : ($isOnline ? 'online' : 'offline'),
                        'is_online' => $isOnline,
                    ];
                });
        }

        // Tickets escalated to this manager: they may join the ticket conversation.
        $managerId = (int) ($manager->emp_id ?? 0);
        $escalationManagers = app(EscalationParticipants::class)->managerIdsFor($ticketIds);
        // Held by the branch admin now: reached that level and not sent back down since.
        $withBranchAdmin = app(EscalationParticipants::class)->ticketIdsWithBranchAdmin($ticketIds);
        // Latest step up countdown per ticket, one query for the whole list.
        $timers = app(EscalationStepUpService::class)->latestFor($ticketIds);
        // An assignee's pending request to be taken off the ticket, newest per ticket.
        $pendingReassigns = empty($ticketIds) ? collect() : DB::table('reassignment_requests as rr')
            ->leftJoin('employees as e', 'e.emp_id', '=', 'rr.employee_id')
            ->whereIn('rr.ticket_id', $ticketIds)
            ->where('rr.status', 'pending')
            ->orderByDesc('rr.request_id')
            ->get(['rr.ticket_id', 'rr.employee_id', 'rr.reason', 'rr.requested_at', 'rr.created_at', 'e.first_name', 'e.last_name', 'e.department'])
            ->unique('ticket_id')
            ->keyBy('ticket_id');

        $managerDept = strtolower(trim((string) ($manager->department ?? '')));

        $tickets = $rows->map(function ($t) use ($now, $assigneesByTicket, $managerId, $escalationManagers, $escalatedToMe, $withBranchAdmin, $timers, $pendingReassigns, $managerDept) {
            $pendingReassign = $pendingReassigns->get((int) $t->ticket_ID);
            $reassignRequester = $pendingReassign ? trim(($pendingReassign->first_name ?? '') . ' ' . ($pendingReassign->last_name ?? '')) : '';
            $reassignAt = $pendingReassign ? ($pendingReassign->requested_at ?: $pendingReassign->created_at) : null;
            $escalatedToThisManager = in_array($managerId, $escalationManagers[(int) $t->ticket_ID] ?? [], true)
                || in_array((int) $t->ticket_ID, $escalatedToMe, true);
            $isEscalated = strcasecmp(trim((string) $t->status_name), 'Escalated') === 0;
            $isBreached = $this->slaOutcomes->isOpenBreach($t, $now);

            // Same requester rule as the ticket details payload (TicketService).
            $isInternal = (bool) $t->is_internal;
            $requesterName = $isInternal
                ? (($t->requester_employee_name ?? '') !== ''
                    ? $t->requester_employee_name
                    : ($t->requested_by ? 'Employee #' . $t->requested_by : 'Internal Requester'))
                : ($t->client_name ?: 'Unknown Customer');
            $requesterEmail = $isInternal ? ($t->requester_employee_email ?: null) : ($t->client_email ?: null);

            // The manager's own open assignment row, when the ticket was routed or assigned to them.
            $myAssignment = collect($assigneesByTicket[(int) $t->ticket_ID] ?? [])
                ->first(fn ($a) => (int) $a['id'] === $managerId);
            $isPendingAssignment = (int) $t->ticket_status_ID === TicketStateMachine::STATUS_ID_PENDING_ASSIGNMENT;
            // The manager accepted the ticket and works it themself (In Progress, employee owned).
            $worksItMyself = (int) $t->ticket_status_ID === TicketStateMachine::STATUS_ID_IN_PROGRESS
                && ($t->in_progress_owner ?? null) !== TicketStateMachine::OWNER_CS
                && ((int) ($t->assigned_to ?? 0) === $managerId
                    || ($myAssignment['assignment_status'] ?? null) === 'accepted');

            // Supervisor actions (close, hold, resume, take over), the same rules the endpoints apply:
            // the team lead supervises an escalated or breaching ticket they do not work themself,
            // while the branch admin does not hold it. The menu shows only what the matrix allows.
            $statusId = (int) $t->ticket_status_ID;
            $atBranchAdmin = in_array((int) $t->ticket_ID, $withBranchAdmin, true);
            $onMine = (int) ($t->assigned_to ?? 0) === $managerId
                || in_array($myAssignment['assignment_status'] ?? null, ['assigned', 'accepted'], true);
            $supervised = !$onMine && !$atBranchAdmin && (($isEscalated && $escalatedToThisManager) || $isBreached);
            $isOnHold = in_array($statusId, [TicketStateMachine::STATUS_ID_ON_HOLD, TicketStateMachine::STATUS_ID_PENDING], true);
            $allowed = ($supervised || $isOnHold || ($isEscalated && $escalatedToThisManager))
                ? $this->stateMachine()->getAllowedTransitions($this->stateMachine()->resolveState($t))
                : [];
            $canResume = $isOnHold && !$onMine
                && ($supervised || app(EscalationChain::class)->heldByTeamLead($t, $managerId));

            return [
                'ticket_ID' => (int) $t->ticket_ID,
                'id' => TicketNumberGeneratorService::refFor($t->ticket_ID, $t->ticket_number ?? null),
                'title' => $t->title,
                'description' => $t->description,
                'status' => $t->status_name,
                'ticket_status_ID' => (int) $t->ticket_status_ID,
                'custom_status' => CustomStatusLabel::forTicket($t),
                'priority' => $t->priority_name,
                'priority_color' => $t->priority_color ?? null,
                'priority_ID' => $t->priority_ID ? (int) $t->priority_ID : null,
                'category' => $t->category_name,
                'customer' => $requesterName,
                'customer_name' => $requesterName,
                'customer_email' => $requesterEmail,
                'created_by' => $t->created_by ? (int) $t->created_by : null,
                'requested_by' => $t->requested_by ? (int) $t->requested_by : null,
                'is_internal' => $isInternal,
                'assigned_to' => $t->assigned_to ? (int) $t->assigned_to : null,
                'assignees' => $assigneesByTicket[(int) $t->ticket_ID] ?? [],
                'assigned_department_id' => $t->assigned_department_id ? (int) $t->assigned_department_id : null,
                // Routed tickets are claimed through the department flow, which also clears the other managers' rows.
                'routed_to_department' => !empty($t->assigned_department_id) && $isPendingAssignment,
                'assigned_to_me' => $myAssignment !== null,
                // The manager may take a ticket that waits on their own acceptance.
                'can_accept' => $myAssignment !== null && $isPendingAssignment
                    && ($myAssignment['assignment_status'] ?? null) === 'assigned',
                'resolution_due_at' => $t->resolution_due_at ? Carbon::parse($t->resolution_due_at)->toIso8601String() : null,
                'sla_status' => $isBreached ? 'Breached' : $t->sla_status,
                'escalation_reason' => $t->escalation_reason,
                'is_escalated' => $isEscalated,
                'is_breached' => $isBreached,
                // Managers step in only on escalated or breached tickets.
                // While the branch admin holds the ticket the team lead only watches it.
                'can_reassign' => ($isEscalated || $isBreached) && !$atBranchAdmin,
                'can_join_conversation' => $escalatedToThisManager,
                'escalated_to_me' => $escalatedToThisManager,
                // The team lead passes an escalated ticket up to the branch admin, again after a return,
                // and may escalate a ticket they work themself straight to the branch admin.
                'can_escalate_to_branch_admin' => (($isEscalated && $escalatedToThisManager) || $worksItMyself)
                    && !in_array((int) $t->ticket_ID, $withBranchAdmin, true),
                'escalated_to_branch_admin' => in_array((int) $t->ticket_ID, $withBranchAdmin, true),
                'allowed_transitions' => $allowed,
                'is_supervised' => $supervised,
                // CS evaluates proof, so a team lead never closes a Pending Evaluation ticket.
                'can_close' => $supervised && $statusId !== TicketStateMachine::STATUS_ID_PENDING_EVALUATION
                    && in_array('Closed', $allowed, true),
                'can_hold' => $supervised && !$isOnHold && in_array('On Hold/Pending', $allowed, true),
                'can_resume' => $canResume,
                'can_take_over' => $isEscalated && $escalatedToThisManager && !$atBranchAdmin
                    && in_array('In Progress (Employee-owned)', $allowed, true),
                'escalation_timer' => $timers[(int) $t->ticket_ID] ?? null,
                // Same fields the CS lists and ticket details carry for a pending reassignment request.
                'reassignmentRequested' => $pendingReassign !== null,
                'reassignmentReason' => $pendingReassign->reason ?? null,
                'reassignmentRequestedBy' => $pendingReassign ? ($reassignRequester !== '' ? $reassignRequester : 'Assigned Employee') : null,
                'reassignmentRequestedById' => $pendingReassign ? (int) $pendingReassign->employee_id : null,
                'reassignmentRequestedAt' => $reassignAt ? Carbon::parse($reassignAt)->toIso8601String() : null,
                // The team lead decides on requests from their own department's staff (employee-service enforces it).
                'can_respond_reassignment' => $pendingReassign !== null
                    && (int) $pendingReassign->employee_id !== $managerId
                    && $managerDept !== ''
                    && strtolower(trim((string) ($pendingReassign->department ?? ''))) === $managerDept,
                'created_at' => $t->created_at ? Carbon::parse($t->created_at)->toIso8601String() : null,
                'updated_at' => $t->updated_at ? Carbon::parse($t->updated_at)->toIso8601String() : null,
            ];
        })->values()->all();
        $tickets = app(HoldRequestService::class)->annotateRows($tickets);
        // A branch with no branch admin keeps the escalation with the team lead.
        $tickets = app(EscalationChain::class)->markNoBranchAdmin($tickets);

        return [
            'scope' => [
                'department' => $department,
                'branch_id' => $branch->id,
                'branch_name' => $branch->name,
                'mode' => $isBranchMode ? 'branch' : 'department',
            ],
            'tickets' => $tickets,
            'server_time' => now()->toIso8601String(),
        ];
    }

    /**
     * Open, has an SLA, not on hold, and not yet past its resolution deadline.
     */
    protected function isWithinSla(object $ticket, Carbon $now): bool
    {
        if (empty($ticket->resolution_due_at)) {
            return false;
        }

        $metrics = $this->slaService->computeTicketSlaMetrics($ticket);
        if (($metrics['status'] ?? '') === 'No SLA Configured' || !empty($metrics['is_paused'])) {
            return false;
        }

        return Carbon::parse($ticket->resolution_due_at)->gte($now);
    }

    protected function resolveBranch(object $manager): object
    {
        $branchId = (int) ($manager->branch_id ?? 0);
        $row = $branchId > 0 ? DB::table('branches')->where('id', $branchId)->first() : null;

        if ($row) {
            return $row;
        }

        // Employees without a branch id belong to the main branch (same rule the admin scoping uses).
        return DB::table('branches')->where('id', 1)->first()
            ?? (object) ['id' => 1, 'slug' => 'main', 'name' => 'Main Branch', 'code' => 'MAIN'];
    }

    /**
     * Limit a tickets query (aliased t) to tickets with an open assignment, or assigned_to, in the department.
     * Shared by the dashboard and the ticket list so both count the same tickets.
     */
    protected function applyDepartmentScope($query, string $department): void
    {
        $deptNorm = TechnicalDepartments::normalize($department);
        $query->where(function ($q) use ($deptNorm) {
            $q->whereExists(function ($sub) use ($deptNorm) {
                $sub->select(DB::raw(1))
                    ->from('ticket_assignments as ta')
                    ->join('employees as ae', 'ae.emp_id', '=', 'ta.employee_ID')
                    ->whereColumn('ta.ticket_ID', 't.ticket_ID')
                    ->whereNull('ta.completed_at')
                    ->whereRaw('LOWER(TRIM(ae.department)) = ?', [$deptNorm]);
            })->orWhereExists(function ($sub) use ($deptNorm) {
                $sub->select(DB::raw(1))
                    ->from('employees as oe')
                    ->whereColumn('oe.emp_id', 't.assigned_to')
                    ->whereRaw('LOWER(TRIM(oe.department)) = ?', [$deptNorm]);
            });
        });
    }

    /**
     * The first open assignee from the department for each ticket, keyed by ticket id.
     *
     * @param  int[]  $ticketIds
     * @return array<int, object>
     */
    protected function departmentAssignees(array $ticketIds, string $department): array
    {
        if (empty($ticketIds)) {
            return [];
        }

        $byTicket = [];
        DB::table('ticket_assignments as ta')
            ->join('employees as ae', 'ae.emp_id', '=', 'ta.employee_ID')
            ->whereIn('ta.ticket_ID', $ticketIds)
            ->whereNull('ta.completed_at')
            ->whereRaw('LOWER(TRIM(ae.department)) = ?', [TechnicalDepartments::normalize($department)])
            ->orderBy('ta.assigned_at')
            ->get(['ta.ticket_ID', 'ae.emp_id', 'ae.first_name', 'ae.last_name', 'ae.email', 'ae.department'])
            ->each(function ($a) use (&$byTicket) {
                $byTicket[(int) $a->ticket_ID] ??= $a;
            });

        return $byTicket;
    }

    protected function assigneeName(object $t): string
    {
        $name = trim("{$t->assignee_first_name} {$t->assignee_last_name}");
        if ($name !== '') {
            return $name;
        }

        $prefix = explode('@', (string) ($t->assignee_email ?? ''))[0] ?? '';

        return $prefix !== '' ? ucwords(str_replace(['.', '_', '-'], ' ', $prefix)) : 'Employee #' . $t->assigned_to;
    }

    private function stateMachine(): TicketStateMachine
    {
        return app(TicketStateMachine::class);
    }

}
