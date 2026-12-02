<?php

namespace App\Http\Controllers;

use App\Services\LeaveHandoverService;
use Illuminate\Http\Request;

/**
 * Handover of a leaver's open tickets. Identity and scope come from the verified token only;
 * the service decides who is a handover actor.
 */
class LeaveHandoverController extends Controller
{
    public function __construct(protected LeaveHandoverService $handovers) {}

    /**
     * GET /leave-requests/{id}/handover
     */
    public function show(Request $request, int $id)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $result = $this->handovers->show($user, $id);

        return response()->json($result['data'], $result['status']);
    }

    /**
     * POST /leave-requests/{id}/handover
     */
    public function store(Request $request, int $id)
    {
        $user = $request->user();
        if (!$user || $user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $validated = $request->validate([
            'items' => ['required', 'array', 'min:1', 'max:100'],
            'items.*.ticket_id' => ['required', 'integer', 'min:1'],
            'items.*.action' => ['required', 'string', 'in:' . implode(',', LeaveHandoverService::ACTIONS)],
            'items.*.employee_ids' => ['required_if:items.*.action,reassign', 'array'],
            'items.*.employee_ids.*' => ['integer', 'min:1'],
            'items.*.override_reason' => ['nullable', 'string', 'min:10', 'max:500', new \App\Rules\NoMarkup()],
        ]);

        $result = $this->handovers->apply($user, $id, $validated['items']);

        return response()->json($result['data'], $result['status']);
    }
}
