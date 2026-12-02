<?php

namespace App\Services;

use Illuminate\Database\QueryException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * The countdown after a team lead escalation: when the team lead takes no action within the
 * window, the ticket steps up to the branch admin on its own.
 *
 *   running -> stepped_up   window elapsed, or every team lead on it went inactive
 *   running -> stopped      a team lead acted, the ticket left Escalated, or step up was switched off
 *   running <-> paused      the ticket went On Hold and came back to Escalated
 *
 * stopped and stepped_up are final. open_ticket_id carries the ticket id only while a timer is
 * running or paused; its UNIQUE index keeps one open timer per ticket. The window, clock and
 * reminder percent are copied onto the row when it starts, so config changes never move it.
 */
class EscalationStepUpService
{
    public const TABLE = 'ticket_escalation_timers';

    public const STATE_RUNNING = 'running';
    public const STATE_PAUSED = 'paused';
    public const STATE_STOPPED = 'stopped';
    public const STATE_STEPPED_UP = 'stepped_up';

    public const STOP_ACKNOWLEDGED = 'acknowledged';
    public const STOP_STATUS_CHANGE = 'status_change';
    public const STOP_REASSIGNED = 'reassigned';
    public const STOP_MANUAL_ESCALATION = 'manual_escalation';
    public const STOP_DISABLED = 'disabled';
    public const STOP_NO_BRANCH_ADMIN = 'no_branch_admin';

    public const STEP_UP_WINDOW_ELAPSED = 'window_elapsed';
    public const STEP_UP_TEAM_LEAD_INACTIVE = 'team_lead_inactive';
    public const STEP_UP_TEAM_LEAD_ON_LEAVE = 'team_lead_on_leave';

    public const NOTIFY_REMINDER = 'escalation_step_up_reminder';
    public const NOTIFY_STEPPED_UP = 'escalation_stepped_up';

    public const AUDIT_ACKNOWLEDGED = 'escalation_timer_acknowledged';
    public const AUDIT_STOPPED = 'escalation_timer_stopped';
    public const AUDIT_STEPPED_UP = 'escalation_stepped_up';

    /** Alert channel these notifications follow (the one used for escalations). */
    private const ALERT_KEY = 'escalation_delegation';

    private const OPEN_STATES = [self::STATE_RUNNING, self::STATE_PAUSED];

    public function __construct(
        protected SLAService $sla,
        protected EscalationParticipants $participants,
        protected TicketNotificationService $notifications,
        protected TicketCacheService $cache,
    ) {}

    // ---------------------------------------------------------------------------------------
    // Configuration
    // ---------------------------------------------------------------------------------------

    /**
     * The window for a ticket: the branch override entry, else the system entry for the priority,
     * else the fallback. The reminder percent always comes from the system section.
     *
     * @return array{enabled: bool, minutes: int, clock: string, reminder_percent: int}
     */
    public function resolveWindow(int $branchId, int $priorityId, ?array $config = null): array
    {
        $config = $config ?? TicketConfigurationService::getEscalationStepUpConfig();
        $branch = $config['branches'][$branchId] ?? null;
        $entry = $branch['priorities'][$priorityId]
            ?? $config['priorities'][$priorityId]
            ?? $config['fallback'];

        return [
            'enabled' => $this->isEnabledFor($branchId, $config),
            'minutes' => (int) $entry['minutes'],
            'clock' => (string) $entry['clock'],
            'reminder_percent' => (int) $config['reminder_percent'],
        ];
    }

    private function isEnabledFor(int $branchId, array $config): bool
    {
        $override = $config['branches'][$branchId]['enabled'] ?? null;

        return $override !== null ? (bool) $override : (bool) $config['enabled'];
    }

    // ---------------------------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------------------------

