<?php

namespace App\Http\Controllers;

use App\Services\EmployeeLeaveService;
use Illuminate\Http\Request;

class EmployeeLeaveController extends Controller
{
    public function __construct(protected EmployeeLeaveService $leaves) {}

    /**
     * GET /employee/leave-requests
     */
    public function myRequests(Request $request)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $result = $this->leaves->myRequests($user);
        return response()->json($result['data'], $result['status']);
    }

    /**
     * POST /employee/leave-requests
     */
    public function store(Request $request)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $validated = $request->validate([
            'leave_type' => ['required', 'string', 'in:' . implode(',', EmployeeLeaveService::LEAVE_TYPES)],
            'start_date' => ['required', 'date_format:Y-m-d'],
            'end_date' => ['required', 'date_format:Y-m-d', 'after_or_equal:start_date'],
            'reason' => ['required', 'string', 'max:500', new \App\Rules\NoMarkup()],
        ]);

        $result = $this->leaves->submit($user, $validated);
        return response()->json($result['data'], $result['status']);
    }

    /**
     * POST /employee/leave-requests/{id}/cancel
     */
    public function cancel(Request $request, int $id)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $result = $this->leaves->cancel($user, $id);
        return response()->json($result['data'], $result['status']);
    }

    /**
     * GET /leave-requests
     */
    public function index(Request $request)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $status = $request->query('status');
        $result = $this->leaves->listForApprover($user, is_string($status) ? $status : null);
        return response()->json($result['data'], $result['status']);
    }

    /**
     * POST /leave-requests/{id}/respond
     */
    public function respond(Request $request, int $id)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $validated = $request->validate([
            'action' => ['required', 'string', 'in:approve,reject'],
            'decision_note' => ['nullable', 'string', 'max:500', new \App\Rules\NoMarkup()],
        ]);

        $result = $this->leaves->respond(
            $user,
            $id,
            $validated['action'],
            $validated['decision_note'] ?? null
        );
        return response()->json($result['data'], $result['status']);
    }
}
