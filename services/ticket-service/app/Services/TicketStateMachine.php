<?php

namespace App\Services;

use App\Events\TicketChanged;
use App\Exceptions\CustomStatusUnavailableException;
use App\Exceptions\InvalidTicketTransitionException;
use App\Helpers\RoleHelper;
use App\Services\SLAService;
use App\Services\TicketCacheService;
use App\Services\TicketConfigurationService;
use App\Services\TicketNotificationService;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

class TicketStateMachine
{
    // Canonical State Constants (Matching transition configuration & UI)
    public const STATE_OPEN = 'Open';
    public const STATE_IN_PROGRESS_CS = 'In Progress (CS-owned)';
    public const STATE_ASSIGNED = 'Assigned';
    public const STATE_REASSIGNED = 'Reassigned';
    public const STATE_IN_PROGRESS_EMPLOYEE = 'In Progress (Employee-owned)';
    public const STATE_RESOLVED = 'Resolved';
    public const STATE_CLOSED = 'Closed';
    public const STATE_REOPENED = 'Reopened';
    public const STATE_ON_HOLD = 'On Hold/Pending';
    public const STATE_CANCELLED = 'Cancelled';
    public const STATE_ESCALATED = 'Escalated';

    // Internal In-Progress Ownership Constants
    public const OWNER_CS = 'cs';
    public const OWNER_EMPLOYEE = 'employee';

    // DB Ticket Status IDs
    public const STATUS_ID_OPEN = 1;
    public const STATUS_ID_IN_PROGRESS = 2;
    public const STATUS_ID_RESOLVED = 3;
    public const STATUS_ID_CLOSED = 4;
    public const STATUS_ID_ESCALATED = 5;
    public const STATUS_ID_PENDING_EVALUATION = 6;
    public const STATUS_ID_PENDING = 7;
    public const STATUS_ID_REOPENED = 8;
    public const STATUS_ID_DISCARDED = 9;
    public const STATUS_ID_CANCELLED = 9;
    public const STATUS_ID_PENDING_ASSIGNMENT = 10;
    public const STATUS_ID_ON_HOLD = 11;

    protected TicketCacheService $cacheService;
    protected TicketNotificationService $notificationService;
    protected SLAService $slaService;

    public function __construct(
        TicketCacheService $cacheService,
        TicketNotificationService $notificationService,
        SLAService $slaService
    ) {
        $this->cacheService = $cacheService;
        $this->notificationService = $notificationService;
        $this->slaService = $slaService;
    }

