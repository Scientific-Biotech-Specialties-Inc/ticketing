<?php

namespace App\Http\Controllers;

use App\Rules\NoMarkup;
use App\Services\EscalationChain;
use App\Services\EscalationStepUpService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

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
        $department = trim((string) $request->query('department', ''));

        return response()->json($this->chain->preview($ticket, $employeeIds, $department !== '' ? $department : null));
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

    /**
     * The team lead an escalated ticket went to takes it over and works it themself.
     */
    public function takeOver(Request $request, \App\Services\TeamLeadTakeoverService $takeover, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user || empty($user->emp_id)) {
            return response()->json(['message' => 'Only staff can take over tickets.'], 403);
        }

        $result = $takeover->takeOver($ticketId, $user);

        return response()->json($result['data'], $result['status']);
    }

    /**
     * A team lead on the escalation countdown takes ownership, so it never moves to the branch admin.
     */
    public function acknowledge(Request $request, EscalationStepUpService $stepUp, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user || empty($user->emp_id)) {
            return response()->json(['message' => 'Only staff can acknowledge escalations.'], 403);
        }

        $result = $stepUp->acknowledge($ticketId, $user);

        return response()->json($result['data'], $result['status']);
    }

    /**
     * The latest escalation countdown of a ticket, or null. Staff only: customers never see it.
     */
    public function timer(Request $request, EscalationStepUpService $stepUp, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user || empty($user->emp_id)) {
            return response()->json(['message' => 'Only staff can view escalation countdowns.'], 403);
        }

        if (!DB::table('tickets')->where('ticket_ID', $ticketId)->exists()) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        return response()->json($stepUp->timerPayload($ticketId, (int) $user->emp_id));
    }
}