    /**
     * Start the countdown for a team lead escalation. Returns the open timer, or null when step up
     * is switched off for the ticket's branch, there are no team leads, or the branch has no branch
     * admin to move to.
     *
     * @param  int[]  $teamLeadIds
     */
    public function start(object $ticket, array $teamLeadIds, ?int $auditLogId = null): ?object
    {
        $ticketId = (int) $ticket->ticket_ID;
        $teamLeadIds = array_values(array_unique(array_filter(array_map('intval', $teamLeadIds))));
        if ($ticketId <= 0 || empty($teamLeadIds)) {
            return null;
        }

        $branchId = $this->sla->ticketBranchId($ticket);
        $priorityId = (int) ($ticket->priority_ID ?? 0);
        $window = $this->resolveWindow($branchId, $priorityId);
        if (!$window['enabled']) {
            return null;
        }
        // The branch admin is the last level and nobody stands in for a missing one.
        if (empty(app(EscalationChain::class)->branchAdminIds($ticket))) {
            return null;
        }

        $now = now();
        $reminderMinutes = $this->reminderMinutes($window['minutes'], $window['reminder_percent']);

        try {
            $id = DB::table(self::TABLE)->insertGetId([
                'open_ticket_id' => $ticketId,
                'ticket_ID' => $ticketId,
                'audit_log_id' => $auditLogId,
                'branch_id' => $branchId,
                'priority_ID' => $priorityId,
                'team_lead_ids' => json_encode($teamLeadIds),
                'window_minutes' => $window['minutes'],
                'clock' => $window['clock'],
                'reminder_percent' => $window['reminder_percent'],
                'started_at' => $now,
                'due_at' => $this->addOnClock($now, $window['minutes'], $window['clock']),
                'reminder_at' => $reminderMinutes > 0 ? $this->addOnClock($now, $reminderMinutes, $window['clock']) : null,
                'state' => self::STATE_RUNNING,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        } catch (QueryException $e) {
            // The UNIQUE open_ticket_id index refused a second open timer: one is already running.
            if ($this->isDuplicateKey($e)) {
                return $this->openTimer($ticketId);
            }
            throw $e;
        }

        $this->afterChange($ticketId);

        return DB::table(self::TABLE)->where('id', $id)->first();
    }

    /**
     * End the ticket's open timer for good. Returns false when there was none.
     */
    public function stop(int $ticketId, string $reason, ?int $actorId = null): bool
    {
        $timer = $this->openTimer($ticketId);
        if (!$timer) {
            return false;
        }

        $now = now();
        $affected = DB::table(self::TABLE)
            ->where('id', $timer->id)
            ->whereIn('state', self::OPEN_STATES)
            ->update([
                'state' => self::STATE_STOPPED,
                'open_ticket_id' => null,
                'stop_reason' => $reason,
                'stopped_by' => $actorId && $actorId > 0 ? $actorId : null,
                'stopped_at' => $now,
                'updated_at' => $now,
            ]);
        if ($affected !== 1) {
            return false;
        }

        // A manual escalation already has its own branch admin entry on the timeline.
        if ($reason !== self::STOP_MANUAL_ESCALATION) {
            $acknowledged = $reason === self::STOP_ACKNOWLEDGED;
            $this->audit($ticketId, $acknowledged ? self::AUDIT_ACKNOWLEDGED : self::AUDIT_STOPPED, $actorId, [
                'timer_id' => (int) $timer->id,
                'stop_reason' => $reason,
                'message' => $this->stopMessage($reason, $actorId),
            ]);
        }
        $this->afterChange($ticketId);

        return true;
    }

    /**
     * On Hold: freeze the countdown and keep the time left on the timer's own clock.
     */
    public function pause(int $ticketId): bool
    {
        $timer = $this->openTimer($ticketId);
        if (!$timer || $timer->state !== self::STATE_RUNNING) {
            return false;
        }

        $now = now();
        $due = Carbon::parse($timer->due_at);
        $remaining = $timer->clock === 'business'
            ? $this->sla->businessMinutesBetween($now, $due)
            : (int) ceil(max(0, $due->getTimestamp() - $now->getTimestamp()) / 60);

        $affected = DB::table(self::TABLE)
            ->where('id', $timer->id)
            ->where('state', self::STATE_RUNNING)
            ->update([
                'state' => self::STATE_PAUSED,
                'paused_at' => $now,
                'remaining_minutes' => max(0, $remaining),
                'due_at' => null,
                'reminder_at' => null,
                'updated_at' => $now,
            ]);
        if ($affected === 1) {
            $this->afterChange($ticketId);
        }

        return $affected === 1;
    }

    /**
     * Back to Escalated: the countdown continues from the time left, so the due time moves out by
     * the paused span counted on the timer's clock. A reminder point already passed is skipped.
     */
    public function resume(int $ticketId): bool
    {
        $timer = $this->openTimer($ticketId);
        if (!$timer || $timer->state !== self::STATE_PAUSED) {
            return false;
        }

        $now = now();
        $remaining = max(0, (int) $timer->remaining_minutes);
        // Minutes of the window still left when the reminder is due.
        $leftAtReminder = (int) $timer->window_minutes - $this->reminderMinutes((int) $timer->window_minutes, (int) $timer->reminder_percent);
        $reminderAt = empty($timer->reminder_sent_at) && $remaining > $leftAtReminder
            ? $this->addOnClock($now, $remaining - $leftAtReminder, $timer->clock)
            : null;

        $affected = DB::table(self::TABLE)
            ->where('id', $timer->id)
            ->where('state', self::STATE_PAUSED)
            ->update([
                'state' => self::STATE_RUNNING,
                'due_at' => $this->addOnClock($now, $remaining, $timer->clock),
                'reminder_at' => $reminderAt,
                'paused_at' => null,
                'remaining_minutes' => null,
                'updated_at' => $now,
            ]);
        if ($affected === 1) {
            $this->afterChange($ticketId);
        }

        return $affected === 1;
    }

    /**
     * POST /tickets/{id}/escalation/acknowledge: a team lead on the timer takes ownership.
     *
     * @return array{status: int, data: array}
     */
    public function acknowledge(int $ticketId, object $actor): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found.']];
        }

        $timer = $this->openTimer($ticketId);
        if (!$timer) {
            return ['status' => 409, 'data' => [
                'message' => 'This ticket has no escalation countdown to acknowledge.',
                'code' => 'NO_OPEN_ESCALATION_TIMER',
            ]];
        }

        $actorId = (int) ($actor->emp_id ?? 0);
        if (!$this->isTeamLeadOnTimer($timer, $ticket, $actorId)) {
            return ['status' => 403, 'data' => [
                'message' => 'Only a team lead this ticket was escalated to can acknowledge it.',
                'code' => 'NOT_TEAM_LEAD_ON_TIMER',
            ]];
        }

        if (!$this->stop($ticketId, self::STOP_ACKNOWLEDGED, $actorId)) {
            return ['status' => 409, 'data' => [
                'message' => 'The escalation countdown already ended.',
                'code' => 'NO_OPEN_ESCALATION_TIMER',
            ]];
        }

        $row = DB::table(self::TABLE)->where('id', $timer->id)->first();

        return ['status' => 200, 'data' => [
            'state' => $row->state,
            'stop_reason' => $row->stop_reason,
            'stopped_at' => $this->iso($row->stopped_at),
        ]];
    }

