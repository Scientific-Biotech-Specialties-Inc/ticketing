<?php

namespace App\Http\Controllers;

use App\Rules\NoMarkup;
use App\Services\EscalationChain;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class EscalationController extends Controller
{
    public function __construct(protected EscalationChain $chain)
    {
    }

    /**
     * Who an escalation would reach: team leads per department, then the branch admin.
     * Optional employee_ids (comma separated) previews employees CS is about to assign.
     */
    public function preview(Request $request, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user || empty($user->emp_id)) {
            return response()->json(['message' => 'Only staff can preview escalations.'], 403);
        }

        $ticket = \Illuminate\Support\Facades\DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $raw = $request->query('employee_ids');
        $employeeIds = $raw === null ? null : array_map('intval', array_filter(explode(',', (string) $raw), 'strlen'));

        return response()->json($this->chain->preview($ticket, $employeeIds));
    }

    /**
     * The team lead a ticket was escalated to passes it on to the branch admin.
     */
    public function toBranchAdmin(Request $request, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user || empty($user->emp_id)) {
            return response()->json(['message' => 'Only staff can escalate tickets.'], 403);
        }

        $validated = $request->validate([
            'reason' => ['required', 'string', 'min:10', 'max:1000', new NoMarkup()],
        ]);

        $result = $this->chain->escalateToBranchAdmin($ticketId, $user, trim($validated['reason']));

        return response()->json($result['data'], $result['status']);
    }
}
