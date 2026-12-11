<?php

namespace App\Services;

use App\Jobs\DispatchNotificationJob;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Tells the customer when their ticket moves to a status they can see (in progress, on hold,
 * resolved, closed, cancelled). Called for every state machine transition, so close, hold, resume
 * and resolve are all covered without each action having to remember it.
 *
 * Several actions already send their own customer message (for example resolve with proof).
 * To avoid a duplicate, the message is sent after the request finishes and skipped when a
 * customer notification for the ticket was already written since the transition started.
 */
class CustomerStatusNotifier
{
    /** Customer facing label per state. States not listed (Open, Escalated) are internal steps. */
    private const LABELS = [
        TicketStateMachine::STATE_IN_PROGRESS_CS => 'In Progress',
        TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE => 'In Progress',
        TicketStateMachine::STATE_ASSIGNED => 'In Progress',
        TicketStateMachine::STATE_REASSIGNED => 'In Progress',
        TicketStateMachine::STATE_ON_HOLD => 'On Hold',
        TicketStateMachine::STATE_RESOLVED => 'Resolved',
        TicketStateMachine::STATE_CLOSED => 'Closed',
        TicketStateMachine::STATE_CANCELLED => 'Cancelled',
    ];

    private const EVENT_KEYS = [
        'Resolved' => 'ticket_resolved',
        'Closed' => 'ticket_closed',
    ];

    /**
     * Ticket IDs whose status notifications and emails were already dispatched synchronously by the
     * calling action so the terminating hook does not send duplicate emails when channel='email'.
     *
     * @var array<int, bool>
     */
    private static array $handledTickets = [];

    public function __construct(private readonly TicketNotificationService $notifications)
    {
    }

    /** Mark this ticket's current transition as already notified and emailed by the action. */
    public function markHandled(int $ticketId): void
    {
        self::$handledTickets[$ticketId] = true;
    }

    /** The label the customer sees for a state, or null for an internal step. */
    public static function label(string $state): ?string
    {
        return self::LABELS[$state] ?? null;
    }

    /**
     * Queue the status notification and email for after the response. Nothing is sent to the
     * customer when the customer made the change, or when the customer-facing label stays the same.
     */
    public function scheduleFor(
        int $ticketId,
        string $fromState,
        string $toState,
        string $actorType,
        \DateTimeInterface $startedAt,
        int $actorId = 0
    ): void {
        self::$handledTickets[$ticketId] = false;

        $toLabel = self::label($toState);
        if ($toLabel === null || self::label($fromState) === $toLabel || $actorType === 'customer') {
            return;
        }

        $previousLabel = self::label($fromState);

        app()->terminating(function () use ($ticketId, $toLabel, $startedAt, $actorId, $previousLabel) {
            if (self::$handledTickets[$ticketId] ?? false) {
                unset(self::$handledTickets[$ticketId]);
                return;
            }
            try {
                DispatchNotificationJob::dispatch(
                    'dispatchStatusNotification',
                    [$ticketId, $toLabel, $startedAt->format('Y-m-d H:i:s'), $actorId, $previousLabel]
                );
            } catch (\Throwable $e) {
                Log::warning("Customer status notification failed for ticket {$ticketId}: " . $e->getMessage());
            }
        });
    }

    /**
     * Queue notifications and emails when a custom status label changes within the same base state.
     */
    public function scheduleCustomStatusFor(
        int $ticketId,
        string $fromLabel,
        string $toLabel,
        string $actorType,
        int $actorId,
        \DateTimeInterface $startedAt
    ): void {
        self::$handledTickets[$ticketId] = false;

        if ($actorType === 'customer' || $fromLabel === $toLabel) {
            return;
        }

        app()->terminating(function () use ($ticketId, $fromLabel, $toLabel, $startedAt, $actorId) {
            if (self::$handledTickets[$ticketId] ?? false) {
                unset(self::$handledTickets[$ticketId]);
                return;
            }
            try {
                DispatchNotificationJob::dispatch(
                    'dispatchStatusNotification',
                    [$ticketId, $toLabel, $startedAt->format('Y-m-d H:i:s'), $actorId, $fromLabel]
                );
            } catch (\Throwable $e) {
                Log::warning("Custom status notification failed for ticket {$ticketId}: " . $e->getMessage());
            }
        });
    }

    public function send(
        int $ticketId,
        string $label,
        \DateTimeInterface|string $startedAt,
        int $actorId = 0,
        ?string $previousLabel = null
    ): void {
        if (self::$handledTickets[$ticketId] ?? false) {
            unset(self::$handledTickets[$ticketId]);
            return;
        }

        $startedAt = $startedAt instanceof \DateTimeInterface ? $startedAt : Carbon::parse($startedAt);

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return;
        }

