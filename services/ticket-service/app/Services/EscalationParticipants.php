<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;

/**
 * Managers a ticket was escalated to. They may join that ticket's conversation.
 *
 * Each escalation writes one internal `escalated_to_managers` audit row; a manager keeps access
 * to the conversation once escalated to, so the history they joined stays readable.
 * messaging-service asks through GET /internal/tickets/{id}/escalation-managers.
 */
class EscalationParticipants
{
    public const EVENT = 'escalated_to_managers';
    public const RETURN_EVENT = 'escalation_returned';

    /**
     * @param  int[]  $managerIds
     * @param  string|null  $level  EscalationChain level (team_lead or branch_admin); null for SLA breach alerts
     * @return int|null  the audit row id, or null when there was nobody to record
     */
    public function record(int $ticketId, array $managerIds, int $actorId, string $actorType, ?string $reason, ?string $level = null): ?int
    {
        $managerIds = array_values(array_unique(array_filter(array_map('intval', $managerIds))));
        if (empty($managerIds)) {
            return null;
        }

        $managers = DB::table('employees')
            ->whereIn('emp_id', $managerIds)
            ->selectRaw("emp_id, TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) as name, department")
            ->get()
            ->map(fn ($m) => ['id' => (int) $m->emp_id, 'name' => $m->name, 'department' => $m->department])
            ->values()
            ->all();

        return (int) DB::table('ticket_audit_logs')->insertGetId([
            'ticket_ID' => $ticketId,
            'action_type' => self::EVENT,
            'event_type' => self::EVENT,
            'action_by_ID' => $actorId,
            'actor_type' => $actorType,
            'details' => json_encode([
                'manager_ids' => $managerIds,
                'managers' => $managers,
                'reason' => $reason,
                'level' => $level,
            ]),
            'is_system' => 0,
            'is_internal' => 1,
            'created_at' => now(),
        ]);
    }

    /**
     * Manager ids per ticket, for every escalation the tickets ever had.
     *
     * @param  int[]  $ticketIds
     * @return array<int, int[]>
     */
    public function managerIdsFor(array $ticketIds): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if (empty($ticketIds)) {
            return [];
        }