    /**
     * Resolve the granular lifecycle state of a ticket record.
     */
    public function resolveState($ticket): string
    {
        if (is_numeric($ticket)) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticket)->first();
        }

        if (!$ticket) {
            return self::STATE_OPEN;
        }

        $statusId = (int) $ticket->ticket_status_ID;
        $inProgressOwner = $ticket->in_progress_owner ?? null;

        switch ($statusId) {
            case self::STATUS_ID_OPEN:
                return self::STATE_OPEN;

            case self::STATUS_ID_PENDING_ASSIGNMENT:
                $hasPendingReassign = DB::table('reassignment_requests')
                    ->where('ticket_id', $ticket->ticket_ID)
                    ->where('status', 'pending')
                    ->exists();
                if ($hasPendingReassign) {
                    return self::STATE_REASSIGNED;
                }
                return self::STATE_ASSIGNED;

            case self::STATUS_ID_IN_PROGRESS:
                if ($inProgressOwner === self::OWNER_CS) {
                    return self::STATE_IN_PROGRESS_CS;
                }
                return self::STATE_IN_PROGRESS_EMPLOYEE;

            case self::STATUS_ID_ON_HOLD:
            case self::STATUS_ID_PENDING:
                return self::STATE_ON_HOLD;

            case self::STATUS_ID_PENDING_EVALUATION:
                return self::STATE_IN_PROGRESS_EMPLOYEE;

            case self::STATUS_ID_RESOLVED:
                return self::STATE_RESOLVED;

            case self::STATUS_ID_CLOSED:
                return self::STATE_CLOSED;

            case self::STATUS_ID_REOPENED:
                return self::STATE_REOPENED;

            case self::STATUS_ID_ESCALATED:
                return self::STATE_ESCALATED;

            case self::STATUS_ID_CANCELLED:
            case self::STATUS_ID_DISCARDED:
                return self::STATE_CANCELLED;

            default:
                $statusName = DB::table('ticket_statuses')->where('ticket_status_ID', $statusId)->value('status_name');
                $norm = strtolower(trim((string)$statusName));
                if ($norm === 'open') return self::STATE_OPEN;
                if ($norm === 'resolved') return self::STATE_RESOLVED;
                if ($norm === 'closed') return self::STATE_CLOSED;
                if ($norm === 'escalated') return self::STATE_ESCALATED;
                if ($norm === 'discarded' || $norm === 'cancelled') return self::STATE_CANCELLED;
                if ($norm === 'on hold' || $norm === 'pending') return self::STATE_ON_HOLD;
                if ($norm === 'pending assignment') return self::STATE_ASSIGNED;
                if ($norm === 'reopened') return self::STATE_REOPENED;
                return self::STATE_OPEN;
        }
    }

    /**
     * Resolve target state from user input, action name, or status ID.
     */
    /**
     * Where an On Hold ticket resumes to (spec 0038 AC-28). The same rule lives in
     * employee-service's TicketStateMachine (AC-29).
     *   held from Pending Assignment (10) -> Assigned (status 10)
     *   held from Pending Evaluation (6)  -> In Progress (Employee-owned), status 6 restored
     *   otherwise                         -> In Progress with the previous owner (today's rule)
     */
    public function resolveResumeTarget($ticket): string
    {
        $heldFrom = $ticket ? (int) ($ticket->held_from_status_ID ?? 0) : 0;
        if ($heldFrom === self::STATUS_ID_OPEN) {
            return self::STATE_OPEN;
        }
        if ($heldFrom === self::STATUS_ID_PENDING_ASSIGNMENT) {
            return self::STATE_ASSIGNED;
        }
        if ($heldFrom === self::STATUS_ID_PENDING_EVALUATION) {
            return self::STATE_IN_PROGRESS_EMPLOYEE;
        }
        $prev = $ticket ? ($ticket->previous_in_progress_owner ?? $ticket->in_progress_owner) : null;
        return $prev === self::OWNER_CS ? self::STATE_IN_PROGRESS_CS : self::STATE_IN_PROGRESS_EMPLOYEE;
    }

    public function resolveTargetState(string|int $target, $ticket = null, array $context = []): string
    {
        // A custom status target ("custom:<id>") resolves to the system state it works like.
        // Custom names are never accepted as targets, only their stable keys.
        if (CustomTicketStatusService::isKey($target)) {
            return $this->resolveCustomTarget((string) $target, $ticket, $context)['state'];
        }

        if (is_numeric($target)) {
            $id = (int) $target;
            switch ($id) {
                case self::STATUS_ID_OPEN:
                    return self::STATE_OPEN;
                case self::STATUS_ID_IN_PROGRESS:
                    if (($context['owner'] ?? null) === self::OWNER_CS || ($ticket && $ticket->in_progress_owner === self::OWNER_CS)) {
                        return self::STATE_IN_PROGRESS_CS;
                    }
                    return self::STATE_IN_PROGRESS_EMPLOYEE;
                case self::STATUS_ID_RESOLVED:
                    return self::STATE_RESOLVED;
                case self::STATUS_ID_CLOSED:
                    return self::STATE_CLOSED;
                case self::STATUS_ID_REOPENED:
                    return self::STATE_REOPENED;
                case self::STATUS_ID_ESCALATED:
                    return self::STATE_ESCALATED;
                case self::STATUS_ID_DISCARDED:
                    return self::STATE_CANCELLED;
                case self::STATUS_ID_PENDING_ASSIGNMENT:
                    return self::STATE_ASSIGNED;
                case self::STATUS_ID_ON_HOLD:
                case self::STATUS_ID_PENDING:
                    return self::STATE_ON_HOLD;
                case self::STATUS_ID_PENDING_EVALUATION:
                    return self::STATE_IN_PROGRESS_EMPLOYEE;
                default:
                    return self::STATE_OPEN;
            }
        }

        $str = trim((string) $target);
        $lower = strtolower($str);

        // Actions
        if ($lower === 'reopen') return self::STATE_REOPENED;
        if ($lower === 'assign') return self::STATE_ASSIGNED;
        if ($lower === 'reassign' || $lower === 'reassign_request') return self::STATE_REASSIGNED;
        if ($lower === 'accept') return self::STATE_IN_PROGRESS_EMPLOYEE;
        if ($lower === 'hold') return self::STATE_ON_HOLD;
        if ($lower === 'resume') {
            return $this->resolveResumeTarget($ticket);
        }
        if ($lower === 'resolve') return self::STATE_RESOLVED;
        if ($lower === 'close') return self::STATE_CLOSED;
        if ($lower === 'escalate' || $lower === 'escalated') return self::STATE_ESCALATED;
        if ($lower === 'cancel' || $lower === 'discard') return self::STATE_CANCELLED;

        // Exact names
        foreach ([
            self::STATE_OPEN,
            self::STATE_IN_PROGRESS_CS,
            self::STATE_ASSIGNED,
            self::STATE_REASSIGNED,
            self::STATE_IN_PROGRESS_EMPLOYEE,
            self::STATE_RESOLVED,
            self::STATE_CLOSED,
            self::STATE_REOPENED,
            self::STATE_ON_HOLD,
            self::STATE_CANCELLED,
            self::STATE_ESCALATED,
        ] as $canonical) {
            if (strtolower($canonical) === $lower) {
                return $canonical;
            }
        }

        // Substring / fuzzy match
        if (str_contains($lower, 'cs') && str_contains($lower, 'progress')) {
            return self::STATE_IN_PROGRESS_CS;
        }
        if (str_contains($lower, 'employee') && str_contains($lower, 'progress')) {
            return self::STATE_IN_PROGRESS_EMPLOYEE;
        }
        if (str_contains($lower, 'hold') || str_contains($lower, 'pending')) {
            return self::STATE_ON_HOLD;
        }

        return $str;
    }

    /**
     * Parse a "custom:<id>" target into its base system state and the active custom row.
     * An In Progress based status lands on the In Progress row of the ticket's owner.
     *
     * @return array{state: string, row: array}
     * @throws CustomStatusUnavailableException when the key is malformed, unknown or archived
     */
    public function resolveCustomTarget(string $target, $ticket = null, array $context = []): array
    {
        $id = CustomTicketStatusService::parseKey($target);
        $row = $id !== null ? app(CustomTicketStatusService::class)->findActive($id) : null;
        if (!$row) {
            throw new CustomStatusUnavailableException();
        }

        if ($row['base_state'] === CustomStatusLabel::BASE_ON_HOLD) {
            return ['state' => self::STATE_ON_HOLD, 'row' => $row];
        }

        $owner = $context['owner'] ?? ($ticket->in_progress_owner ?? null);
        return [
            'state' => $owner === self::OWNER_CS ? self::STATE_IN_PROGRESS_CS : self::STATE_IN_PROGRESS_EMPLOYEE,
            'row' => $row,
        ];
    }

    /**
     * The matrix key a ticket currently sits on: "custom:<id>" while a label shows (read time
     * rule), otherwise its base state. Used for the matrix check and error messages.
     */
    public function resolveStatusKey($ticket): string
    {
        if (is_numeric($ticket)) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticket)->first();
        }
        $label = CustomStatusLabel::forTicket($ticket);
        return $label ? CustomTicketStatusService::keyFor($label['id']) : $this->resolveState($ticket);
    }

    /** The name staff see for a matrix key: the custom name, or the state name itself. */
    public function statusDisplayName(string $key): string
    {
        $id = CustomTicketStatusService::parseKey($key);
        if ($id === null) {
            return $key;
        }
        $row = app(CustomTicketStatusService::class)->findActive($id);
        return $row ? $row['name'] : $key;
    }

    /**
     * The separate matrix step for custom statuses: the key must be in the allowed list of the
     * ticket's current base state, read from the live rules only (never the defaults).
     *
     * @throws InvalidTicketTransitionException when the cell is blocked
     * @throws \App\Exceptions\CustomStatusRulesUnavailableException when the rules cannot load
     */
    public function assertCustomAllowed(object $ticket, string $currentState, int $customStatusId): void
    {
        $rules = TicketConfigurationService::fetchTransitionsConfigStrict();
        $allowed = (array) ($rules[$currentState]['allowed'] ?? []);
        $key = CustomTicketStatusService::keyFor($customStatusId);
        if (in_array($key, $allowed, true)) {
            return;
        }

        $from = $this->statusDisplayName($this->resolveStatusKey($ticket));
        $to = $this->statusDisplayName($key);
        throw new InvalidTicketTransitionException(
            $from,
            $to,
            [],
            "Transition from '{$from}' to '{$to}' is not permitted by the Transition Matrix."
        );
    }

    /**
     * Who may set or change a label on this ticket:
     *   On Hold based                     CS and Admin (employees go through a hold request)
     *   In Progress based, CS owned       CS and Admin
     *   In Progress based, Employee owned the assigned employee, CS and Admin
     */
    public function canChangeLabel(object $ticket, $actor): bool
    {
        if (!$actor || $actor instanceof \App\Models\Client) {
            return false;
        }
        if (RoleHelper::isCsOrAdmin($actor)) {
            return true;
        }

        $statusId = (int) ($ticket->ticket_status_ID ?? 0);
        if ($statusId !== self::STATUS_ID_IN_PROGRESS || ($ticket->in_progress_owner ?? null) === self::OWNER_CS) {
            return false;
        }

        $empId = (int) ($actor->emp_id ?? 0);
        return $empId > 0 && DB::table('ticket_assignments')
            ->where('ticket_ID', $ticket->ticket_ID)
            ->where('employee_ID', $empId)
            ->whereNull('completed_at')
            ->exists();
    }

    /**
     * Switch the label inside one base (In Progress to Diagnosing, On Hold to Pending Parts, or
     * back to the plain base with null). Only the label changes: status, owner, SLA and
     * assignment stay as they are, and no notification is sent.
     */
    public function changeLabel(int|object $ticket, ?int $customStatusId, $actor): array
    {
        $ticketId = is_numeric($ticket) ? (int) $ticket : (int) $ticket->ticket_ID;
        $record = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$record) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        $statusId = (int) $record->ticket_status_ID;
        $ticketBase = null;
        if (CustomStatusLabel::baseMatches(CustomStatusLabel::BASE_ON_HOLD, $statusId)) {
            $ticketBase = CustomStatusLabel::BASE_ON_HOLD;
        } elseif (CustomStatusLabel::baseMatches(CustomStatusLabel::BASE_IN_PROGRESS, $statusId)) {
            $ticketBase = CustomStatusLabel::BASE_IN_PROGRESS;
        }
        $currentState = $this->resolveState($record);

        if ($ticketBase === null) {
            throw new InvalidTicketTransitionException(
                $currentState,
                $customStatusId ? $this->statusDisplayName(CustomTicketStatusService::keyFor($customStatusId)) : $currentState,
                [],
                'A status label can only be set while a ticket is In Progress or On Hold.'
            );
        }

        if (!$this->canChangeLabel($record, $actor)) {
            return ['status' => 403, 'data' => [
                'message' => 'You do not have permission to change the status of this ticket.',
                'code' => 'FORBIDDEN',
            ]];
        }

        $currentLabel = CustomStatusLabel::forTicket($record);
        $currentLabelId = $currentLabel['id'] ?? null;

        $row = null;
        if ($customStatusId !== null) {
            $row = app(CustomTicketStatusService::class)->findActive($customStatusId);
            if (!$row || $row['base_state'] !== $ticketBase) {
                throw new CustomStatusUnavailableException();
            }
        }

        // Picking the label the ticket already shows does nothing.
        if ($customStatusId === $currentLabelId) {
            return ['status' => 200, 'data' => [
                'message' => 'The ticket already has this status.',
                'ticket' => $record,
                'state' => $currentState,
                'custom_status' => $currentLabel,
                'transitioned' => false,
            ]];
        }

        // Clearing back to the plain base is always allowed; anything else obeys the matrix.
        if ($customStatusId !== null) {
            $this->assertCustomAllowed($record, $currentState, $customStatusId);
        }

        [$actorId, $actorType] = $this->actorIdentity($actor);
        $startedAt = now()->startOfSecond();
        $baseName = app(CustomTicketStatusService::class)->baseLabel($ticketBase);
        $fromLabel = $currentLabel['name'] ?? $baseName;
        $toLabel = $row['name'] ?? $baseName;

        DB::transaction(function () use ($ticketId, $customStatusId, $currentLabelId, $fromLabel, $toLabel, $ticketBase, $actorId, $actorType) {
            if ($customStatusId !== null) {
                // Waits for a concurrent archive, then refuses an archived status.
                $locked = DB::table('custom_ticket_statuses')->where('id', $customStatusId)->lockForUpdate()->first();
                if (!$locked || $locked->archived_at !== null) {
                    throw new CustomStatusUnavailableException();
                }
            }

            DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                'custom_status_id' => $customStatusId,
                'updated_at' => now(),
            ]);

            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => 'custom_status_change',
                'event_type' => 'custom_status_change',
                'action_by_ID' => $actorId,
                'actor_type' => $actorType,
                'actor_role' => $actorType === 'system' ? null : $actorType,
                'before_state' => json_encode(['custom_status' => $currentLabelId ? $fromLabel : null]),
                'after_state' => json_encode(['custom_status' => $customStatusId ? $toLabel : null]),
                // Names are stored at write time so the timeline keeps them after a rename or archive.
                'details' => json_encode([
                    'from_label' => $fromLabel,
                    'to_label' => $toLabel,
                    'from_custom_status_id' => $currentLabelId,
                    'to_custom_status_id' => $customStatusId,
                    'base_state' => $ticketBase,
                ]),
                'is_system' => $actorType === 'system' ? 1 : 0,
                'is_internal' => 0,
                'created_at' => now(),
            ]);
        });

        $this->cacheService->clearTicketCaches($ticketId);

        $fresh = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $label = CustomStatusLabel::forTicket($fresh);

        try {
            $this->notificationService->broadcastTicketChange('custom_status_changed', $ticketId, [
                'state' => $currentState,
                'custom_status' => $label,
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to broadcast custom status change for ticket {$ticketId}: " . $e->getMessage());
        }

        try {
            app(CustomerStatusNotifier::class)->scheduleCustomStatusFor(
                $ticketId,
                $fromLabel,
                $toLabel,
                (string) $actorType,
                (int) $actorId,
                $startedAt
            );
        } catch (\Throwable $e) {
            Log::warning("Failed to schedule custom status notification for ticket {$ticketId}: " . $e->getMessage());
        }

        return ['status' => 200, 'data' => [
            'message' => "Ticket status changed to '{$toLabel}'.",
            'ticket' => $fresh,
            'state' => $currentState,
            'custom_status' => $label,
            'transitioned' => true,
        ]];
    }

    /**
     * Retrieve the list of permitted next statuses from the current status.
     */
    /**
     * Targets that only make sense from certain states, whatever the Transition Matrix says. The
     * matrix cannot enable any other source.
     * - Open: initial state only; nothing moves a ticket back to it.
     * - Reopened: needs a finished ticket.
     * - Reassigned: needs an employee already on the ticket.
     * - Resolved: needs someone to have worked the ticket.
     * - On Hold/Pending: resume goes back to the held state (Open, Assigned, or In Progress),
     *   so holding from anywhere else would resume into an invalid state.
     * - Escalated: only active work can be escalated, never a finished ticket.
     * - Cancelled (discard): only while no employee has been delegated, i.e. still with CS.
     */
    public const TARGET_ALLOWED_SOURCES = [
        self::STATE_OPEN => [],
        self::STATE_REOPENED => [self::STATE_CLOSED, self::STATE_RESOLVED],
        self::STATE_REASSIGNED => [self::STATE_ASSIGNED, self::STATE_IN_PROGRESS_EMPLOYEE, self::STATE_ESCALATED],
        self::STATE_RESOLVED => [self::STATE_IN_PROGRESS_CS, self::STATE_IN_PROGRESS_EMPLOYEE, self::STATE_ESCALATED],
        self::STATE_ON_HOLD => [self::STATE_OPEN, self::STATE_IN_PROGRESS_CS, self::STATE_ASSIGNED, self::STATE_REASSIGNED, self::STATE_IN_PROGRESS_EMPLOYEE],
        self::STATE_ESCALATED => [self::STATE_OPEN, self::STATE_IN_PROGRESS_CS, self::STATE_ASSIGNED, self::STATE_REASSIGNED, self::STATE_IN_PROGRESS_EMPLOYEE],
        self::STATE_CANCELLED => [self::STATE_OPEN, self::STATE_IN_PROGRESS_CS],
    ];

    /**
     * Sources whose next state is fixed: a Closed ticket only moves on by reopening, which is the
     * path that enforces the reopen window.
     */
    public const SOURCE_ALLOWED_TARGETS = [
        self::STATE_CLOSED => [self::STATE_REOPENED],
    ];

    /** False when the target can never follow the source (see the two maps above). */
    public static function isStructurallyPossible(string $fromState, string $toState): bool
    {
        if (isset(self::SOURCE_ALLOWED_TARGETS[$fromState])
            && !in_array($toState, self::SOURCE_ALLOWED_TARGETS[$fromState], true)) {
            return false;
        }

        if (!isset(self::TARGET_ALLOWED_SOURCES[$toState])) {
            return true;
        }

        return in_array($fromState, self::TARGET_ALLOWED_SOURCES[$toState], true);
    }

    public function getAllowedTransitions(string $currentState): array
    {
        $rules = TicketConfigurationService::getTransitionsConfig();
        $allowed = isset($rules[$currentState]['allowed'])
            ? (array) $rules[$currentState]['allowed']
            : (TicketConfigurationService::DEFAULT_TRANSITIONS[$currentState]['allowed'] ?? []);

        return array_values(array_filter(
            $allowed,
            fn ($target) => !is_string($target) || self::isStructurallyPossible($currentState, $target)
        ));
    }

    /**
     * Determine if a transition is permitted.
     *
     * The superadmin Transition Matrix (configuration "transitions") is the source of
     * truth for every editable state. Only system rules that are not editable in the
     * matrix are hardcoded here: Cancelled is terminal, On Hold resumes contextually,
     * Reopened routes to CS automatically, and rejected proof returns to In Progress.
     * Staying in the same state (e.g. reassigning an Assigned ticket) is not a transition.
     */
    public function canTransition(string $fromState, string $toState, array $context = []): bool
    {
        if ($fromState === self::STATE_CANCELLED) {
            return false;
        }

        if ($fromState === $toState) {
            return true;
        }

        // Structurally impossible pairs (e.g. Open -> Resolved) stay refused even if the
        // Transition Matrix configuration lists them.
        if (!self::isStructurallyPossible($fromState, $toState)) {
            return false;
        }

        // Contextual resume from On Hold/Pending (non-editable in the matrix)
        if ($fromState === self::STATE_ON_HOLD) {
            // Not Cancelled: a held ticket may already be delegated, and discard is only allowed
            // before delegation (Open or In Progress (CS-owned)).
            return in_array($toState, [
                self::STATE_OPEN,
                self::STATE_ASSIGNED,
                self::STATE_IN_PROGRESS_CS,
                self::STATE_IN_PROGRESS_EMPLOYEE,
            ], true);
        }

        // Reopened rule: Reopened automatically transitions to In Progress (CS-owned)
        if ($fromState === self::STATE_REOPENED && $toState === self::STATE_IN_PROGRESS_CS) {
            return true;
        }

        // Rejected proof returns the ticket to In Progress
        if (!empty($context['proof_rejected']) && in_array($toState, [
            self::STATE_IN_PROGRESS_EMPLOYEE,
            self::STATE_IN_PROGRESS_CS,
        ], true)) {
            return true;
        }

        $allowed = $this->getAllowedTransitions($fromState);
        return in_array($toState, $allowed, true);
    }

    /**
     * Validate an attempted state transition and throw an InvalidTicketTransitionException if rejected.
     */
    public function validateTransition($ticket, string $fromState, string $toState, array $context = []): void
    {
        if (is_numeric($ticket)) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticket)->first();
        }

        // 1. Terminal status check
        if ($fromState === self::STATE_CANCELLED) {
            throw new InvalidTicketTransitionException(
                $fromState,
                $toState,
                [],
                "Cannot transition ticket from terminal status 'Cancelled'. No further transitions are permitted."
            );
        }

        // 2. Reopening validation (Closed or Resolved -> Reopened / In Progress CS-owned)
        if ($toState === self::STATE_REOPENED || ($toState === self::STATE_IN_PROGRESS_CS && in_array($fromState, [self::STATE_CLOSED, self::STATE_RESOLVED], true))) {
            if (!in_array($fromState, [self::STATE_CLOSED, self::STATE_RESOLVED], true)) {
                throw new InvalidTicketTransitionException(
                    $fromState,
                    $toState,
                    $this->getAllowedTransitions($fromState),
                    "Cannot reopen ticket: Tickets can only be reopened from 'Closed' or 'Resolved' status (current status is '{$fromState}')."
                );
            }

            $windowConfig = TicketConfigurationService::getWindowConfig();
            if (!($windowConfig['reopenEnabled'] ?? true)) {
                throw new InvalidTicketTransitionException(
                    $fromState,
                    $toState,
                    [],
                    'Cannot reopen ticket: Reopening tickets is disabled by administrative operational policy.'
                );
            }

            $reopenDays = (int) ($windowConfig['reopenWindowDays'] ?? 2);
            $allowedHours = $reopenDays * 24;
            $cutoffTime = $ticket && $ticket->closed_at
                ? Carbon::parse($ticket->closed_at)
                : ($ticket && $ticket->resolved_at ? Carbon::parse($ticket->resolved_at) : null);

            if ($cutoffTime && $cutoffTime->diffInHours(now()) > $allowedHours) {
                $dayLabel = $reopenDays === 1 ? '1 day' : "{$reopenDays} days";
                throw new InvalidTicketTransitionException(
                    $fromState,
                    $toState,
                    [],
                    "Cannot reopen ticket: More than {$dayLabel} ({$allowedHours} hours) have passed since resolution/closure."
                );
            }

            return;
        }

        // 3. Contextual resume check for On Hold/Pending
        if ($fromState === self::STATE_ON_HOLD) {
            $validResumes = [
                self::STATE_OPEN,
                self::STATE_ASSIGNED,
                self::STATE_IN_PROGRESS_CS,
                self::STATE_IN_PROGRESS_EMPLOYEE,
            ];
            if (!in_array($toState, $validResumes, true)) {
                throw new InvalidTicketTransitionException(
                    $fromState,
                    $toState,
                    $validResumes,
                    "Cannot transition ticket on hold to '{$toState}'. Tickets on hold can only resume to 'Open', 'Assigned', 'In Progress (CS-owned)' or 'In Progress (Employee-owned)'."
                );
            }
            return;
        }

        // Contextual proof rejection / pending evaluation transition
        if (
            (!empty($context['proof_rejected']) || ($ticket && (int)($ticket->ticket_status_ID ?? 0) === self::STATUS_ID_PENDING_EVALUATION))
            && in_array($toState, [self::STATE_IN_PROGRESS_EMPLOYEE, self::STATE_IN_PROGRESS_CS], true)
        ) {
            return;
        }

        // 4. Standard transition table validation
        if (!$this->canTransition($fromState, $toState, $context)) {
            $allowed = $this->getAllowedTransitions($fromState);
            throw new InvalidTicketTransitionException($fromState, $toState, $allowed);
        }
    }

    /**
     * Apply a state transition to a ticket, ensuring validation, DB update, audit logging,
     * cache invalidation, and real-time broadcasting.
     */
    public function applyTransition(
        int|object $ticket,
        string|int $targetStateOrAction,
        array $context = [],
        $actor = null
    ): array {
        $ticketId = is_numeric($ticket) ? (int)$ticket : (int)$ticket->ticket_ID;
        // Notifications are stored with second precision, so compare from the start of this second.
        $transitionStartedAt = now()->startOfSecond();
        $ticketRecord = DB::table('tickets')->where('ticket_ID', $ticketId)->first();

        if (!$ticketRecord) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        $currentState = $this->resolveState($ticketRecord);

        // A "custom:<id>" target, or a base action with context custom_status_id, also sets the
        // label. Every existing check below runs on the base target only, exactly as before.
        if (CustomTicketStatusService::isKey($targetStateOrAction)) {
            $custom = $this->resolveCustomTarget((string) $targetStateOrAction, $ticketRecord, $context);
            $context['custom_status_id'] = $custom['row']['id'];
            $resolvedTargetState = $custom['state'];
        } else {
            $resolvedTargetState = $this->resolveTargetState($targetStateOrAction, $ticketRecord, $context);
        }
        $customStatusId = !empty($context['custom_status_id']) ? (int) $context['custom_status_id'] : null;
        $customRow = null;
        if ($customStatusId !== null) {
            $customRow = app(CustomTicketStatusService::class)->findActive($customStatusId);
            if (!$customRow || !CustomTicketStatusService::stateHasBase($resolvedTargetState, $customRow['base_state'])) {
                throw new CustomStatusUnavailableException();
            }
        }

        // Crucial requirement: Reopened tickets automatically transition to In Progress (CS-owned)
        if ($resolvedTargetState === self::STATE_REOPENED) {
            $resolvedTargetState = self::STATE_IN_PROGRESS_CS;
        }

        // If target is already current state and no internal ownership changes, no-op
        if ($currentState === $resolvedTargetState && empty($context['force'])) {
            return [
                'status' => 200,
                'data' => [
                    'message' => "Ticket is already in state '{$currentState}'.",
                    'ticket' => $ticketRecord,
                    'state' => $currentState,
                    'transitioned' => false,
                ],
            ];
        }

        // Validate the attempted transition
        $this->validateTransition($ticketRecord, $currentState, $resolvedTargetState, $context);

        // The separate matrix step for a custom target, from the current base state's row.
        if ($customStatusId !== null) {
            $this->assertCustomAllowed($ticketRecord, $currentState, $customStatusId);
        }

        // Determine actor details without default fallback to 1
        $actorType = 'employee';
        $actorId = 0;
        if (is_array($actor)) {
            $actorType = $actor['type'] ?? 'employee';
            $actorId = (int) ($actor['id'] ?? $actor['emp_id'] ?? 0);
        } elseif ($actor instanceof \App\Models\Client || ($actor->role ?? '') === 'customer') {
            $actorType = 'customer';
            $actorId = (int) ($actor->id ?? $actor->client_id ?? 0);
        } elseif ($actor && (isset($actor->emp_id) || isset($actor->id))) {
            $actorId = (int) ($actor->emp_id ?? $actor->id);
            $roleClean = strtolower(str_replace([' ', '_', '-'], '', (string) ($actor->role ?? '')));
            if (in_array($roleClean, ['superadmin', 'admin', 'cs', 'customerservice'], true)) {
                $actorType = $roleClean;
            } else {
                $actorType = 'employee';
            }
        } else {
            $actorType = 'system';
            $actorId = 0;
        }

        $updateFields = [
            'updated_at' => now(),
            // Only a custom target sets the label; every other move clears it.
            'custom_status_id' => $customStatusId,
        ];

        // Leaving On Hold (resume or cancel): clear held_from_status_ID and hold_reason
        if ($currentState === self::STATE_ON_HOLD) {
            $updateFields['held_from_status_ID'] = null;
            $updateFields['hold_reason'] = null;
        }

        $auditAction = 'status_transition';
        $auditDetails = [
            'from_state' => $currentState,
            'to_state' => $resolvedTargetState,
            'action' => is_string($targetStateOrAction) ? $targetStateOrAction : 'transition',
        ];
        if ($customRow) {
            $auditDetails['custom_status_id'] = $customRow['id'];
            $auditDetails['to_label'] = $customRow['name'];
        }
        $previousLabel = CustomStatusLabel::forTicket($ticketRecord);
        if ($previousLabel) {
            $auditDetails['from_label'] = $previousLabel['name'];
        }
        if (!empty($context['custom_status_note'])) {
            $auditDetails['custom_status_note'] = $context['custom_status_note'];
        }

        // Map resolvedTargetState to database fields
        switch ($resolvedTargetState) {
            case self::STATE_OPEN:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_OPEN;
                $updateFields['in_progress_owner'] = null;
                $auditAction = ($currentState === self::STATE_ON_HOLD) ? 'resume' : 'create';
                break;

            case self::STATE_ASSIGNED:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_PENDING_ASSIGNMENT;
                $updateFields['in_progress_owner'] = null;
                if (!empty($context['assigned_to'])) {
                    $updateFields['assigned_to'] = $context['assigned_to'];
                }
                $auditAction = ($currentState === self::STATE_ON_HOLD) ? 'resume' : 'assign';
                break;

            case self::STATE_REASSIGNED:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_PENDING_ASSIGNMENT;
                $auditAction = 'reassign';
                break;

            case self::STATE_IN_PROGRESS_CS:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_IN_PROGRESS;
                $updateFields['in_progress_owner'] = self::OWNER_CS;
                // If reopened, unassign and clear timestamps
                if (in_array($currentState, [self::STATE_CLOSED, self::STATE_RESOLVED, self::STATE_REOPENED], true)) {
                    $updateFields['assigned_to'] = null;
                    $updateFields['resolved_at'] = null;
                    $updateFields['closed_at'] = null;
                    $updateFields['proof_rejected'] = false;
                    $updateFields['rejection_reason'] = null;
                    $auditAction = 'reopen';
                    $auditDetails['message'] = 'Ticket reopened and routed automatically to Customer Service (CS-owned).';
                    if (!empty($context['reason'])) {
                        $auditDetails['reason'] = $context['reason'];
                    }
                } elseif ($currentState === self::STATE_ON_HOLD) {
                    $auditAction = 'resume';
                } else {
                    $auditAction = 'in_progress';
                }
                break;

            case self::STATE_IN_PROGRESS_EMPLOYEE:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_IN_PROGRESS;
                $updateFields['in_progress_owner'] = self::OWNER_EMPLOYEE;
                if ($currentState === self::STATE_ASSIGNED) {
                    $auditAction = 'accept';
                } elseif ($currentState === self::STATE_ON_HOLD) {
                    // AC-28: a ticket held from Pending Evaluation resumes to Pending Evaluation.
                    // Proof attachments and proof_rejected are left untouched.
                    if ((int) ($ticketRecord->held_from_status_ID ?? 0) === self::STATUS_ID_PENDING_EVALUATION) {
                        $updateFields['ticket_status_ID'] = self::STATUS_ID_PENDING_EVALUATION;
                    }
                    $auditAction = 'resume';
                } else {
                    $auditAction = 'in_progress';
                }
                break;

            case self::STATE_ON_HOLD:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_ON_HOLD;
                $updateFields['held_from_status_ID'] = (int) $ticketRecord->ticket_status_ID;
                $updateFields['hold_reason'] = $context['reason'] ?? null;
                // Save previous owner so contextual resume knows where to return
                $updateFields['previous_in_progress_owner'] = $ticketRecord->in_progress_owner
                    ?? ((int) $ticketRecord->ticket_status_ID === self::STATUS_ID_OPEN ? self::OWNER_CS : self::OWNER_EMPLOYEE);
                $updateFields['in_progress_owner'] = null;
                $auditAction = 'hold';
                if (!empty($context['reason'])) {
                    $auditDetails['reason'] = $context['reason'];
                }
                break;

            case self::STATE_RESOLVED:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_RESOLVED;
                $updateFields['in_progress_owner'] = null;
                $updateFields['resolved_at'] = now();
                $auditAction = 'resolve';
                break;

            case self::STATE_CLOSED:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_CLOSED;
                $updateFields['in_progress_owner'] = null;
                if (!$ticketRecord->resolved_at) {
                    $updateFields['resolved_at'] = now();
                }
                $updateFields['closed_at'] = now();
                $auditAction = 'close';
                // CS resolve remarks (required when CS resolves from the Incoming modal).
                if (!empty($context['reason'])) {
                    $auditDetails['reason'] = $context['reason'];
                }
                break;

            case self::STATE_CANCELLED:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_DISCARDED;
                $updateFields['in_progress_owner'] = null;
                $auditAction = 'cancel';
                // Why it was cancelled (Duplicate, Spam, ...); the timeline shows it.
                if (!empty($context['reason'])) {
                    $auditDetails['reason'] = $context['reason'];
                }
                break;

            case self::STATE_ESCALATED:
                $updateFields['ticket_status_ID'] = self::STATUS_ID_ESCALATED;
                $updateFields['in_progress_owner'] = null;
                $auditAction = 'escalate';
                break;
        }

        if (array_key_exists('priority_ID', $context) && $context['priority_ID'] !== null) {
            $updateFields['priority_ID'] = $context['priority_ID'];
        }

        // AC-29: a resume is audit logged with from On Hold and to the restored status.
        if ($auditAction === 'resume' && isset($updateFields['ticket_status_ID'])) {
            $auditDetails['from_status'] = 'On Hold';
            $auditDetails['to_status'] = DB::table('ticket_statuses')
                ->where('ticket_status_ID', $updateFields['ticket_status_ID'])
                ->value('status_name');
            $auditDetails['held_from_status_ID'] = $ticketRecord->held_from_status_ID ?? null;
        }

        // Execute database updates inside transaction
        $fromStatusId = (int) $ticketRecord->ticket_status_ID;
        DB::transaction(function () use (
            $ticketId,
            &$updateFields,
            $auditAction,
            $actorId,
            $actorType,
            &$auditDetails,
            $resolvedTargetState,
            $currentState,
            $context,
            $fromStatusId
        ) {
            // Checked again under a row lock so a concurrent archive cannot bring the label back.
            if (!empty($updateFields['custom_status_id'])) {
                $locked = DB::table('custom_ticket_statuses')
                    ->where('id', $updateFields['custom_status_id'])
                    ->lockForUpdate()
                    ->first();
                if (!$locked || $locked->archived_at !== null) {
                    if (!empty($context['custom_status_fallback'])) {
                        $updateFields['custom_status_id'] = null;
                        unset($auditDetails['custom_status_id'], $auditDetails['to_label']);
                        $auditDetails['custom_status_note'] = 'requested status no longer available';
                    } else {
                        throw new CustomStatusUnavailableException();
                    }
                }
            }

            DB::table('tickets')->where('ticket_ID', $ticketId)->update($updateFields);

            // Spec 0039: assignment period history, in this same transaction (AC-21).
            $periods = app(AssignmentPeriodRecorder::class);
            if (isset($updateFields['ticket_status_ID'])) {
                // AC-3: Resolved, Closed or Discarded ends every holding period.
                $periods->releaseForStatus((int) $ticketId, (int) $updateFields['ticket_status_ID']);
            }
            if ($auditAction === 'accept' && $actorId > 0) {
                // AC-2: an employee accepting through the transition endpoint.
                $periods->accept((int) $ticketId, (int) $actorId);
            }

            // 1. Leaving On Hold -> resume SLA clock
            if ($currentState === self::STATE_ON_HOLD) {
                $this->slaService->resumeClock($ticketId);
            }

            // The escalation countdown follows the same status move: On Hold pauses it, back to
            // Escalated resumes it, any other exit from Escalated ends it.
            if (isset($updateFields['ticket_status_ID'])) {
                $isStaffActor = $actorId > 0 && !in_array(strtolower((string) $actorType), ['customer', 'client', 'system'], true);
                try {
                    app(EscalationStepUpService::class)->onStatusChanged(
                        (int) $ticketId,
                        $fromStatusId,
                        (int) $updateFields['ticket_status_ID'],
                        $isStaffActor ? (int) $actorId : null
                    );
                } catch (\Throwable $e) {
                    // The scheduler's recheck brings the timer in line if this hook ever fails.
                    Log::warning("Escalation step up hook failed for ticket {$ticketId}: " . $e->getMessage());
                }
            }

            // 2. Entering On Hold -> pause SLA clock and write internal note
            if ($resolvedTargetState === self::STATE_ON_HOLD) {
                $this->slaService->pauseClock($ticketId);

                $reason = $context['reason'] ?? null;
                if ($reason) {
                    $isStaff = in_array(strtolower($actorType), ['employee', 'admin', 'superadmin', 'cs', 'customerservice'], true);
                    // An approved hold request carries the requesting employee's reason: the note is theirs.
                    $noteAuthorId = (int) ($context['hold_reason_author_id'] ?? 0) ?: $actorId;
                    if ($isStaff && $noteAuthorId > 0) {
                        DB::table('internal_notes')->insert([
                            'ticket_id' => $ticketId,
                            'employee_id' => $noteAuthorId,
                            'note' => 'Hold reason: ' . $reason,
                            'created_at' => now(),
                            'updated_at' => now(),
                        ]);
                    } else {
                        Log::warning("Skipped internal_notes insert for ticket {$ticketId} on hold: non-staff or invalid actor (actor_type: {$actorType}, actorId: {$actorId})");
                    }
                }
            }

            // 3. Reopening -> soft-end existing ticket_assignments (do NOT delete) and recalculate SLA
            if ($resolvedTargetState === self::STATE_IN_PROGRESS_CS && in_array($currentState, [self::STATE_CLOSED, self::STATE_RESOLVED, self::STATE_REOPENED], true)) {
                DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->whereNull('completed_at')
                    ->update([
                        'assignment_status' => 'reopened_unassigned',
                        'completed_at' => now(),
                        'updated_at' => now(),
                    ]);

                try {
                    $this->slaService->recalculateForReopen($ticketId);
                } catch (\Throwable $e) {
                    Log::warning("SLA recalculateForReopen failed for ticket {$ticketId}: " . $e->getMessage());
                }
            }

            // 4. Record SLA resolution triggers
            if ($resolvedTargetState === self::STATE_RESOLVED || $resolvedTargetState === self::STATE_CLOSED) {
                try {
                    $this->slaService->recordResolution($ticketId, now());
                } catch (\Throwable $e) {
                    Log::warning("SLA recordResolution failed for ticket {$ticketId}: " . $e->getMessage());
                }
            }

            if ($resolvedTargetState === self::STATE_IN_PROGRESS_EMPLOYEE && $currentState === self::STATE_ASSIGNED) {
                try {
                    $this->slaService->recordFirstResponse($ticketId, now());
                } catch (\Throwable $e) {}
            }

            // 5. Insert audit log with structured timeline attributes
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => $auditAction,
                'event_type' => in_array($auditAction, ['hold', 'resume', 'reopen', 'close', 'resolve', 'cancel'], true) ? $auditAction : 'status_change',
                'action_by_ID' => $actorId,
                'actor_type' => $actorType,
                'actor_role' => in_array(strtolower($actorType), ['employee', 'superadmin', 'admin', 'cs', 'systemadministrator', 'itadmin'], true) ? $actorType : null,
                'before_state' => json_encode(['state' => $currentState]),
                'after_state' => json_encode(['state' => $resolvedTargetState]),
                'details' => json_encode($auditDetails),
                'is_system' => ($actorType === 'system') ? 1 : 0,
                'is_internal' => ($resolvedTargetState === self::STATE_ON_HOLD) ? 1 : 0,
                'created_at' => now(),
            ]);

            // 6. Spec 0048: close hold requests in this same transaction.
            //    Entering On Hold approves the pending request (AC-10 via request, AC-13 via a
            //    direct hold); approving a request that is no longer pending throws and rolls
            //    everything back (AC-17). Any other transition cancels it (AC-16).
            $holdRequests = app(HoldRequestRecorder::class);
            if ($resolvedTargetState === self::STATE_ON_HOLD) {
                $holdRequests->closeForHold(
                    (int) $ticketId,
                    !empty($context['hold_request_id']) ? (int) $context['hold_request_id'] : null,
                    (int) $actorId,
                    (string) $actorType,
                    $context['hold_request_note'] ?? null
                );
            } else {
                $holdRequests->cancelForTransition((int) $ticketId, $updateFields['ticket_status_ID'] ?? null);
            }
        });

        // Cache invalidation (with the ticket id, so the customer's counts key is deleted directly)
        $this->cacheService->clearTicketCaches((int) $ticketId);

        // Broadcast real-time change event
        try {
            $this->notificationService->broadcastTicketChange('status_changed', $ticketId, [
                'state' => $resolvedTargetState,
                'ticket_status_ID' => $updateFields['ticket_status_ID'] ?? null,
                'in_progress_owner' => $updateFields['in_progress_owner'] ?? null,
                'custom_status' => CustomStatusLabel::forTicket(DB::table('tickets')->where('ticket_ID', $ticketId)->first()),
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to broadcast ticket change for ticket {$ticketId}: " . $e->getMessage());
        }

        // Tell the customer about a status they can see, unless the action already did.
        try {
            app(CustomerStatusNotifier::class)->scheduleFor($ticketId, $currentState, $resolvedTargetState, (string) $actorType, $transitionStartedAt, (int) $actorId);
        } catch (\Throwable $e) {
            Log::warning("Failed to schedule the customer status notification for ticket {$ticketId}: " . $e->getMessage());
        }

        // Tell PRS about tickets it raised. Queued, so a port-forwarded PRS that is slow or down
        // never stalls the transition, and the push is retried instead of lost. The job no-ops for
        // tickets of any other origin, so there is nothing to check here.
        try {
            \App\Jobs\NotifyPrsTicketStatusChanged::dispatch((int) $ticketId);
        } catch (\Throwable $e) {
            Log::warning("Failed to queue the PRS status callback for ticket {$ticketId}: " . $e->getMessage());
        }

        $freshTicket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();

        return [
            'status' => 200,
            'data' => [
                'message' => "Ticket state transitioned to '{$resolvedTargetState}'.",
                'ticket' => $freshTicket,
                'state' => $resolvedTargetState,
                'in_progress_owner' => $freshTicket->in_progress_owner,
                'custom_status' => CustomStatusLabel::forTicket($freshTicket),
                'transitioned' => true,
            ],
        ];
    }

    /**
     * [actor id, actor type] in the same shape applyTransition writes to the audit log.
     */
    protected function actorIdentity($actor): array
    {
        if (is_array($actor)) {
            return [(int) ($actor['id'] ?? $actor['emp_id'] ?? 0), $actor['type'] ?? 'employee'];
        }
        if ($actor instanceof \App\Models\Client || ($actor->role ?? '') === 'customer') {
            return [(int) ($actor->id ?? $actor->client_id ?? 0), 'customer'];
        }
        if ($actor && (isset($actor->emp_id) || isset($actor->id))) {
            $roleClean = strtolower(str_replace([' ', '_', '-'], '', (string) ($actor->role ?? '')));
            $type = in_array($roleClean, ['superadmin', 'admin', 'cs', 'customerservice'], true) ? $roleClean : 'employee';
            return [(int) ($actor->emp_id ?? $actor->id), $type];
        }
        return [0, 'system'];
    }
}
