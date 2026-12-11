<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Who an escalation goes to, one level at a time:
 *
 *   CS escalates     -> the team lead (manager) of the assignee's department, in the ticket's branch
 *                       (every team lead of the branch for an unassigned ticket with no department)
 *   team lead        -> the branch admin of the ticket's branch (manual, by the team lead)
 *
 * When the department has no team lead, CS's escalation goes straight to the branch admin.
 * The branch admin is the last level: superadmins are never part of the chain. When the branch has
 * no branch admin, an escalation cannot go past the team lead, and with no team lead either it is
 * refused.
 */
class EscalationChain
{
    public const LEVEL_TEAM_LEAD = 'team_lead';
    public const LEVEL_BRANCH_ADMIN = 'branch_admin';

    private const ADMIN_ROLES = ['admin', 'superadmin', 'super admin', 'it admin', 'administrator', 'system administrator'];

    public function __construct(
        protected SLAService $sla,
        protected EscalationParticipants $participants,
        protected TicketNotificationService $notifications,
        protected TicketCacheService $cache,
    ) {}

    /**
     * The first escalation step for a ticket: its team leads, or the branch admins when there are none.
     *
     * @return array{level: string, ids: int[]}
     */
    public function firstStep(object $ticket): array
    {
        $leads = $this->teamLeadIds($ticket);
        if (!empty($leads)) {
            return ['level' => self::LEVEL_TEAM_LEAD, 'ids' => $leads];
        }

        return ['level' => self::LEVEL_BRANCH_ADMIN, 'ids' => $this->branchAdminIds($ticket)];
    }

    /**
     * Who an escalation would reach, for display before escalating or assigning: the team leads per
     * department, then the branch admins. With employee ids it previews those employees as the
     * assignees; with a department name (when unassigned) it previews that department's leads;
     * without either, it uses the ticket's current assignees or department.
     *
     * @param  int[]|null  $employeeIds
     */
    public function preview(object $ticket, ?array $employeeIds = null, ?string $department = null): array
    {
        $employeeIds = $employeeIds === null
            ? $this->assigneeIds($ticket)
            : array_values(array_unique(array_filter(array_map('intval', $employeeIds))));

        $departments = [];
        if (!empty($employeeIds)) {
            $leads = collect($this->sla->resolveManagersForEmployees($employeeIds, $this->sla->ticketBranchId($ticket)));
            $names = DB::table('employees')->whereIn('emp_id', $employeeIds)->pluck('department')
                ->map(fn ($d) => trim((string) $d))->filter()->unique(fn ($d) => strtolower($d))->values();
            foreach ($names as $name) {
                $departments[] = [
                    'department' => $name,
                    'team_leads' => $leads
                        ->filter(fn ($m) => strcasecmp(trim((string) $m->department), $name) === 0)
                        ->map(fn ($m) => $this->person($m))->values()->all(),
                ];
            }
        } elseif ($department !== null && trim($department) !== '') {
            $deptName = trim($department);
            $rows = $this->teamLeadsForDepartment($ticket, $deptName);
            $departments[] = [
                'department' => $deptName,
                'team_leads' => $rows->map(fn ($m) => $this->person($m))->values()->all(),
            ];
        } else {
            $ids = $this->teamLeadIds($ticket);
            $rows = empty($ids) ? collect() : DB::table('employees')->whereIn('emp_id', $ids)->get();
            foreach ($rows->groupBy(fn ($m) => trim((string) $m->department)) as $name => $group) {
                $departments[] = ['department' => $name, 'team_leads' => $group->map(fn ($m) => $this->person($m))->values()->all()];
            }
        }

        $hasLead = collect($departments)->contains(fn ($d) => !empty($d['team_leads']));
        $adminIds = $this->branchAdminIds($ticket);
        $admins = empty($adminIds) ? collect() : DB::table('employees')->whereIn('emp_id', $adminIds)->get();

        return [
            'first_level' => $hasLead ? self::LEVEL_TEAM_LEAD : self::LEVEL_BRANCH_ADMIN,
            'departments' => $departments,
            'branch_admins' => $admins->map(fn ($a) => $this->person($a))->values()->all(),
            // False when the ticket's branch has no available branch admin: the escalation stops at the team lead.
            'has_branch_admin' => $admins->isNotEmpty(),
            // True when the branch has branch admins but every one of them is on leave today.
            'branch_admin_on_leave' => $admins->isEmpty() && !empty($this->branchAdminIds($ticket, true)),
        ];
    }

