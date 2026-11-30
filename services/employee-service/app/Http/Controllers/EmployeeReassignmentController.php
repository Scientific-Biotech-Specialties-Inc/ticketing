<?php

namespace App\Http\Controllers;

use App\Services\EmployeeReassignmentService;
use Illuminate\Http\Request;

class EmployeeReassignmentController extends Controller
{
    protected EmployeeReassignmentService $reassignmentService;

    public function __construct(EmployeeReassignmentService $reassignmentService)
    {
        $this->reassignmentService = $reassignmentService;
    }

    public function reassignRequest(Request $request, int $ticketId)
    {
        $validated = $request->validate([
            'reason' => ['required', 'string', new \App\Rules\NoMarkup()],
        ]);

        $rawReason = trim($validated['reason']);
        $reason = mb_strtoupper(mb_substr($rawReason, 0, 1)) . mb_substr($rawReason, 1);

        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $result = $this->reassignmentService->submitRequest($ticketId, $user->emp_id, $reason);
        return response()->json($result['data'], $result['status']);
    }

    public function reassignRespond(Request $request, int $ticketId)
    {
        $rules = [
            'action' => ['required', 'string', 'in:approve,deny'],
        ];

        $user = $request->user();
        $role = strtolower(trim((string) ($user->role ?? '')));
        $dept = strtolower(trim((string) ($user->department ?? '')));
        $isCS = in_array($role, ['customer service', 'customer support', 'cs', 'head of cs', 'head of customer service', 'cs_manager', 'admin', 'superadmin', 'super admin'])
            || in_array($dept, ['customer service', 'customer support']);
        // The team lead of the requesting employee's department may decide as well.
        $isTeamLead = !$isCS && $user && !empty($user->emp_id)
            && $this->reassignmentService->isTeamLeadForPendingRequest($ticketId, (int) $user->emp_id);
        if (!$user || (!$isCS && !$isTeamLead)) {
            return response()->json(['message' => 'Forbidden'], 403);
        }

        if ($request->input('action') === 'approve') {
            $rules['new_employee_id'] = ['nullable', 'integer', 'exists:employees,emp_id'];
            // CS may hand the ticket to several employees at once.
            $rules['new_employee_ids'] = ['nullable', 'array'];
            $rules['new_employee_ids.*'] = ['integer', 'distinct', 'exists:employees,emp_id'];
        } else {
            $rules['reason'] = ['nullable', 'string'];
        }

        $validated = $request->validate($rules);

        // A team lead hands the ticket to someone in their own department; it never goes back to CS
        // from here, so approving needs at least one replacement.
        if ($isTeamLead && $validated['action'] === 'approve') {
            $error = $this->reassignmentService->teamLeadReplacementError((int) $user->emp_id, $validated);
            if ($error !== null) {
                return response()->json($error, 422);
            }
        }

        $result = $this->reassignmentService->respondToRequest($ticketId, $validated, $user->emp_id);
        return response()->json($result['data'], $result['status']);
    }

    public function reassignmentRequests(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $status = $request->query('status');
        $requests = $this->reassignmentService->listRequests($user, $status);

        return response()->json([
            'requests' => $requests,
        ]);
    }

    public function getReassignmentRequests(Request $request)
    {
        return $this->reassignmentRequests($request);
    }
}