    // ---------------------------------------------------------------------------------------
    // Hooks
    // ---------------------------------------------------------------------------------------

    /**
     * Every status move of a ticket with an open timer passes here. On Hold pauses (unless a team
     * lead on the timer did it, which counts as acting), back to Escalated resumes, anything else
     * ends the timer.
     */
    public function onStatusChanged(int $ticketId, ?int $fromStatusId, int $toStatusId, ?int $actorId = null): void
    {
        if ($fromStatusId !== null && $fromStatusId === $toStatusId) {
            return;
        }

        $timer = $this->openTimer($ticketId);
        if (!$timer) {
            return;
        }

        $actorIsLead = $actorId && $actorId > 0 && $this->isTeamLeadOnTimer($timer, null, $actorId);

        if ($toStatusId === TicketStateMachine::STATUS_ID_ON_HOLD && !$actorIsLead) {
            $this->pause($ticketId);
            return;
        }

        if ($toStatusId === TicketStateMachine::STATUS_ID_ESCALATED) {
            if ($timer->state === self::STATE_PAUSED) {
                $this->resume($ticketId);
            }
            return;
        }

        $this->stop($ticketId, self::STOP_STATUS_CHANGE, $actorId);
    }

    /**
     * Assignment changes: a team lead on the timer reassigning the ticket counts as acting on it.
     */
    public function onAssigneesChanged(int $ticketId, ?int $actorId): void
    {
        if (!$actorId || $actorId <= 0) {
            return;
        }

        $timer = $this->openTimer($ticketId);
        if ($timer && $this->isTeamLeadOnTimer($timer, null, $actorId)) {
            $this->stop($ticketId, self::STOP_REASSIGNED, $actorId);
        }
    }

