<?php

namespace App\Services;

use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Ticketing\Reporting\SlaOutcomeService;

/**
 * The branch admin's side of the escalation chain, its last level. The branch admin sees the
 * escalations of their own branch and acts on the ones they hold: reassign (employee-service),
 * resolve or close (the usual endpoints), or send it back down to the team lead or to CS.
 *
 * A ticket is held by the branch admin while it is Escalated, reached branch admin level, and was
 * not returned since. Everything else that reached the branch admin is listed as handled.
 */
class BranchAdminEscalationService
{
    public const TAB_OPEN = 'open';
    public const TAB_HANDLED = 'handled';
    public const TARGET_TEAM_LEAD = 'team_lead';
    public const TARGET_CS = 'cs';

    private const HANDLED_LIMIT = 100;

    public function __construct(
        protected EscalationParticipants $participants,
        protected EscalationChain $chain,
        protected SLAService $sla,
        protected SlaOutcomeService $slaOutcomes,
        protected TicketStateMachine $stateMachine,
        protected TicketNotificationService $notifications,
        protected TicketCacheService $cache,
    ) {}

    /**
     * The signed in user's employee row when they are a branch admin, else null.
     */
    public function branchAdmin(?object $user): ?object
    {
        $empId = (int) ($user->emp_id ?? 0);
        if ($empId <= 0) {
            return null;
        }
        $employee = DB::table('employees')->where('emp_id', $empId)->first();

        return $this->chain->isBranchAdmin($employee) ? $employee : null;
    }

    private function adminBranchId(object $admin): int
    {
        return (int) ($admin->branch_id ?? 0) ?: 1;
    }