        $byTicket = [];
        DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $ticketIds)
            ->where('action_type', self::EVENT)
            ->get(['ticket_ID', 'details'])
            ->each(function ($row) use (&$byTicket) {
                $ids = (array) (json_decode((string) $row->details, true)['manager_ids'] ?? []);
                $tid = (int) $row->ticket_ID;
                $byTicket[$tid] = array_values(array_unique(array_merge($byTicket[$tid] ?? [], array_map('intval', $ids))));
            });

        return $byTicket;
    }

    /**
     * Tickets escalated to this manager: named in an escalation record, or currently Escalated with an
     * active assignee in the manager's department (the rule escalation uses to pick managers, which
     * also covers escalations recorded before this table existed). With a branch id, that assignee must
     * also work in the manager's branch (employees with no branch count as the main branch, id 1).
     *
     * @return int[]
     */
    public function ticketIdsForManager(int $managerId, ?string $department, ?int $branchId = null): array
    {
        if ($managerId <= 0) {
            return [];
        }

        $recorded = DB::table('ticket_audit_logs')
            ->where('action_type', self::EVENT)
            ->whereRaw("JSON_CONTAINS(JSON_EXTRACT(details, '$.manager_ids'), ?)", [json_encode($managerId)])
            ->pluck('ticket_ID')
            ->map(fn ($id) => (int) $id)
            ->all();

        $byDepartment = [];
        $dept = strtolower(trim((string) $department));
        if ($dept !== '') {
            $byDepartment = DB::table('tickets as t')
                ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
                ->whereRaw('LOWER(TRIM(ts.status_name)) = ?', ['escalated'])
                ->whereExists(function ($sub) use ($dept, $branchId) {
                    $sub->select(DB::raw(1))
                        ->from('ticket_assignments as ta')
                        ->join('employees as ae', 'ae.emp_id', '=', 'ta.employee_ID')
                        ->whereColumn('ta.ticket_ID', 't.ticket_ID')
                        ->whereNull('ta.completed_at')
                        ->whereRaw('LOWER(TRIM(ae.department)) = ?', [$dept]);
                    if ($branchId !== null && $branchId > 0) {
                        $sub->where(function ($b) use ($branchId) {
                            $b->where('ae.branch_id', $branchId);
                            if ($branchId === 1) {
                                $b->orWhereNull('ae.branch_id')->orWhere('ae.branch_id', 0);
                            }
                        });
                    }
                })
                ->pluck('t.ticket_ID')
                ->map(fn ($id) => (int) $id)
                ->all();
        }

        return array_values(array_unique(array_merge($recorded, $byDepartment)));
    }

    /**
     * Every manager the ticket was escalated to, oldest first, each listed once, with whether any
     * escalation reaching them came automatically from an SLA breach.
     *
     * @return array<int, array{id: int, name: string, department: ?string, automatic: bool, level: ?string}>
     */
    public function managersFor(int $ticketId): array
    {
        $byId = [];
        DB::table('ticket_audit_logs')
            ->where('ticket_ID', $ticketId)
            ->where('action_type', self::EVENT)
            ->orderBy('created_at')
            ->get(['details', 'actor_type'])
            ->each(function ($row) use (&$byId) {
                $details = json_decode((string) $row->details, true) ?: [];
                $automatic = strcasecmp((string) $row->actor_type, 'system') === 0;
                foreach ((array) ($details['managers'] ?? []) as $m) {
                    $id = (int) ($m['id'] ?? 0);
                    if ($id <= 0) {
                        continue;
                    }
                    $name = trim((string) ($m['name'] ?? ''));
                    $byId[$id] = [
                        'id' => $id,
                        'name' => $name !== '' ? $name : 'Manager #' . $id,
                        'department' => $m['department'] ?? null,
                        'automatic' => ($byId[$id]['automatic'] ?? false) || $automatic,
                        'level' => $details['level'] ?? ($byId[$id]['level'] ?? null),
                    ];
                }
            });

        // Managers on approved leave today do not hold the escalation while they are away.
        $available = app(ActiveLeaveLookup::class)->withoutOnLeave(array_keys($byId));

        return array_values(array_intersect_key($byId, array_flip($available)));
    }

    /**
     * Tickets (among those given) with at least one escalation recorded at this level.
     *
     * @param  int[]  $ticketIds
     * @return int[]
     */
    public function ticketIdsAtLevel(array $ticketIds, string $level): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if (empty($ticketIds)) {
            return [];
        }

        return DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $ticketIds)
            ->where('action_type', self::EVENT)
            ->whereRaw("JSON_UNQUOTE(JSON_EXTRACT(details, '$.level')) = ?", [$level])
            ->distinct()
            ->pluck('ticket_ID')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * Managers the ticket was escalated to below branch admin level: team lead records, plus older
     * records written before levels existed (those always went to department managers).
     *
     * @return int[]
     */
    public function teamLeadIdsFor(int $ticketId): array
    {
        $ids = [];
        DB::table('ticket_audit_logs')
            ->where('ticket_ID', $ticketId)
            ->where('action_type', self::EVENT)
            ->get(['details'])
            ->each(function ($row) use (&$ids) {
                $details = json_decode((string) $row->details, true) ?: [];
                if (($details['level'] ?? null) === 'branch_admin') {
                    return;
                }
                $ids = array_merge($ids, array_map('intval', (array) ($details['manager_ids'] ?? [])));
            });

        // Team leads on approved leave today are left out, like every other chain lookup.
        return app(ActiveLeaveLookup::class)->withoutOnLeave(array_values(array_unique(array_filter($ids))));
    }

    /** @return int[] */
    public function managerIds(int $ticketId): array
    {
        return $this->managerIdsFor([$ticketId])[$ticketId] ?? [];
    }

    /**
     * The branch admin sends an escalation back down, to the team lead or to CS. Kept apart from the
     * escalation records so the people it returns to never count as escalation managers.
     *
     * @param  int[]  $toIds  who it went back to (may be empty when nobody named is active)
     * @param  string  $message  the timeline sentence, stored at write time
     */
    public function recordReturn(int $ticketId, int $actorId, string $target, array $toIds, string $note, string $message): int
    {
        return (int) DB::table('ticket_audit_logs')->insertGetId([
            'ticket_ID' => $ticketId,
            'action_type' => self::RETURN_EVENT,
            'event_type' => self::RETURN_EVENT,
            'action_by_ID' => $actorId,
            'actor_type' => 'employee',
            'details' => json_encode([
                'target' => $target,
                'to_ids' => array_values(array_unique(array_filter(array_map('intval', $toIds)))),
                'note' => $note,
                'from_level' => 'branch_admin',
                'message' => $message,
            ]),
            'is_system' => 0,
            'is_internal' => 1,
            'created_at' => now(),
        ]);
    }

    /**
     * Tickets (among those given) the branch admin holds now: escalated to branch admin level, and
     * not returned since the latest such escalation. Audit ids grow with time, so ids order them even
     * when two rows share a timestamp.
     *
     * @param  int[]  $ticketIds
     * @return int[]
     */
    public function ticketIdsWithBranchAdmin(array $ticketIds): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if (empty($ticketIds)) {
            return [];
        }

        $latestEscalation = DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $ticketIds)
            ->where('action_type', self::EVENT)
            ->whereRaw("JSON_UNQUOTE(JSON_EXTRACT(details, '$.level')) = ?", ['branch_admin'])
            ->groupBy('ticket_ID')
            ->selectRaw('ticket_ID, MAX(log_ID) as id')
            ->pluck('id', 'ticket_ID');
        if ($latestEscalation->isEmpty()) {
            return [];
        }

        $latestReturn = DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $latestEscalation->keys()->all())
            ->where('action_type', self::RETURN_EVENT)
            ->groupBy('ticket_ID')
            ->selectRaw('ticket_ID, MAX(log_ID) as id')
            ->pluck('id', 'ticket_ID');

        return $latestEscalation
            ->filter(fn ($id, $ticketId) => (int) ($latestReturn[$ticketId] ?? 0) < (int) $id)
            ->keys()
            ->map(fn ($id) => (int) $id)
            ->values()
            ->all();
    }

    /**
     * The latest return per ticket, for tickets the branch admin sent back down.
     *
     * @param  int[]  $ticketIds
     * @return array<int, array{target: string, note: ?string, to_ids: int[], actor_id: int, at: ?string}>
     */
    public function latestReturns(array $ticketIds): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if (empty($ticketIds)) {
            return [];
        }

        $byTicket = [];
        DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $ticketIds)
            ->where('action_type', self::RETURN_EVENT)
            ->orderBy('log_ID')
            ->get(['ticket_ID', 'action_by_ID', 'details', 'created_at'])
            ->each(function ($row) use (&$byTicket) {
                $details = json_decode((string) $row->details, true) ?: [];
                $byTicket[(int) $row->ticket_ID] = [
                    'target' => (string) ($details['target'] ?? ''),
                    'note' => $details['note'] ?? null,
                    'to_ids' => array_map('intval', (array) ($details['to_ids'] ?? [])),
                    'actor_id' => (int) $row->action_by_ID,
                    'at' => $row->created_at ? \Illuminate\Support\Carbon::parse($row->created_at)->toIso8601String() : null,
                ];
            });

        return $byTicket;
    }
}
