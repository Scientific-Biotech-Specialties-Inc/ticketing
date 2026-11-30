<?php

namespace App\Http\Controllers;

use App\Services\CustomTicketStatusService;
use App\Services\TicketStateMachine;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Custom ticket statuses: superadmin management, the staff picker list, and the label switch on
 * a ticket. Thin: request shape here, every rule in CustomTicketStatusService and
 * TicketStateMachine::changeLabel().
 */
class CustomTicketStatusController extends Controller
{
    use AuthorizesSuperAdmin;

    public function __construct(
        protected CustomTicketStatusService $statuses,
        protected TicketStateMachine $stateMachine
    ) {
    }

    /** GET /superadmin/custom-statuses */
    public function index(Request $request): JsonResponse
    {
        if ($deny = $this->denyUnlessSuperAdmin($request)) {
            return $deny;
        }

        return response()->json([
            'data' => $this->statuses->listForSuperAdmin($request->boolean('include_archived')),
        ]);
    }

    /** POST /superadmin/custom-statuses */
    public function store(Request $request): JsonResponse
    {
        if ($deny = $this->denyUnlessSuperAdmin($request)) {
            return $deny;
        }
        $validated = $request->validate([
            'name' => 'required|string|max:60',
            'color_code' => 'required|string|max:7',
            'base_state' => 'required|string|in:on_hold,in_progress',
            'sort_order' => 'nullable|integer|min:0|max:100000',
        ]);

        $result = $this->statuses->create($validated, $request->user());

        return response()->json([
            'message' => 'Custom status created.',
            'data' => $result['status'],
            'transitions' => $result['transitions'],
        ], 201);
    }

    /** PUT /superadmin/custom-statuses/{id} */
    public function update(Request $request, int $id): JsonResponse
    {
        if ($deny = $this->denyUnlessSuperAdmin($request)) {
            return $deny;
        }
        $request->validate([
            'name' => 'sometimes|string|max:60',
            'color_code' => 'sometimes|string|max:7',
            'sort_order' => 'sometimes|nullable|integer|min:0|max:100000',
        ]);

        // base_state is passed through so the service can refuse it with a clear message.
        $input = $request->only(['name', 'color_code', 'sort_order', 'base_state']);

        return response()->json([
            'message' => 'Custom status updated.',
            'data' => $this->statuses->update($id, $input, $request->user()),
        ]);
    }

    /** PUT /superadmin/custom-statuses/order */
    public function reorder(Request $request): JsonResponse
    {
        if ($deny = $this->denyUnlessSuperAdmin($request)) {
            return $deny;
        }
        $validated = $request->validate([
            'ids' => 'present|array|max:20',
            'ids.*' => 'integer|min:1',
        ]);

        return response()->json([
            'message' => 'Custom status order saved.',
            'data' => $this->statuses->reorder($validated['ids'], $request->user()),
        ]);
    }

    /** DELETE /superadmin/custom-statuses/{id} (archives it) */
    public function destroy(Request $request, int $id): JsonResponse
    {
        if ($deny = $this->denyUnlessSuperAdmin($request)) {
            return $deny;
        }

        return response()->json($this->statuses->archive($id, $request->user()));
    }

    /** GET /custom-statuses: active rows for staff pickers. */
    public function active(Request $request): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }
        if ($user instanceof \App\Models\Client) {
            return response()->json(['message' => 'Access denied.'], 403);
        }

        // allowed_from: for each system state, the custom ids the matrix allows moving into, so
        // pickers can filter without reading the transition rules themselves.
        $rules = \App\Services\TicketConfigurationService::getTransitionsConfig();
        $allowedFrom = [];
        foreach (CustomTicketStatusService::SYSTEM_ORDER as $state) {
            $allowedFrom[$state] = $this->statuses->allowedIdsFrom($rules, $state);
        }

        return response()->json([
            'data' => $this->statuses->active(),
            'allowed_from' => $allowedFrom,
        ]);
    }

    /** POST /tickets/{ticketId}/custom-status: switch the label inside the ticket's base. */
    public function change(Request $request, int $ticketId): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }
        $validated = $request->validate([
            'custom_status_id' => 'present|nullable|integer|min:1',
        ]);
        $id = $validated['custom_status_id'] !== null ? (int) $validated['custom_status_id'] : null;

        $result = $this->stateMachine->changeLabel($ticketId, $id, $user);

        return response()->json($result['data'], $result['status']);
    }
}
