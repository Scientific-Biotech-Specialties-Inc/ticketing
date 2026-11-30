<?php

namespace App\Http\Controllers;

use App\Rules\NoMarkup;
use App\Services\BranchAdminEscalationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The branch admin's escalations page: the queue of their branch, and sending an escalation back down.
 * Reassigning goes through employee-service; resolving and closing through the usual ticket endpoints.
 */
class BranchAdminEscalationController extends Controller
{
    public function __construct(protected BranchAdminEscalationService $escalations)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $admin = $this->escalations->branchAdmin($request->user());
        if (!$admin) {
            return response()->json(['message' => 'Only a branch admin can view branch escalations.', 'code' => 'NOT_BRANCH_ADMIN'], 403);
        }

        $tab = $request->query('tab', BranchAdminEscalationService::TAB_OPEN);
        if (!in_array($tab, [BranchAdminEscalationService::TAB_OPEN, BranchAdminEscalationService::TAB_HANDLED], true)) {
            return response()->json([
                'message' => 'The tab must be open or handled.',
                'errors' => ['tab' => ['The tab must be open or handled.']],
            ], 422);
        }

        return response()->json($this->escalations->queue($admin, $tab));
    }

    public function returnTicket(Request $request, int $ticketId): JsonResponse
    {
        $admin = $this->escalations->branchAdmin($request->user());
        if (!$admin) {
            return response()->json(['message' => 'Only a branch admin can return an escalation.', 'code' => 'NOT_BRANCH_ADMIN'], 403);
        }

        $validated = $request->validate([
            'target' => ['required', 'in:' . BranchAdminEscalationService::TARGET_TEAM_LEAD . ',' . BranchAdminEscalationService::TARGET_CS],
            'note' => ['required', 'string', 'min:10', 'max:1000', new NoMarkup()],
        ]);

        $result = $this->escalations->returnTicket($ticketId, $admin, $validated['target'], trim($validated['note']));

        return response()->json($result['data'], $result['status']);
    }
}