    // ---------------------------------------------------------------------------------------
    // Scheduler
    // ---------------------------------------------------------------------------------------

    /**
     * One scheduler pass over every open timer: switch off sweep, ticket state recheck, inactive
     * team leads, due step ups, then reminders. Every send is claimed by a conditional update first,
     * so overlapping runs never send twice.
     *
     * @return array{disabled: int, stopped: int, paused: int, resumed: int, stepped_up: int, reminded: int}
     */
    public function processDue(): array
    {
        $counts = ['disabled' => 0, 'stopped' => 0, 'paused' => 0, 'resumed' => 0, 'stepped_up' => 0, 'reminded' => 0];

        $timers = DB::table(self::TABLE)->whereIn('state', self::OPEN_STATES)->orderBy('id')->get();
        if ($timers->isEmpty()) {
            return $counts;
        }

        $config = TicketConfigurationService::getEscalationStepUpConfig();
        $ticketIds = $timers->pluck('ticket_ID')->map(fn ($id) => (int) $id)->all();
        $tickets = DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->get()->keyBy(fn ($t) => (int) $t->ticket_ID);
        // Held by the branch admin now; an older escalation the branch admin returned does not count.
        $atBranchAdmin = array_flip($this->participants->ticketIdsWithBranchAdmin($ticketIds));

        foreach ($timers as $timer) {
            $ticketId = (int) $timer->ticket_ID;
            try {
                // Rollback brake: switched off for this branch (or system wide) ends it.
                if (!$this->isEnabledFor((int) $timer->branch_id, $config)) {
                    $counts['disabled'] += (int) $this->stop($ticketId, self::STOP_DISABLED);
                    continue;
                }

                $ticket = $tickets[$ticketId] ?? null;
                $status = $ticket ? (int) $ticket->ticket_status_ID : 0;

                // A status path that skipped the hook: bring the timer in line with the ticket.
                if (!$ticket || isset($atBranchAdmin[$ticketId])) {
                    $counts['stopped'] += (int) $this->stop($ticketId, self::STOP_STATUS_CHANGE);
                    continue;
                }
                if ($timer->state === self::STATE_PAUSED) {
                    if ($status === TicketStateMachine::STATUS_ID_ESCALATED) {
                        $counts['resumed'] += (int) $this->resume($ticketId);
                    } elseif ($status !== TicketStateMachine::STATUS_ID_ON_HOLD) {
                        $counts['stopped'] += (int) $this->stop($ticketId, self::STOP_STATUS_CHANGE);
                    }
                    continue;
                }
                if ($status !== TicketStateMachine::STATUS_ID_ESCALATED) {
                    $heldFromEscalated = $status === TicketStateMachine::STATUS_ID_ON_HOLD
                        && (int) ($ticket->held_from_status_ID ?? 0) === TicketStateMachine::STATUS_ID_ESCALATED;
                    if ($heldFromEscalated) {
                        $counts['paused'] += (int) $this->pause($ticketId);
                    } else {
                        $counts['stopped'] += (int) $this->stop($ticketId, self::STOP_STATUS_CHANGE);
                    }
                    continue;
                }

                if ($unavailable = $this->teamLeadsUnavailableReason($timer)) {
                    $counts['stepped_up'] += (int) $this->stepUp($timer, $ticket, $unavailable);
                    continue;
                }

                $now = now();
                if ($timer->due_at && Carbon::parse($timer->due_at)->lte($now)) {
                    $counts['stepped_up'] += (int) $this->stepUp($timer, $ticket, self::STEP_UP_WINDOW_ELAPSED);
                    continue;
                }

                if ($timer->reminder_at && empty($timer->reminder_sent_at) && Carbon::parse($timer->reminder_at)->lte($now)) {
                    $counts['reminded'] += (int) $this->remind($timer, $ticket);
                }
            } catch (\Throwable $e) {
                Log::warning("Escalation step up check failed for ticket #{$ticketId}: " . $e->getMessage());
            }
        }

        return $counts;
    }

