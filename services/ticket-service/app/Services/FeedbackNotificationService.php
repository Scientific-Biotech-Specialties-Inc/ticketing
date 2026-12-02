<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;

/**
 * Tells the staff who worked a ticket that its customer left (or edited) feedback.
 *
 * Recipients, all limited to the ticket's own branch:
 *   - every employee assigned to the ticket, current or past
 *   - the team leads and branch admins of the ticket's escalation chain
 *   - the CS staff of the branch, plus Head of CS
 *
 * Feedback is stored by analytics-service, which calls this after a save. The same event for the
 * same ticket within a minute is ignored, so a retried call does not notify everyone twice.
 */
class FeedbackNotificationService
{
    public const TYPE = 'feedback_received';

    private const CS_ROLES = ['customer service', 'cs', 'customer support'];

    private const HEAD_OF_CS_ROLES = ['head of cs', 'head of customer service'];

    public function __construct(
        private readonly TicketNotificationService $notifications,
        private readonly EscalationChain $chain,
        private readonly SLAService $sla,
    ) {
    }

    /**
     * Whether this customer may report feedback on the ticket: the creator, or an account of the
     * creator's hospital, on a Resolved or Closed customer ticket.
     */
    public function customerMayReport(object $ticket, int $clientId): bool
    {
        if ((bool) ($ticket->is_internal ?? false) || empty($ticket->created_by)) {
            return false;
        }

        $creator = (int) $ticket->created_by;
        if ($creator !== $clientId && !in_array($clientId, app(HospitalScope::class)->activeMemberIds($creator), true)) {
            return false;
        }

        $status = strtolower((string) DB::table('ticket_statuses')
            ->where('ticket_status_ID', $ticket->ticket_status_ID)
            ->value('status_name'));

        return in_array($status, ['resolved', 'closed'], true);
    }

    /**
     * Notify the ticket's staff. Returns the employee ids notified (empty when it was a repeat).
     *
     * @return int[]
     */
    public function notify(object $ticket, ?float $rating, bool $updated = false): array
    {
        $ticketId = (int) $ticket->ticket_ID;

        $recent = DB::table('notifications')
            ->where('ticket_id', $ticketId)
            ->where('recipient_type', 'employee')
            ->where('title', $this->title($updated))
            ->where('created_at', '>=', now()->subMinute())
            ->exists();
        if ($recent) {
            return [];
        }

        $ids = $this->recipientIds($ticket);
        $ref = TicketNumberGeneratorService::refFor($ticketId);
        $ratingText = $rating !== null ? ' (' . rtrim(rtrim(number_format($rating, 1), '0'), '.') . '/5)' : '';
        $message = $updated
            ? "The customer updated their feedback on ticket {$ref}{$ratingText}."
            : "The customer submitted feedback on ticket {$ref}{$ratingText}.";
        $data = [
            'ticket_id' => $ticketId,
            'ticket_ref' => $ref,
            'type' => self::TYPE,
            'rating' => $rating,
            'updated' => $updated,
        ];

        foreach ($ids as $empId) {
            $this->notifications->notifyRecipient($empId, 'employee', $this->title($updated), $message, $ticketId, $data, 'status_update');
        }

        return $ids;
    }

    /** @return int[] */
    public function recipientIds(object $ticket): array
    {
        $ticketId = (int) $ticket->ticket_ID;

        $assignees = DB::table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->pluck('employee_ID')
            ->map(fn ($id) => (int) $id)
            ->all();
        if (!empty($ticket->assigned_to)) {
            $assignees[] = (int) $ticket->assigned_to;
        }

        $branchId = $this->sla->ticketBranchId($ticket);
        $cs = DB::table('employees')
            ->where('is_active', 1)
            ->where(function ($q) use ($branchId) {
                // CS staff of the ticket's branch (the main branch also covers staff with no branch)...
                $q->where(function ($inner) use ($branchId) {
                    $inner->whereRaw('LOWER(TRIM(COALESCE(role, ""))) IN (?, ?, ?)', self::CS_ROLES)
                        ->where(function ($b) use ($branchId) {
                            $b->where('branch_id', $branchId);
                            if ($branchId === 1) {
                                $b->orWhereNull('branch_id')->orWhere('branch_id', 0);
                            }
                        });
                })
                // ...and Head of CS, who oversees every branch.
                    ->orWhereRaw('LOWER(TRIM(COALESCE(role, ""))) IN (?, ?)', self::HEAD_OF_CS_ROLES);
            })
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();

        $ids = array_merge(
            $assignees,
            $this->chain->teamLeadIds($ticket),
            // Branch admins on leave still get this informational notice to read on return.
            $this->chain->branchAdminIds($ticket, true),
            $cs,
        );
        $ids = array_values(array_unique(array_filter($ids)));

        // Only active employees.
        return empty($ids) ? [] : DB::table('employees')
            ->whereIn('emp_id', $ids)
            ->where('is_active', 1)
            ->orderBy('emp_id')
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    private function title(bool $updated): string
    {
        return $updated ? 'Customer Feedback Updated' : 'Customer Feedback Received';
    }
}