    /** @return int[] */
    private function assigneeIds(object $ticket): array
    {
        $ids = DB::table('ticket_assignments')
            ->where('ticket_ID', (int) ($ticket->ticket_ID ?? 0))
            ->whereNull('completed_at')
            ->pluck('employee_ID')
            ->map(fn ($id) => (int) $id)
            ->all();
        if (!empty($ticket->assigned_to)) {
            $ids[] = (int) $ticket->assigned_to;
        }

        return array_values(array_unique(array_filter($ids)));
    }

    private function person(object $e): array
    {
        return [
            'id' => (int) $e->emp_id,
            'name' => trim(($e->first_name ?? '') . ' ' . ($e->last_name ?? '')) ?: ('Employee #' . $e->emp_id),
            'email' => $e->email ?? null,
            'department' => $e->department ?? null,
        ];
    }

    /**
     * Team leads: the managers of each active assignee's department in the assignee's branch. A ticket
     * with no assignee uses the department it was routed to, or its own department, in the ticket's branch.
     *
     * @return int[]
     */
    public function teamLeadIds(object $ticket): array
    {
        // Team leads of the assignees' departments in the ticket's branch, so an Isabela ticket
        // never escalates to a Makati team lead even when a Makati employee works it.
        $ids = collect($this->sla->resolveAssigneeDepartmentManagers($ticket, $this->sla->ticketBranchId($ticket)))
            ->map(fn ($m) => (int) ($m->emp_id ?? 0))
            ->filter()
            ->unique()
            ->values()
            ->all();
        if (!empty($ids)) {
            return $ids;
        }

        $departmentId = (int) ($ticket->assigned_department_id ?? 0) ?: (int) ($ticket->department_id ?? 0);
        $departmentName = $departmentId > 0
            ? trim((string) DB::table('departments')->where('id', $departmentId)->value('name'))
            : '';

        // An incoming ticket with no assignee and no department has no single department to pick a
        // lead from, so it goes to the team leads of the branch who work tickets (ticketing employees).
        $leads = $departmentName === ''
            ? $this->teamLeadsForDepartment($ticket, null)
            : $this->teamLeadsForDepartment($ticket, $departmentName);

        return $leads
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * Active team leads (managers) in the ticket's branch: of one department, or, when no department
     * name is given, of every department but only those flagged as ticketing employees.
     */
    private function teamLeadsForDepartment(object $ticket, ?string $departmentName): \Illuminate\Support\Collection
    {
        // Team leads on approved leave today are left out, so this fallback never brings them back in.
        return app(ActiveLeaveLookup::class)->excludeOnLeave($this->inBranch(DB::table('employees'), $this->sla->ticketBranchId($ticket)))
            ->where('is_active', 1)
            ->when($departmentName !== null, fn ($q) => $q->whereRaw('LOWER(TRIM(COALESCE(department, ""))) = ?', [strtolower(trim($departmentName))]))
            ->when($departmentName === null, fn ($q) => \Ticketing\Auth\Access\TicketingAccess::onlyTicketingEmployees($q))
            ->whereNotIn(DB::raw('LOWER(TRIM(COALESCE(role, "")))'), self::ADMIN_ROLES)
            ->where(function ($q) {
                $q->whereRaw('LOWER(TRIM(COALESCE(position_level, ""))) = ?', ['manager'])
                    ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%']);
            })
            ->orderBy('emp_id')
            ->get();
    }

    /**
     * Active branch admins of the ticket's branch. Empty when the branch has none: there is no
     * fallback, so the escalation stays with the team lead.
     *
     * Branch admins on approved leave today are left out, so a branch whose admins are all away
     * behaves exactly like a branch with no branch admin. $includeOnLeave keeps them, for notices
     * they should read on return (customer feedback).
     *
     * @return int[]
     */
    public function branchAdminIds(object $ticket, bool $includeOnLeave = false): array
    {
        return $this->branchAdminIdsForBranch($this->sla->ticketBranchId($ticket), $includeOnLeave);
    }

    /** @return int[] */
    private function branchAdminIdsForBranch(int $branchId, bool $includeOnLeave = false): array
    {
        $query = $this->inBranch(DB::table('employees'), $branchId);
        if (!$includeOnLeave) {
            $query = app(ActiveLeaveLookup::class)->excludeOnLeave($query);
        }

        return $query
            ->where('is_active', 1)
            ->whereRaw('LOWER(TRIM(COALESCE(role, ""))) = ?', ['admin'])
            ->orderBy('emp_id')
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * The tickets (among those given) whose branch has no active branch admin. Each branch is
     * checked once.
     *
     * @param  int[]  $ticketIds
     * @return int[]
     */
    public function ticketIdsWithoutBranchAdmin(array $ticketIds): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if (empty($ticketIds)) {
            return [];
        }

        $hasAdmin = [];
        $without = [];
        foreach (DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->get() as $ticket) {
            $branchId = $this->sla->ticketBranchId($ticket);
            $hasAdmin[$branchId] ??= !empty($this->branchAdminIdsForBranch($branchId));
            if (!$hasAdmin[$branchId]) {
                $without[] = (int) $ticket->ticket_ID;
            }
        }

        return $without;
    }

    /**
     * A branch admin as the chain picks them for branchAdminIds(): an active employee with role admin.
     */
    public function isBranchAdmin(?object $employee): bool
    {
        return $employee
            && (int) ($employee->is_active ?? 0) === 1
            && strtolower(trim((string) ($employee->role ?? ''))) === 'admin';
    }

    /**
     * A team lead as the chain picks them: an active manager (position level Manager, or a role
     * naming a manager) who is not an admin.
     */
    private function isTeamLeadEmployee(?object $employee): bool
    {
        if (!$employee || !(int) ($employee->is_active ?? 0)) {
            return false;
        }
        $role = strtolower(trim((string) ($employee->role ?? '')));
        if (in_array($role, self::ADMIN_ROLES, true)) {
            return false;
        }

        return strtolower(trim((string) ($employee->position_level ?? ''))) === 'manager'
            || str_contains($role, 'manager');
    }

    /**
     * Whether this team lead may pass the ticket on to the branch admin: the ticket is Escalated, it was
     * escalated to them at team lead level, and the branch admin does not hold it now. A ticket the
     * branch admin returned may be escalated to them again.
     */
    public function canEscalateToBranchAdmin(object $ticket, int $empId): bool
    {
        if ($empId <= 0) {
            return false;
        }

        $ticketId = (int) $ticket->ticket_ID;
        if (in_array($ticketId, $this->participants->ticketIdsWithBranchAdmin([$ticketId]), true)) {
            return false;
        }

        // A team lead working the ticket themself has no one between them and the branch admin.
        if (!$this->isEscalated($ticket)) {
            return $this->worksTicketAsTeamLead($ticket, $empId);
        }

        if (in_array($empId, $this->participants->teamLeadIdsFor($ticketId), true)) {
            return true;
        }

        return $this->managesWorkingDepartment($ticket, $empId);
    }

    /**
     * Whether this team lead supervises the ticket and may close, hold or resume it: a team lead
     * of the department working it (or one it was escalated to), on a ticket that is escalated or
     * has an open SLA breach, while the branch admin does not hold it. A ticket the team lead works
     * themself is not supervised: it ends with proof that Customer Service evaluates.
     */
    public function supervisesAsTeamLead(object $ticket, int $empId): bool
    {
        if ($empId <= 0) {
            return false;
        }
        $ticket = $this->withStatusName($ticket);
        if (in_array(strtolower(trim((string) ($ticket->status_name ?? ''))), ['resolved', 'closed', 'cancelled', 'discarded'], true)) {
            return false;
        }
        if ($this->holdsAssignment($ticket, $empId)) {
            return false;
        }

        $ticketId = (int) $ticket->ticket_ID;
        $inScope = in_array($empId, $this->participants->teamLeadIdsFor($ticketId), true)
            || $this->managesWorkingDepartment($ticket, $empId);
        if (!$inScope) {
            return false;
        }
        if (in_array($ticketId, $this->participants->ticketIdsWithBranchAdmin([$ticketId]), true)) {
            return false;
        }

        return $this->isEscalated($ticket)
            || app(\Ticketing\Reporting\SlaOutcomeService::class)->isOpenBreach($ticket);
    }

    /**
     * Whether this team lead put the ticket on hold (its latest hold) and still manages the
     * department working it, so they may resume it. A held ticket is neither escalated nor
     * breaching (its SLA is paused), so supervision alone would leave it stuck.
     */
    public function heldByTeamLead(object $ticket, int $empId): bool
    {
        if ($empId <= 0 || (int) ($ticket->ticket_status_ID ?? 0) !== TicketStateMachine::STATUS_ID_ON_HOLD) {
            return false;
        }
        // While the branch admin holds the ticket, the team lead only watches it.
        if (in_array((int) $ticket->ticket_ID, $this->participants->ticketIdsWithBranchAdmin([(int) $ticket->ticket_ID]), true)) {
            return false;
        }

        $lastHoldBy = DB::table('ticket_audit_logs')
            ->where('ticket_ID', (int) $ticket->ticket_ID)
            ->where('action_type', 'hold')
            ->orderByDesc('created_at')
            ->orderByDesc('log_ID')
            ->value('action_by_ID');

        return (int) $lastHoldBy === $empId && $this->managesWorkingDepartment($ticket, $empId);
    }

    /** Whether the employee is on the ticket: its assigned_to, or an open assignment row. */
    private function holdsAssignment(object $ticket, int $empId): bool
    {
        if ((int) ($ticket->assigned_to ?? 0) === $empId) {
            return true;
        }

        return DB::table('ticket_assignments')
            ->where('ticket_ID', (int) $ticket->ticket_ID)
            ->where('employee_ID', $empId)
            ->whereIn('assignment_status', ['assigned', 'accepted'])
            ->exists();
    }

    /** The ticket with status_name, loading it when the caller passed a bare tickets row. */
    private function withStatusName(object $ticket): object
    {
        if (isset($ticket->status_name)) {
            return $ticket;
        }

        return DB::table('tickets as t')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->where('t.ticket_ID', (int) $ticket->ticket_ID)
            ->select('t.*', 'ts.status_name')
            ->first() ?? $ticket;
    }

    /**
     * Whether this team lead accepted the ticket and is working it themself: In Progress, owned by an
     * employee (not CS), with the team lead as the assignee or an accepted assignment.
     */
    public function worksTicketAsTeamLead(object $ticket, int $empId): bool
    {
        if ($empId <= 0
            || (int) ($ticket->ticket_status_ID ?? 0) !== TicketStateMachine::STATUS_ID_IN_PROGRESS
            || ($ticket->in_progress_owner ?? null) === TicketStateMachine::OWNER_CS) {
            return false;
        }

        $employee = DB::table('employees')->where('emp_id', $empId)->first(['emp_id', 'department', 'branch_id', 'position_level', 'role', 'is_active']);
        if (!$this->isTeamLeadEmployee($employee)) {
            return false;
        }

        if ((int) ($ticket->assigned_to ?? 0) === $empId) {
            return true;
        }

        return DB::table('ticket_assignments')
            ->where('ticket_ID', (int) $ticket->ticket_ID)
            ->where('employee_ID', $empId)
            ->where('assignment_status', 'accepted')
            ->exists();
    }

    /**
     * Adds the viewer's escalation flags to ticket rows (each with ticket_ID and status), the same
     * flags the manager ticket list carries: escalated_to_me, can_escalate_to_branch_admin and
     * escalated_to_branch_admin. Rows from a cache shared by every viewer get them here, after the
     * cache read. Only managers match by department; anyone else only by being named in a record.
     *
     * @param  array<int, array<string, mixed>>  $rows
     * @return array<int, array<string, mixed>>
     */
    public function annotateRowsForViewer(array $rows, ?object $viewer): array
    {
        $ticketIds = array_values(array_filter(array_map(fn ($r) => (int) ($r['ticket_ID'] ?? 0), $rows)));
        $empId = (int) ($viewer->emp_id ?? 0);

        $managerIds = [];
        $withBranchAdmin = [];
        $mine = [];
        if ($empId > 0 && !empty($ticketIds)) {
            $managerIds = $this->participants->managerIdsFor($ticketIds);
            $withBranchAdmin = $this->participants->ticketIdsWithBranchAdmin($ticketIds);
            $employee = DB::table('employees')->where('emp_id', $empId)->first(['emp_id', 'department', 'branch_id', 'position_level', 'role', 'is_active']);
            if ($this->isTeamLeadEmployee($employee)) {
                $mine = $this->participants->ticketIdsForManager($empId, $employee->department, (int) ($employee->branch_id ?? 0) ?: 1);
            }
        }

        $rows = array_map(function ($row) use ($empId, $managerIds, $withBranchAdmin, $mine) {
            $ticketId = (int) ($row['ticket_ID'] ?? 0);
            $toMe = $empId > 0 && (in_array($empId, $managerIds[$ticketId] ?? [], true) || in_array($ticketId, $mine, true));
            $atAdmin = in_array($ticketId, $withBranchAdmin, true);
            $isEscalated = strcasecmp(trim((string) ($row['status'] ?? '')), 'Escalated') === 0;

            $row['escalated_to_me'] = $toMe;
            $row['can_escalate_to_branch_admin'] = $isEscalated && $toMe && !$atAdmin;
            $row['escalated_to_branch_admin'] = $atAdmin;

            return $row;
        }, $rows);

        return $this->markNoBranchAdmin($rows);
    }

    /**
     * Sets no_branch_admin on every row. Rows the viewer could escalate, but whose branch has no
     * branch admin, keep the escalation with the team lead: can_escalate_to_branch_admin turns
     * false and no_branch_admin true.
     *
     * @param  array<int, array<string, mixed>>  $rows  each with ticket_ID and can_escalate_to_branch_admin
     * @return array<int, array<string, mixed>>
     */
    public function markNoBranchAdmin(array $rows): array
    {
        $candidates = array_map(
            fn ($r) => (int) ($r['ticket_ID'] ?? 0),
            array_filter($rows, fn ($r) => !empty($r['can_escalate_to_branch_admin']))
        );
        $without = $this->ticketIdsWithoutBranchAdmin($candidates);

        return array_map(function ($row) use ($without) {
            $none = in_array((int) ($row['ticket_ID'] ?? 0), $without, true);
            $row['no_branch_admin'] = $none;
            if ($none) {
                $row['can_escalate_to_branch_admin'] = false;
            }

            return $row;
        }, $rows);
    }

    /**
     * Whether this employee is an active team lead of a department currently working the ticket
     * in their branch (via an open assignment or assigned_to), or named in an escalation record.
     */
    public function managesWorkingDepartment(object $ticket, int $empId): bool
    {
        $employee = DB::table('employees')->where('emp_id', $empId)->first(['emp_id', 'department', 'branch_id', 'position_level', 'role', 'is_active']);
        // Only a team lead matches by department; a colleague in the same department never does.
        if (!$this->isTeamLeadEmployee($employee)) {
            return false;
        }
        $branchId = (int) ($employee->branch_id ?? 0) ?: 1;
        $ticketId = (int) $ticket->ticket_ID;

        if (in_array($ticketId, $this->participants->ticketIdsForManager($empId, $employee->department, $branchId), true)) {
            return true;
        }

        $dept = strtolower(trim((string) ($employee->department ?? '')));
        if ($dept === '') {
            return false;
        }
        $ticketWithBranch = property_exists($ticket, 'branch_id')
            ? $ticket
            : (DB::table('tickets')->where('ticket_ID', $ticketId)->first(['ticket_ID', 'branch_id', 'assigned_to']) ?? $ticket);
        if ($this->sla->ticketBranchId($ticketWithBranch) !== $branchId) {
            return false;
        }

        $hasOpenDeptAssignee = $this->inBranch(
            DB::table('ticket_assignments as ta')
                ->join('employees as ae', 'ae.emp_id', '=', 'ta.employee_ID')
                ->where('ta.ticket_ID', $ticketId)
                ->whereNull('ta.completed_at')
                ->whereRaw('LOWER(TRIM(COALESCE(ae.department, ""))) = ?', [$dept]),
            $branchId,
            'ae.'
        )->exists();
        if ($hasOpenDeptAssignee) {
            return true;
        }

        $assignedTo = (int) ($ticketWithBranch->assigned_to ?? $ticket->assigned_to ?? 0);

        return $assignedTo > 0 && $this->inBranch(
            DB::table('employees')
                ->where('emp_id', $assignedTo)
                ->whereRaw('LOWER(TRIM(COALESCE(department, ""))) = ?', [$dept]),
            $branchId
        )->exists();
    }

    /**
     * POST /tickets/{id}/escalate-to-branch-admin: the team lead passes the escalation up.
     *
     * @return array{status: int, data: array}
     */
    public function escalateToBranchAdmin(int $ticketId, object $actor, string $reason): array
    {
        $ticket = DB::table('tickets as t')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->where('t.ticket_ID', $ticketId)
            ->select('t.*', 'ts.status_name')
            ->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found.']];
        }

        $actorId = (int) ($actor->emp_id ?? 0);
        if (!$this->canEscalateToBranchAdmin($ticket, $actorId)) {
            return ['status' => 403, 'data' => [
                'message' => 'Only the team lead this ticket was escalated to, or a team lead working it themself, can escalate it to the branch admin, while the branch admin does not already hold it.',
                'code' => 'CANNOT_ESCALATE_TO_BRANCH_ADMIN',
            ]];
        }

        // A ticket the team lead works themself is In Progress: it becomes Escalated first (checked
        // against the Transition Matrix), because the branch admin only holds Escalated tickets.
        if (!$this->isEscalated($ticket)) {
            if (empty($this->branchAdminIds($ticket))) {
                return ['status' => 422, 'data' => [
                    'message' => 'This branch has no branch admin, so the escalation stays with the team lead.',
                    'code' => 'NO_BRANCH_ADMIN',
                ]];
            }
            try {
                $result = app(TicketStateMachine::class)->applyTransition($ticketId, TicketStateMachine::STATE_ESCALATED, ['reason' => $reason], $actor);
            } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
                return ['status' => 422, 'data' => ['message' => $e->getMessage(), 'code' => 'INVALID_TICKET_TRANSITION']];
            }
            if ((int) ($result['status'] ?? 500) >= 300) {
                return $result;
            }
            DB::table('tickets')->where('ticket_ID', $ticketId)->update(['escalation_reason' => $reason]);
            $ticket = DB::table('tickets as t')
                ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
                ->where('t.ticket_ID', $ticketId)
                ->select('t.*', 'ts.status_name')
                ->first();
        }