    /**
     * Send the one reminder to every team lead on the timer, once the claim succeeds.
     */
    private function remind(object $timer, object $ticket): bool
    {
        $now = now();
        $claimed = DB::table(self::TABLE)
            ->where('id', $timer->id)
            ->where('state', self::STATE_RUNNING)
            ->whereNull('reminder_sent_at')
            ->update(['reminder_sent_at' => $now, 'reminder_at' => null, 'updated_at' => $now]);
        if ($claimed !== 1) {
            return false;
        }

        $ticketId = (int) $ticket->ticket_ID;
        $ref = TicketNumberGeneratorService::refFor($ticketId, $ticket->ticket_number ?? null);
        $dueText = $this->localTime(Carbon::parse($timer->due_at));
        $title = "Reminder: Ticket {$ref} moves to the Branch Admin soon";
        $message = "Ticket {$ref}: \"{$ticket->title}\" will move to the branch admin automatically at {$dueText} unless you acknowledge it or act on it.";
        [$category, $priority] = $this->categoryAndPriority($ticket);

        foreach ($this->decodeIds($timer->team_lead_ids) as $leadId) {
            try {
                $this->notifications->notifyRecipient($leadId, 'employee', $title, $message, $ticketId, [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ref,
                    'type' => self::NOTIFY_REMINDER,
                    'due_at' => $this->iso($timer->due_at),
                    'is_manager_alert' => true,
                ], self::ALERT_KEY);
                $this->notifications->sendTicketEmail($leadId, $title, $message, $ticketId, (string) $ticket->title, $category, $priority, self::NOTIFY_REMINDER);
            } catch (\Throwable $e) {
                Log::warning("Failed to send escalation step up reminder to team lead {$leadId} for ticket #{$ticketId}: " . $e->getMessage());
            }
        }

        $this->afterChange($ticketId);

        return true;
    }