    /**
     * GET /admin/escalations: open (held now) or handled escalations of the admin's branch.
     */
    public function queue(object $admin, string $tab): array
    {
        $branchId = $this->adminBranchId($admin);
        $now = now();

        $ticketIds = DB::table('ticket_audit_logs')
            ->where('action_type', EscalationParticipants::EVENT)
            ->whereRaw("JSON_UNQUOTE(JSON_EXTRACT(details, '$.level')) = ?", [EscalationChain::LEVEL_BRANCH_ADMIN])
            ->distinct()
            ->pluck('ticket_ID')
            ->map(fn ($id) => (int) $id)
            ->all();

        $rows = empty($ticketIds) ? collect() : DB::table('tickets as t')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->leftJoin('problem_categories as pc', 'pc.problem_category_ID', '=', 't.problem_category_ID')
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->leftJoin('employees as req', 'req.emp_id', '=', 't.requested_by')
            ->whereIn('t.ticket_ID', $ticketIds)
            ->select(
                't.*',
                'ts.status_name',
                'tp.priority_name',
                'tp.color_code as priority_color',
                'pc.category_name',
                'c.client_name',
                'c.email as client_email',
                DB::raw("TRIM(CONCAT(COALESCE(req.first_name, ''), ' ', COALESCE(req.last_name, ''))) as requester_employee_name"),
                'req.email as requester_employee_email'
            )
            ->orderByDesc('t.updated_at')
            ->get()
            // Only the admin's own branch, never another branch's escalations.
            ->filter(fn ($t) => $this->sla->ticketBranchId($t) === $branchId)
            ->values();

        $ids = $rows->pluck('ticket_ID')->map(fn ($id) => (int) $id)->all();
        $held = array_flip($this->participants->ticketIdsWithBranchAdmin($ids));
        $isOpen = fn ($t) => isset($held[(int) $t->ticket_ID])
            && (int) $t->ticket_status_ID === TicketStateMachine::STATUS_ID_ESCALATED;

        $openCount = $rows->filter($isOpen)->count();
        $selected = $tab === self::TAB_HANDLED
            ? $rows->reject($isOpen)->take(self::HANDLED_LIMIT)->values()
            : $rows->filter($isOpen)->values();

        $selectedIds = $selected->pluck('ticket_ID')->map(fn ($id) => (int) $id)->all();
        $history = $this->escalationHistory($selectedIds);
        $assignees = $this->assignees($selectedIds);
        $returns = $this->participants->latestReturns($selectedIds);
        $names = $this->employeeNames(array_merge(
            ...array_map(fn ($h) => array_merge($h['team_lead_ids'], [$h['escalated_by_id'], $h['cs_id']]), array_values($history)),
            ...array_map(fn ($r) => $r['to_ids'], array_values($returns))
        ));

        $tickets = $selected->map(function ($t) use ($now, $isOpen, $history, $assignees, $returns, $names) {
            $id = (int) $t->ticket_ID;
            $h = $history[$id] ?? null;
            $open = $isOpen($t);
            $return = $returns[$id] ?? null;
            $isInternal = (bool) $t->is_internal;
            $requester = $isInternal
                ? (($t->requester_employee_name ?? '') !== '' ? $t->requester_employee_name : 'Internal Requester')
                : ($t->client_name ?: 'Unknown Customer');
            $teamLeads = array_map(fn ($lid) => ['id' => $lid, 'name' => $names[$lid] ?? "Employee #{$lid}"], $h['team_lead_ids'] ?? []);
            $automatic = ($h['escalated_by_type'] ?? '') === 'system';

            return [
                'ticket_ID' => $id,
                'id' => TicketNumberGeneratorService::refFor($id, $t->ticket_number ?? null),
                'title' => $t->title,
                'description' => $t->description,
                'status' => $t->status_name,
                'ticket_status_ID' => (int) $t->ticket_status_ID,
                'priority' => $t->priority_name,
                'priority_color' => $t->priority_color ?? null,
                'priority_ID' => $t->priority_ID ? (int) $t->priority_ID : null,
                'category' => $t->category_name,
                'problem_category_ID' => $t->problem_category_ID !== null ? (int) $t->problem_category_ID : null,
                'customer' => $requester,
                'customer_email' => $isInternal ? ($t->requester_employee_email ?: null) : ($t->client_email ?: null),
                'is_internal' => $isInternal,
                'assigned_to' => $t->assigned_to ? (int) $t->assigned_to : null,
                'assignees' => $assignees[$id] ?? [],
                'departments' => array_values(array_unique(array_filter(array_map(fn ($a) => $a['department'], $assignees[$id] ?? [])))),
                'resolution_due_at' => $t->resolution_due_at ? Carbon::parse($t->resolution_due_at)->toIso8601String() : null,
                'is_breached' => $this->slaOutcomes->isOpenBreach($t, $now),
                'sla_status' => $t->sla_status,
                'escalated_at' => $h['escalated_at'] ?? null,
                'escalation_reason' => $h['reason'] ?? $t->escalation_reason,
                'escalated_automatically' => $automatic,
                'escalated_by' => $automatic ? 'Automatic' : ($names[$h['escalated_by_id'] ?? 0] ?? 'Team Lead'),
                'team_leads' => $teamLeads,
                'escalated_by_cs' => !empty($h['cs_id']) ? ['id' => $h['cs_id'], 'name' => $names[$h['cs_id']] ?? "Employee #{$h['cs_id']}"] : null,
                'returned' => $return ? [
                    'target' => $return['target'],
                    'note' => $return['note'],
                    'at' => $return['at'],
                    'to' => array_map(fn ($rid) => $names[$rid] ?? "Employee #{$rid}", $return['to_ids']),
                ] : null,
                'is_open' => $open,
                'can_act' => $open,
                'can_return_to_team_lead' => $open && !empty($this->activeIds($h['team_lead_ids'] ?? [])),
                'can_return_to_cs' => $open,
                'created_at' => $t->created_at ? Carbon::parse($t->created_at)->toIso8601String() : null,
                'updated_at' => $t->updated_at ? Carbon::parse($t->updated_at)->toIso8601String() : null,
            ];
        })->values()->all();

        return [
            'branch_id' => $this->adminBranchId($admin),
            'tab' => $tab,
            'open_count' => $openCount,
            'tickets' => $tickets,
            'server_time' => $now->toIso8601String(),
        ];
    }

    /**
     * POST /tickets/{id}/admin/return: the branch admin sends an escalation they hold back to the
     * team lead (it stays Escalated with them) or to CS (it leaves Escalated, In Progress with CS).
     *
     * @return array{status: int, data: array}
     */
    public function returnTicket(int $ticketId, object $admin, string $target, string $note): array
    {
        $ticket = DB::table('tickets as t')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->where('t.ticket_ID', $ticketId)
            ->select('t.*', 'ts.status_name')
            ->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found.']];
        }
        if ($this->sla->ticketBranchId($ticket) !== $this->adminBranchId($admin)) {
            return ['status' => 403, 'data' => [
                'message' => 'This ticket belongs to another branch.',
                'code' => 'OUTSIDE_BRANCH',
            ]];
        }
        if (!$this->holds($ticket)) {
            return ['status' => 409, 'data' => [
                'message' => 'This escalation is no longer with the branch admin.',
                'code' => 'NOT_WITH_BRANCH_ADMIN',
            ]];
        }