        $leadName = trim(($actor->first_name ?? '') . ' ' . ($actor->last_name ?? '')) ?: 'The team lead';

        return $this->stepUpToBranchAdmin($ticket, $actorId, 'employee', $reason, null, $leadName);
    }

    /**
     * Move an escalation up to the branch admin: shared by the team lead's button and the automatic
     * step up. Inside one transaction it records the branch admin level and ends the countdown
     * (stepped_up for the scheduler, which passes its timer; stopped as a manual escalation for the
     * team lead). Notifications, broadcast and cache clearing run after the commit.
     *
     * @param  array{timer_id: int, reason: string}|null  $timer  the scheduler's claimed timer
     * @return array{status: int, data: array}
     */
    public function stepUpToBranchAdmin(object $ticket, int $actorId, string $actorType, string $reason, ?array $timer = null, ?string $actorName = null): array
    {
        $ticketId = (int) $ticket->ticket_ID;
        $adminIds = $this->branchAdminIds($ticket);
        if (empty($adminIds)) {
            return ['status' => 422, 'data' => [
                'message' => 'This branch has no branch admin, so the escalation stays with the team lead.',
                'code' => 'NO_BRANCH_ADMIN',
            ]];
        }

        $stepUp = app(EscalationStepUpService::class);
        $claimed = DB::transaction(function () use ($ticketId, $adminIds, $actorId, $actorType, $reason, $timer, $stepUp) {
            if ($timer !== null) {
                $now = now();
                $affected = DB::table(EscalationStepUpService::TABLE)
                    ->where('id', $timer['timer_id'])
                    ->where('state', EscalationStepUpService::STATE_RUNNING)
                    ->update([
                        'state' => EscalationStepUpService::STATE_STEPPED_UP,
                        'open_ticket_id' => null,
                        'stepped_up_at' => $now,
                        'step_up_reason' => $timer['reason'],
                        'updated_at' => $now,
                    ]);
                // Another scheduler run, or a team lead, got there first.
                if ($affected !== 1) {
                    return false;
                }
            } else {
                // The countdown is secondary here: a failure to end it never blocks the escalation,
                // and the scheduler's recheck ends it once the ticket is at branch admin level.
                try {
                    $stepUp->stop($ticketId, EscalationStepUpService::STOP_MANUAL_ESCALATION, $actorId);
                } catch (\Throwable $e) {
                    Log::warning("Failed to end the escalation countdown of ticket #{$ticketId}: " . $e->getMessage());
                }
            }

            $this->participants->record($ticketId, $adminIds, $actorId, $actorType, $reason, self::LEVEL_BRANCH_ADMIN);

            return true;
        });
        if (!$claimed) {
            return ['status' => 409, 'data' => [
                'message' => 'This escalation already moved on.',
                'code' => 'ESCALATION_ALREADY_MOVED',
            ]];
        }

        $automatic = $timer !== null;
        $ref = TicketNumberGeneratorService::refFor($ticketId, $ticket->ticket_number ?? null);
        $title = "Urgent: Ticket Escalated - {$ref}";
        $message = $automatic
            ? "Ticket {$ref}: \"{$ticket->title}\" was escalated to you automatically. Reason: \"{$reason}\"."
            : ($actorName ?: 'The team lead') . " escalated Ticket {$ref}: \"{$ticket->title}\" to you. Reason: \"{$reason}\".";
        $type = $automatic ? EscalationStepUpService::NOTIFY_STEPPED_UP : 'ticket_escalated';
        $category = (string) (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '');
        $priority = (string) (DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '');

        foreach ($adminIds as $adminId) {
            try {
                $this->notifications->notifyRecipient($adminId, 'employee', $title, $message, $ticketId, [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ref,
                    'type' => $type,
                    'escalation_level' => self::LEVEL_BRANCH_ADMIN,
                    'escalation_reason' => $reason,
                    'is_manager_alert' => true,
                    // Opens the ticket on the branch admin's Escalations page.
                    'link' => "/admin/escalations?ticket={$ticketId}",
                ], $automatic ? 'escalation_delegation' : 'ticket_escalated');
                $this->notifications->sendTicketEmail($adminId, $title, $message, $ticketId, (string) $ticket->title, $category, $priority, $type, [
                    'escalation_reason' => $reason,
                ]);
            } catch (\Throwable $e) {
                Log::warning("Failed to notify branch admin {$adminId} of escalated ticket #{$ticketId}: " . $e->getMessage());
            }
        }

        // Clear before broadcasting: clients refetch as soon as the event arrives.
        $this->cache->clearTicketCaches();

        try {
            $this->notifications->broadcastTicketChange('escalated', $ticketId, [
                'ticket_id' => $ticketId,
                'status' => 'Escalated',
                'status_id' => 5,
                'escalation_level' => self::LEVEL_BRANCH_ADMIN,
                'manager_ids' => $adminIds,
                'escalation_reason' => $reason,
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to broadcast branch admin escalation for ticket #{$ticketId}: " . $e->getMessage());
        }

        return ['status' => 200, 'data' => [
            'message' => 'Ticket escalated to the branch admin.',
            'branch_admin_ids' => $adminIds,
        ]];
    }

    private function isEscalated(object $ticket): bool
    {
        $status = $ticket->status_name
            ?? DB::table('ticket_statuses')->where('ticket_status_ID', $ticket->ticket_status_ID ?? 0)->value('status_name');

        return strcasecmp(trim((string) $status), 'Escalated') === 0;
    }

    /** Limit an employees query to one branch; the main branch (id 1) also covers employees with no branch. */
    private function inBranch($query, int $branchId, string $prefix = '')
    {
        $col = $prefix . 'branch_id';

        return $query->where(function ($q) use ($branchId, $col) {
            $q->where($col, $branchId);
            if ($branchId === 1) {
                $q->orWhereNull($col)->orWhere($col, 0);
            }
        });
    }
}