    /**
     * Move the ticket to the branch admin through the same path as the manual button, then tell the
     * team leads, the CS who escalated, and the assignees.
     */
    private function stepUp(object $timer, object $ticket, string $reason): bool
    {
        $ticketId = (int) $ticket->ticket_ID;
        $priorityName = (string) (DB::table('ticket_priorities')->where('priority_ID', $timer->priority_ID)->value('priority_name') ?? 'this priority');
        $window = $this->formatWindow((int) $timer->window_minutes, (string) $timer->clock);
        $text = match ($reason) {
            self::STEP_UP_TEAM_LEAD_INACTIVE => 'Team lead no longer active: escalated automatically to the branch admin.',
            self::STEP_UP_TEAM_LEAD_ON_LEAVE => 'Team lead on leave: escalated automatically to the branch admin.',
            default => "No team lead action within {$window} ({$priorityName}): escalated automatically to the branch admin.",
        };

        $result = app(EscalationChain::class)->stepUpToBranchAdmin(
            $ticket,
            $this->systemActorId(),
            'system',
            $text,
            ['timer_id' => (int) $timer->id, 'reason' => $reason]
        );
        if ($result['status'] !== 200) {
            // The branch lost its branch admin while the countdown ran: end it so the ticket stays
            // with the team lead, instead of retrying on every scheduler run.
            if ($result['status'] === 422) {
                Log::warning("Escalation step up for ticket #{$ticketId} found no branch admin; the countdown ended.");
                $this->stop($ticketId, self::STOP_NO_BRANCH_ADMIN);
            }
            return false;
        }

        $this->audit($ticketId, self::AUDIT_STEPPED_UP, null, [
            'timer_id' => (int) $timer->id,
            'step_up_reason' => $reason,
            'branch_admin_ids' => $result['data']['branch_admin_ids'] ?? [],
            'message' => match ($reason) {
                self::STEP_UP_TEAM_LEAD_INACTIVE => 'Moved automatically to the branch admin: no team lead on this escalation is active anymore.',
                self::STEP_UP_TEAM_LEAD_ON_LEAVE => 'Moved automatically to the branch admin: every team lead on this escalation is inactive or on leave.',
                default => "Moved automatically to the branch admin after {$window} with no team lead action.",
            },
        ]);

        $ref = TicketNumberGeneratorService::refFor($ticketId, $ticket->ticket_number ?? null);
        $title = "Ticket {$ref} moved to the Branch Admin";
        $message = "Ticket {$ref}: \"{$ticket->title}\" moved automatically to the branch admin. {$text}";
        $adminIds = array_map('intval', (array) ($result['data']['branch_admin_ids'] ?? []));
        $recipients = array_diff(array_unique(array_merge(
            $this->decodeIds($timer->team_lead_ids),
            $this->escalatingCsIds($timer),
            $this->assigneeIds($ticket)
        )), $adminIds);

        foreach ($recipients as $empId) {
            try {
                $this->notifications->notifyRecipient((int) $empId, 'employee', $title, $message, $ticketId, [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ref,
                    'type' => self::NOTIFY_STEPPED_UP,
                    'escalation_level' => EscalationChain::LEVEL_BRANCH_ADMIN,
                    'step_up_reason' => $reason,
                ], self::ALERT_KEY);
            } catch (\Throwable $e) {
                Log::warning("Failed to notify employee {$empId} of the automatic step up of ticket #{$ticketId}: " . $e->getMessage());
            }
        }

        return true;
    }

    // ---------------------------------------------------------------------------------------
    // Reads
    // ---------------------------------------------------------------------------------------