        $adminId = (int) $admin->emp_id;
        $adminName = trim(($admin->first_name ?? '') . ' ' . ($admin->last_name ?? '')) ?: 'The branch admin';
        $history = $this->escalationHistory([$ticketId])[$ticketId] ?? null;

        if ($target === self::TARGET_TEAM_LEAD) {
            $toIds = $this->activeIds($history['team_lead_ids'] ?? []);
            if (empty($toIds)) {
                // The leads it went through are gone: the current leads of the working department.
                $toIds = $this->activeIds($this->chain->teamLeadIds($ticket));
            }
            if (empty($toIds)) {
                return ['status' => 422, 'data' => [
                    'message' => 'No active team lead to return this ticket to. Return it to CS instead.',
                    'code' => 'NO_TEAM_LEAD',
                ]];
            }
            $message = "{$adminName} (Branch Admin) returned the escalation to the team lead. Note: {$note}";
            DB::transaction(fn () => $this->participants->recordReturn($ticketId, $adminId, $target, $toIds, $note, $message));
        } else {
            $toIds = $this->activeIds(!empty($history['cs_id']) ? [$history['cs_id']] : []);
            $actor = \App\Models\Employee::where('emp_id', $adminId)->first() ?? $admin;
            try {
                $result = $this->stateMachine->applyTransition($ticketId, TicketStateMachine::STATE_IN_PROGRESS_CS, ['reason' => $note], $actor);
            } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
                return ['status' => 422, 'data' => ['message' => $e->getMessage(), 'code' => 'INVALID_TICKET_TRANSITION']];
            }
            if ((int) ($result['status'] ?? 500) >= 300) {
                return $result;
            }
            $message = "{$adminName} (Branch Admin) returned the ticket to Customer Service. Note: {$note}";
            $this->participants->recordReturn($ticketId, $adminId, $target, $toIds, $note, $message);
            try {
                app(EscalationStepUpService::class)->onStatusChanged($ticketId, TicketStateMachine::STATUS_ID_ESCALATED, TicketStateMachine::STATUS_ID_IN_PROGRESS, $adminId);
            } catch (\Throwable $e) {
                Log::warning("Failed to update the escalation countdown of ticket #{$ticketId}: " . $e->getMessage());
            }
        }

        $this->notifyReturn($ticket, $toIds, $target, $adminName, $note);

        // Clear before broadcasting: clients refetch as soon as the event arrives.
        $this->cache->clearTicketCaches();

        try {
            $this->notifications->broadcastTicketChange('escalation_returned', $ticketId, [
                'ticket_id' => $ticketId,
                'target' => $target,
                'manager_ids' => $toIds,
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to broadcast the returned escalation of ticket #{$ticketId}: " . $e->getMessage());
        }

        return ['status' => 200, 'data' => [
            'message' => $target === self::TARGET_TEAM_LEAD ? 'Returned to the team lead.' : 'Returned to Customer Service.',
            'target' => $target,
            'notified_ids' => $toIds,
        ]];
    }

    /** Whether the branch admin holds this ticket now. */
    private function holds(object $ticket): bool
    {
        $id = (int) $ticket->ticket_ID;

        return (int) $ticket->ticket_status_ID === TicketStateMachine::STATUS_ID_ESCALATED
            && in_array($id, $this->participants->ticketIdsWithBranchAdmin([$id]), true);
    }

    /**
     * @param  int[]  $toIds
     */
    private function notifyReturn(object $ticket, array $toIds, string $target, string $adminName, string $note): void
    {
        $ticketId = (int) $ticket->ticket_ID;
        $ref = TicketNumberGeneratorService::refFor($ticketId, $ticket->ticket_number ?? null);
        $title = "Ticket {$ref} returned by the Branch Admin";
        $message = $target === self::TARGET_TEAM_LEAD
            ? "{$adminName} returned the escalation of Ticket {$ref}: \"{$ticket->title}\" to you. Note: \"{$note}\"."
            : "{$adminName} returned Ticket {$ref}: \"{$ticket->title}\" to Customer Service. Note: \"{$note}\".";
        $category = (string) (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '');
        $priority = (string) (DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '');

        foreach ($toIds as $id) {
            try {
                $this->notifications->notifyRecipient($id, 'employee', $title, $message, $ticketId, [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ref,
                    'type' => EscalationParticipants::RETURN_EVENT,
                    'return_target' => $target,
                    'return_note' => $note,
                    'is_manager_alert' => $target === self::TARGET_TEAM_LEAD,
                ], 'ticket_escalated');
                $this->notifications->sendTicketEmail($id, $title, $message, $ticketId, (string) $ticket->title, $category, $priority, EscalationParticipants::RETURN_EVENT);
            } catch (\Throwable $e) {
                Log::warning("Failed to notify employee {$id} of the returned escalation of ticket #{$ticketId}: " . $e->getMessage());
            }
        }
    }

    /**
     * Per ticket, from its escalation records in one query: the team leads it went through, the CS
     * who first escalated it, and the latest branch admin escalation (when, by whom, why).
     *
     * @param  int[]  $ticketIds
     * @return array<int, array{team_lead_ids: int[], cs_id: ?int, escalated_by_id: ?int, escalated_by_type: ?string, escalated_at: ?string, reason: ?string}>
     */
    private function escalationHistory(array $ticketIds): array
    {
        if (empty($ticketIds)) {
            return [];
        }

        $out = [];
        DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $ticketIds)
            ->where('action_type', EscalationParticipants::EVENT)
            ->orderBy('log_ID')
            ->get(['ticket_ID', 'action_by_ID', 'actor_type', 'details', 'created_at'])
            ->each(function ($row) use (&$out) {
                $id = (int) $row->ticket_ID;
                $details = json_decode((string) $row->details, true) ?: [];
                $h = $out[$id] ?? ['team_lead_ids' => [], 'cs_id' => null, 'escalated_by_id' => null, 'escalated_by_type' => null, 'escalated_at' => null, 'reason' => null];
                $level = $details['level'] ?? null;
                $isSystem = strcasecmp((string) $row->actor_type, 'system') === 0;

                // The first escalation by a person is the CS escalation.
                if ($h['cs_id'] === null && !$isSystem && (int) $row->action_by_ID > 0 && $level !== EscalationChain::LEVEL_BRANCH_ADMIN) {
                    $h['cs_id'] = (int) $row->action_by_ID;
                }
                if ($level === EscalationChain::LEVEL_BRANCH_ADMIN) {
                    // CS escalating straight to the branch admin is still the CS escalation.
                    if ($h['cs_id'] === null && !$isSystem && empty($h['team_lead_ids']) && (int) $row->action_by_ID > 0) {
                        $h['cs_id'] = (int) $row->action_by_ID;
                    }
                    $h['escalated_by_id'] = (int) $row->action_by_ID ?: null;
                    $h['escalated_by_type'] = $isSystem ? 'system' : 'employee';
                    $h['escalated_at'] = $row->created_at ? Carbon::parse($row->created_at)->toIso8601String() : null;
                    $h['reason'] = $details['reason'] ?? null;
                } else {
                    $h['team_lead_ids'] = array_values(array_unique(array_merge($h['team_lead_ids'], array_map('intval', (array) ($details['manager_ids'] ?? [])))));
                }
                $out[$id] = $h;
            });

        return $out;
    }

    /**
     * @param  int[]  $ticketIds
     * @return array<int, array<int, array{id: int, name: string, department: ?string}>>
     */
    private function assignees(array $ticketIds): array
    {
        if (empty($ticketIds)) {
            return [];
        }

        $out = [];
        DB::table('ticket_assignments as ta')
            ->join('employees as e', 'e.emp_id', '=', 'ta.employee_ID')
            ->whereIn('ta.ticket_ID', $ticketIds)
            ->whereNull('ta.completed_at')
            ->get(['ta.ticket_ID', 'e.emp_id', 'e.first_name', 'e.last_name', 'e.department'])
            ->each(function ($a) use (&$out) {
                $name = trim(($a->first_name ?? '') . ' ' . ($a->last_name ?? ''));
                $out[(int) $a->ticket_ID][(int) $a->emp_id] = [
                    'id' => (int) $a->emp_id,
                    'name' => $name !== '' ? $name : 'Employee #' . $a->emp_id,
                    'department' => $a->department,
                ];
            });

        return array_map('array_values', $out);
    }

    /**
     * @param  array<int, int|null>  $ids
     * @return array<int, string>
     */
    private function employeeNames(array $ids): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if (empty($ids)) {
            return [];
        }

        return DB::table('employees')
            ->whereIn('emp_id', $ids)
            ->get(['emp_id', 'first_name', 'last_name'])
            ->mapWithKeys(fn ($e) => [(int) $e->emp_id => trim(($e->first_name ?? '') . ' ' . ($e->last_name ?? '')) ?: 'Employee #' . $e->emp_id])
            ->all();
    }

    /**
     * @param  int[]  $ids
     * @return int[]
     */
    private function activeIds(array $ids): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if (empty($ids)) {
            return [];
        }

        return DB::table('employees')
            ->whereIn('emp_id', $ids)
            ->where('is_active', 1)
            ->orderBy('emp_id')
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }
}