        $ref = TicketNumberGeneratorService::refFor($ticketId);
        $title = $label === 'Closed' ? 'Ticket Closed: Submit Your Feedback' : "Ticket {$label}";
        $message = match ($label) {
            'Closed' => "Your ticket {$ref} has been closed. Tap to submit your feedback and tell us how we did.",
            'Resolved' => "Your ticket {$ref} has been resolved.",
            'On Hold' => "Your ticket {$ref} is on hold. We will continue as soon as possible.",
            'Cancelled' => "Your ticket {$ref} has been cancelled.",
            default => "Your ticket {$ref} is now {$label}.",
        };
        $eventKey = self::EVENT_KEYS[$label] ?? 'ticket_status_changed';
        $statusData = array_filter([
            'ticket_status' => $label,
            'previous_status' => $previousLabel,
        ], fn ($v) => $v !== null && $v !== '');
        $data = array_merge([
            'ticket_id' => $ticketId,
            'ticket_ref' => $ref,
            'type' => 'status_changed',
            'status' => $label,
        ], $statusData);
        if ($label === 'Closed') {
            // Opens the closed ticket's page with its feedback section (customer portal route).
            $data['type'] = 'feedback_request';
            $data['link'] = "/history/{$ticketId}?feedback=1";
        }

        $context = $this->notifications->ticketEmailContext($ticket);
        $isInternal = (bool) ($ticket->is_internal ?? false);
        $requesterEmpId = $isInternal && !empty($ticket->requested_by) ? (int) $ticket->requested_by : 0;

        if ($isInternal) {
            if ($requesterEmpId > 0 && $requesterEmpId !== $actorId && !$this->employeeAlreadyNotified($ticketId, $requesterEmpId, $startedAt)) {
                $this->notifications->notifyRecipient($requesterEmpId, 'employee', $title, $message, $ticketId, $data, 'status_update');
                $this->notifications->sendTicketEmail(
                    $requesterEmpId,
                    $title,
                    $message,
                    $ticketId,
                    (string) $ticket->title,
                    $context['category'],
                    $context['priority'],
                    $eventKey,
                    $statusData
                );
            }
        } elseif (!empty($ticket->created_by)) {
            $alreadyTold = DB::table('notifications')
                ->where('ticket_id', $ticketId)
                ->where('recipient_type', 'client')
                ->where('created_at', '>=', $startedAt)
                ->exists();
            if (!$alreadyTold) {
                $this->notifications->notifyCustomer((int) $ticket->created_by, $title, $message, $ticketId, $data, 'status_update');
                $this->notifications->sendCustomerEmail(
                    (int) $ticket->created_by,
                    $title,
                    $message,
                    $ticketId,
                    (string) $ticket->title,
                    $context['category'],
                    $context['priority'],
                    $eventKey,
                    $statusData
                );
            }
        }

        // Notify and email assigned employees when staff changes a ticket status (e.g. Close, Cancel).
        $assigneeIds = $this->assignedEmployeeIds($ticket, $actorId, $requesterEmpId);
        if (!empty($assigneeIds)) {
            $staffTitle = "Assigned Ticket {$label}";
            $staffMessage = "Ticket {$ref} assigned to you is now {$label}.";
            $staffData = $data;
            if ($staffData['type'] === 'feedback_request') {
                $staffData['type'] = 'ticket_closed';
            }
            unset($staffData['link']);

            foreach ($assigneeIds as $empId) {
                if ($this->employeeAlreadyNotified($ticketId, $empId, $startedAt)) {
                    continue;
                }
                $this->notifications->notifyRecipient($empId, 'employee', $staffTitle, $staffMessage, $ticketId, $staffData, 'status_update');
                $this->notifications->sendTicketEmail(
                    $empId,
                    $staffTitle,
                    $staffMessage,
                    $ticketId,
                    (string) $ticket->title,
                    $context['category'],
                    $context['priority'],
                    $eventKey,
                    $statusData
                );
            }
        }
    }

    private function employeeAlreadyNotified(int $ticketId, int $empId, \DateTimeInterface $startedAt): bool
    {
        return DB::table('notifications')
            ->where('ticket_id', $ticketId)
            ->where('recipient_type', 'employee')
            ->where('recipient_id', $empId)
            ->where('created_at', '>=', $startedAt)
            ->exists();
    }

    /**
     * Collect active assigned employee IDs excluding the acting staff member and already-notified requester.
     *
     * @return array<int, int>
     */
    private function assignedEmployeeIds(object $ticket, int $actorId, int $requesterEmpId): array
    {
        $ids = [];
        if (!empty($ticket->assigned_to)) {
            $ids[] = (int) $ticket->assigned_to;
        }

        $rows = DB::table('ticket_assignments')
            ->where('ticket_ID', (int) $ticket->ticket_ID)
            ->whereNull('completed_at')
            ->where('assignment_status', '!=', 'department_closed')
            ->pluck('employee_ID');

        foreach ($rows as $id) {
            $ids[] = (int) $id;
        }

        return array_values(array_unique(array_filter(
            $ids,
            fn (int $id) => $id > 0 && $id !== $actorId && $id !== $requesterEmpId
        )));
    }
}
