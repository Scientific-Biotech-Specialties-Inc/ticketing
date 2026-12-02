<?php

namespace App\Http\Controllers;

use App\Services\HospitalDirectoryService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;

/**
 * Internal only hospital endpoints (X-Internal-Secret) used by ticket-service and
 * messaging-service to scope customers to their hospital and to build the superadmin directory.
 */
class InternalHospitalController extends Controller
{
    public function __construct(private readonly HospitalDirectoryService $hospitals)
    {
    }

    /** GET /api/internal/customers/{id}/hospital */
    public function hospital(int $id): JsonResponse
    {
        $result = $this->hospitals->hospitalOf($id);

        return $result === null
            ? response()->json(['message' => 'Customer not found.'], 404)
            : response()->json($result);
    }

    /** POST /api/internal/organizations/for-clients  { client_ids: [..] } */
    public function forClients(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'client_ids' => 'present|array',
            'client_ids.*' => 'integer|min:1',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        return response()->json(['data' => $this->hospitals->organizationsForClients((array) $request->input('client_ids', []))]);
    }

    /** POST /api/internal/organizations/directory  { search?, ids?, page, per_page, status?, sort? } */
    public function directory(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'search' => 'nullable|string|max:255',
            'ids' => 'nullable|array',
            'ids.*' => 'integer|min:1',
            'page' => 'nullable|integer|min:1',
            'per_page' => 'nullable|integer|min:1|max:100',
            'status' => 'nullable|in:active,inactive,all',
            'sort' => 'nullable|in:recent,name_asc,name_desc',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        $ids = $request->input('ids');

        return response()->json($this->hospitals->directory(
            $request->input('search'),
            is_array($ids) ? $ids : null,
            (int) $request->input('page', 1),
            (int) $request->input('per_page', 10),
            $request->input('status'),
            $request->input('sort'),
        ));
    }

    /** PATCH /api/internal/organizations/{id}/status  { active: bool } */
    public function organizationStatus(Request $request, int $id): JsonResponse
    {
        $validator = Validator::make($request->all(), ['active' => 'required|boolean']);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        $result = $this->hospitals->setOrganizationStatus($id, $request->boolean('active'));

        return $result === null
            ? response()->json(['message' => 'Hospital not found.'], 404)
            : response()->json($result);
    }

    /** DELETE /api/internal/organizations/{id} : only a deactivated hospital; removes its accounts too. */
    public function destroyOrganization(int $id): JsonResponse
    {
        $result = $this->hospitals->deleteOrganization($id);

        return match ($result['status']) {
            'deleted' => response()->json($result),
            'not_found' => response()->json(['message' => 'Hospital not found.'], 404),
            'active' => response()->json(['code' => 'hospital_active', 'message' => 'Deactivate the hospital before deleting it.'], 409),
            default => response()->json(['code' => 'hospital_in_use', 'message' => 'The hospital still has records that point at its accounts.'], 409),
        };
    }

    /** PATCH /api/internal/customers/{id}/status  { active: bool } */
    public function status(Request $request, int $id): JsonResponse
    {
        $validator = Validator::make($request->all(), ['active' => 'required|boolean']);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        $result = $this->hospitals->setStatus($id, $request->boolean('active'));

        return $result === null
            ? response()->json(['message' => 'Customer not found.'], 404)
            : response()->json($result);
    }

    private function invalid(array $errors): JsonResponse
    {
        return response()->json(['message' => 'Validation failed.', 'errors' => $errors], 422);
    }
}
