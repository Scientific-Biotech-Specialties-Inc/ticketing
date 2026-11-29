<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Who an escalation goes to, one level at a time:
 *
 *   CS escalates     -> the team lead (manager) of the assignee's department, in the ticket's branch
 *   team lead        -> the branch admin of the ticket's branch (manual, by the team lead)
 *
 * When the department has no team lead, CS's escalation goes straight to the branch admin.
 * When the branch has no branch admin, the superadmins receive it, so an escalation always reaches someone.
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
            $leads = collect($this->sla->resolveManagersForEmployees($employeeIds));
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
            // True when the ticket's branch has no branch admin and the superadmins stand in.
            'branch_admin_is_superadmin' => $admins->isNotEmpty()
                && $admins->every(fn ($a) => in_array(strtolower(trim((string) $a->role)), ['superadmin', 'super admin'], true)),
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
        $ids = collect($this->sla->resolveAssigneeDepartmentManagers($ticket))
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
        if ($departmentName === '') {
            return [];
        }

        return $this->teamLeadsForDepartment($ticket, $departmentName)
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * Active team leads (managers) of a department in the ticket's branch.
     */
    private function teamLeadsForDepartment(object $ticket, string $departmentName): \Illuminate\Support\Collection
    {
        return $this->inBranch(DB::table('employees'), $this->sla->ticketBranchId($ticket))
            ->where('is_active', 1)
            ->whereRaw('LOWER(TRIM(COALESCE(department, ""))) = ?', [strtolower(trim($departmentName))])
            ->whereNotIn(DB::raw('LOWER(TRIM(COALESCE(role, "")))'), self::ADMIN_ROLES)
            ->where(function ($q) {
                $q->whereRaw('LOWER(TRIM(COALESCE(position_level, ""))) = ?', ['manager'])
                    ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%']);
            })
            ->orderBy('emp_id')
            ->get();
    }

    /**
     * Branch admins of the ticket's branch; the superadmins when that branch has none.
     *
     * @return int[]
     */
    public function branchAdminIds(object $ticket): array
    {
        $admins = $this->inBranch(DB::table('employees'), $this->sla->ticketBranchId($ticket))
            ->where('is_active', 1)
            ->whereRaw('LOWER(TRIM(COALESCE(role, ""))) = ?', ['admin'])
            ->orderBy('emp_id')
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
        if (!empty($admins)) {
            return $admins;
        }

        // Superadmins are not synced from the auth module, so their rows may read inactive; their
        // in app notifications still reach them by id when they sign in.
        return DB::table('employees')
            ->whereIn(DB::raw('LOWER(TRIM(COALESCE(role, "")))'), ['superadmin', 'super admin'])
            ->orderBy('emp_id')
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * Whether this team lead may pass the ticket on to the branch admin: the ticket is Escalated, it was
     * escalated to them at team lead level, and it has not reached the branch admin yet.
     */
    public function canEscalateToBranchAdmin(object $ticket, int $empId): bool
    {
        if ($empId <= 0 || !$this->isEscalated($ticket)) {
            return false;
        }

        $ticketId = (int) $ticket->ticket_ID;
        if (in_array($ticketId, $this->participants->ticketIdsAtLevel([$ticketId], self::LEVEL_BRANCH_ADMIN), true)) {
            return false;
        }

        if (in_array($empId, $this->participants->teamLeadIdsFor($ticketId), true)) {
            return true;
        }

        return $this->managesWorkingDepartment($ticket, $empId);
    }

    /**
     * Same rule as the manager's ticket list: an Escalated ticket worked by this employee's
     * department in their branch.
     */
    public function managesWorkingDepartment(object $ticket, int $empId): bool
    {
        $employee = DB::table('employees')->where('emp_id', $empId)->first(['emp_id', 'department', 'branch_id']);
        if (!$employee) {
            return false;
        }
        $branchId = (int) ($employee->branch_id ?? 0) ?: 1;

        return in_array((int) $ticket->ticket_ID, $this->participants->ticketIdsForManager($empId, $employee->department, $branchId), true);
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
                'message' => 'Only the team lead this ticket was escalated to can escalate it to the branch admin, once.',
                'code' => 'CANNOT_ESCALATE_TO_BRANCH_ADMIN',
            ]];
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
                'message' => 'No branch admin or superadmin was found to receive this escalation.',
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
                ], $automatic ? 'escalation_delegation' : 'ticket_escalated');
                $this->notifications->sendTicketEmail($adminId, $title, $message, $ticketId, (string) $ticket->title, $category, $priority, $type, [
                    'escalation_reason' => $reason,
                ]);
            } catch (\Throwable $e) {
                Log::warning("Failed to notify branch admin {$adminId} of escalated ticket #{$ticketId}: " . $e->getMessage());
            }
        }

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

        $this->cache->clearTicketCaches();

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
    private function inBranch($query, int $branchId)
    {
        return $query->where(function ($q) use ($branchId) {
            $q->where('branch_id', $branchId);
            if ($branchId === 1) {
                $q->orWhereNull('branch_id')->orWhere('branch_id', 0);
            }
        });
    }
}
