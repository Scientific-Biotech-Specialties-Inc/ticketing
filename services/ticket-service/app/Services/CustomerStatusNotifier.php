<?php

namespace App\Services;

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

    public function __construct(private readonly TicketNotificationService $notifications)
    {
    }

    /** The label the customer sees for a state, or null for an internal step. */
    public static function label(string $state): ?string
    {
        return self::LABELS[$state] ?? null;
    }

    /**
     * Queue the customer message for after the response. Nothing is sent when the customer made
     * the change, or when the customer facing label does not change (e.g. CS hands the in progress
     * work to an engineer).
     */
    public function scheduleFor(int $ticketId, string $fromState, string $toState, string $actorType, \DateTimeInterface $startedAt): void
    {
        $toLabel = self::label($toState);
        if ($toLabel === null || self::label($fromState) === $toLabel || $actorType === 'customer') {
            return;
        }

        app()->terminating(function () use ($ticketId, $toLabel, $startedAt) {
            try {
                $this->send($ticketId, $toLabel, $startedAt);
            } catch (\Throwable $e) {
                Log::warning("Customer status notification failed for ticket {$ticketId}: " . $e->getMessage());
            }
        });
    }

    public function send(int $ticketId, string $label, \DateTimeInterface $startedAt): void
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket || (bool) ($ticket->is_internal ?? false) || empty($ticket->created_by)) {
            return;
        }

        $alreadyTold = DB::table('notifications')
            ->where('ticket_id', $ticketId)
            ->where('recipient_type', 'client')
            ->where('created_at', '>=', $startedAt)
            ->exists();
        if ($alreadyTold) {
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
        $data = ['ticket_id' => $ticketId, 'ticket_ref' => $ref, 'type' => 'status_changed', 'status' => $label];
        if ($label === 'Closed') {
            // Opens the closed ticket's page with its feedback section (customer portal route).
            $data['type'] = 'feedback_request';
            $data['link'] = "/history/{$ticketId}?feedback=1";
        }

        $this->notifications->notifyCustomer((int) $ticket->created_by, $title, $message, $ticketId, $data, 'status_update');

        $category = DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '';
        $priority = DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '';
        $this->notifications->sendCustomerEmail(
            (int) $ticket->created_by,
            $title,
            $message,
            $ticketId,
            (string) $ticket->title,
            $category,
            $priority,
            $eventKey
        );
    }
}
