<?php

namespace App\Http\Controllers;

use App\Models\Client;
use App\Services\FeedbackNotificationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * POST /tickets/{ticketId}/feedback-received
 *
 * Called by analytics-service with the customer's own token right after it saves (or edits) the
 * customer's feedback, so the staff who worked the ticket are notified.
 */
class TicketFeedbackNotificationController extends Controller
{
    public function __construct(private readonly FeedbackNotificationService $feedback)
    {
    }

    public function store(Request $request, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user instanceof Client) {
            return response()->json(['message' => 'Only the customer can report their feedback.'], 403);
        }

        $validated = $request->validate([
            'rating' => 'nullable|numeric|min:0|max:5',
            'updated' => 'sometimes|boolean',
        ]);

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket || !$this->feedback->customerMayReport($ticket, (int) $user->id)) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $notified = $this->feedback->notify(
            $ticket,
            isset($validated['rating']) ? (float) $validated['rating'] : null,
            (bool) ($validated['updated'] ?? false)
        );

        return response()->json(['notified' => count($notified)]);
    }
}