    /**
     * Latest timer per ticket for a page of tickets, in one query, for staff list payloads.
     *
     * @param  int[]  $ticketIds
     * @return array<int, array{state: string, due_at: ?string, paused_at: ?string, stop_reason: ?string, stepped_up_at: ?string}>
     */
    public function latestFor(array $ticketIds): array
    {
        $ticketIds = array_values(array_unique(array_filter(array_map('intval', $ticketIds))));
        if (empty($ticketIds)) {
            return [];
        }

        try {
            $latestIds = DB::table(self::TABLE)
                ->whereIn('ticket_ID', $ticketIds)
                ->groupBy('ticket_ID')
                ->selectRaw('MAX(id) as id')
                ->pluck('id');

            return DB::table(self::TABLE)
                ->whereIn('id', $latestIds)
                ->get()
                ->mapWithKeys(fn ($t) => [(int) $t->ticket_ID => [
                    'state' => $t->state,
                    'due_at' => $this->iso($t->due_at),
                    'paused_at' => $this->iso($t->paused_at),
                    'stop_reason' => $t->stop_reason,
                    'stepped_up_at' => $this->iso($t->stepped_up_at),
                ]])
                ->all();
        } catch (\Throwable $e) {
            Log::warning('Failed to load escalation timers for ticket list: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * GET /tickets/{id}/escalation-timer: the latest timer, or null.
     */
    public function timerPayload(int $ticketId, int $viewerEmpId): ?array
    {
        $timer = DB::table(self::TABLE)->where('ticket_ID', $ticketId)->orderByDesc('id')->first();
        if (!$timer) {
            return null;
        }

        $open = in_array($timer->state, self::OPEN_STATES, true);

        return [
            'state' => $timer->state,
            'due_at' => $this->iso($timer->due_at),
            'reminder_at' => $this->iso($timer->reminder_at),
            'paused_at' => $this->iso($timer->paused_at),
            'remaining_minutes' => $timer->remaining_minutes !== null ? (int) $timer->remaining_minutes : null,
            'window_minutes' => (int) $timer->window_minutes,
            'clock' => $timer->clock,
            'team_lead_ids' => $this->decodeIds($timer->team_lead_ids),
            'stop_reason' => $timer->stop_reason,
            'stepped_up_at' => $this->iso($timer->stepped_up_at),
            'can_acknowledge' => $open && $viewerEmpId > 0 && in_array($viewerEmpId, $this->decodeIds($timer->team_lead_ids), true),
            'server_time' => now()->toIso8601String(),
        ];
    }

    public function openTimer(int $ticketId): ?object
    {
        return DB::table(self::TABLE)->where('open_ticket_id', $ticketId)->first();
    }

    /**
     * A team lead on the timer: listed on it, or an active manager of a department working the
     * ticket in its branch (the rule the manual Escalate to Branch Admin button uses), so a co
     * manager on another shift may act too.
     */
    public function isTeamLeadOnTimer(object $timer, ?object $ticket, int $empId): bool
    {
        if ($empId <= 0) {
            return false;
        }
        if (in_array($empId, $this->decodeIds($timer->team_lead_ids), true)) {
            return true;
        }

        $ticket = $ticket ?? DB::table('tickets')->where('ticket_ID', $timer->ticket_ID)->first();
        if (!$ticket || !DB::table('employees')->where('emp_id', $empId)->where('is_active', 1)->exists()) {
            return false;
        }

        return app(EscalationChain::class)->managesWorkingDepartment($ticket, $empId);
    }

    // ---------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------

    private function addOnClock(Carbon $from, int $minutes, string $clock): Carbon
    {
        return $clock === 'business'
            ? $this->sla->addBusinessHours($from->copy(), $minutes)
            : $from->copy()->addMinutes($minutes);
    }

    private function reminderMinutes(int $windowMinutes, int $percent): int
    {
        return (int) floor($windowMinutes * $percent / 100);
    }

    /**
     * Why nobody on the timer can act anymore, or null when a team lead can. Every team lead
     * inactive keeps team_lead_inactive; any mix of inactive and on leave is team_lead_on_leave.
     * A step up is final: nothing reverts when a team lead returns.
     */
    private function teamLeadsUnavailableReason(object $timer): ?string
    {
        $ids = $this->decodeIds($timer->team_lead_ids);
        if (empty($ids)) {
            return self::STEP_UP_TEAM_LEAD_INACTIVE;
        }

        $active = DB::table('employees')->whereIn('emp_id', $ids)->where('is_active', 1)
            ->pluck('emp_id')->map(fn ($id) => (int) $id)->all();
        if (empty($active)) {
            return self::STEP_UP_TEAM_LEAD_INACTIVE;
        }

        return empty(app(ActiveLeaveLookup::class)->withoutOnLeave($active)) ? self::STEP_UP_TEAM_LEAD_ON_LEAVE : null;
    }

    /** @return int[] the CS who escalated; none for system (SLA breach) escalations */
    private function escalatingCsIds(object $timer): array
    {
        if (empty($timer->audit_log_id)) {
            return [];
        }
        $row = DB::table('ticket_audit_logs')->where('log_ID', $timer->audit_log_id)->first(['action_by_ID', 'actor_type']);
        if (!$row || strcasecmp((string) $row->actor_type, 'system') === 0 || (int) $row->action_by_ID <= 0) {
            return [];
        }

        return [(int) $row->action_by_ID];
    }

    /** @return int[] */
    private function assigneeIds(object $ticket): array
    {
        $ids = DB::table('ticket_assignments')
            ->where('ticket_ID', (int) $ticket->ticket_ID)
            ->whereNull('completed_at')
            ->pluck('employee_ID')
            ->map(fn ($id) => (int) $id)
            ->all();
        if (!empty($ticket->assigned_to)) {
            $ids[] = (int) $ticket->assigned_to;
        }

        return array_values(array_unique(array_filter($ids)));
    }

    private function audit(int $ticketId, string $type, ?int $actorId, array $details): void
    {
        $isSystem = !$actorId || $actorId <= 0;
        try {
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => $type,
                'event_type' => $type,
                'action_by_ID' => $isSystem ? $this->systemActorId() : $actorId,
                'actor_type' => $isSystem ? 'system' : 'employee',
                'actor_role' => $isSystem ? 'system' : 'employee',
                'details' => json_encode($details),
                'is_system' => $isSystem ? 1 : 0,
                'is_internal' => 1,
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to record {$type} for ticket #{$ticketId}: " . $e->getMessage());
        }
    }

    private function stopMessage(string $reason, ?int $actorId): string
    {
        return match ($reason) {
            self::STOP_ACKNOWLEDGED => 'Escalation acknowledged by the team lead: it will not move to the branch admin automatically.',
            self::STOP_REASSIGNED => 'The team lead reassigned the ticket: the automatic step up to the branch admin is cancelled.',
            self::STOP_MANUAL_ESCALATION => 'The team lead escalated the ticket to the branch admin.',
            self::STOP_DISABLED => 'Automatic step up to the branch admin was switched off: the countdown ended.',
            self::STOP_NO_BRANCH_ADMIN => 'This branch has no branch admin: the ticket stays with the team lead.',
            default => $actorId
                ? 'The ticket status changed: the automatic step up to the branch admin is cancelled.'
                : 'The ticket is no longer escalated: the automatic step up to the branch admin is cancelled.',
        };
    }

    /**
     * Side effects after a timer change, run once the surrounding transaction commits: refresh
     * cached lists and tell open staff views to refetch the timer. The broadcast carries no timer
     * data because the ticket-updates channel also reaches customers.
     */
    private function afterChange(int $ticketId): void
    {
        $this->afterCommit(function () use ($ticketId) {
            try {
                $this->cache->clearTicketCaches($ticketId);
            } catch (\Throwable $e) {
                Log::warning("Failed to clear ticket caches after escalation timer change for ticket #{$ticketId}: " . $e->getMessage());
            }
            try {
                $this->notifications->broadcastTicketChange('escalation_timer_changed', $ticketId, ['ticket_id' => $ticketId]);
            } catch (\Throwable $e) {
                Log::warning("Failed to broadcast escalation timer change for ticket #{$ticketId}: " . $e->getMessage());
            }
        });
    }

    /** Run now outside a transaction, or once the open transaction commits. */
    public function afterCommit(callable $callback): void
    {
        if (DB::transactionLevel() > 0) {
            DB::afterCommit($callback);
            return;
        }
        $callback();
    }

    public function formatWindow(int $minutes, string $clock): string
    {
        $unit = $clock === 'business' ? 'business ' : '';
        if ($minutes % 60 === 0) {
            $hours = intdiv($minutes, 60);
            return "{$hours} {$unit}" . ($hours === 1 ? 'hour' : 'hours');
        }

        return "{$minutes} {$unit}minutes";
    }

    private function localTime(Carbon $at): string
    {
        $timezone = (string) (TicketConfigurationService::getBusinessHoursConfig()['timezone'] ?? 'Asia/Manila');

        return $at->copy()->setTimezone($timezone)->format('M j, g:i A');
    }

    /** @return array{0: string, 1: string} */
    private function categoryAndPriority(object $ticket): array
    {
        return [
            (string) (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID ?? 0)->value('category_name') ?? ''),
            (string) (DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 0)->value('priority_name') ?? ''),
        ];
    }

    /** @return int[] */
    private function decodeIds($json): array
    {
        $ids = is_array($json) ? $json : (json_decode((string) $json, true) ?: []);

        return array_values(array_unique(array_filter(array_map('intval', (array) $ids))));
    }

    private function iso($value): ?string
    {
        return $value ? Carbon::parse($value)->toIso8601String() : null;
    }

    private function systemActorId(): int
    {
        return (int) (DB::table('employees')->orderBy('emp_id')->value('emp_id') ?? 1);
    }

    private function isDuplicateKey(QueryException $e): bool
    {
        return ($e->errorInfo[1] ?? null) === 1062 || (string) $e->getCode() === '23000';
    }
}
