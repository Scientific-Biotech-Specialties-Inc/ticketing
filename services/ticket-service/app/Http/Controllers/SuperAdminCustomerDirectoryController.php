<?php

namespace App\Http\Controllers;

use App\Exceptions\CustomerServiceUnavailableException;
use App\Exceptions\HospitalRuleException;
use App\Services\CustomerDirectoryService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;

/**
 * Super Admin customer directory: one row per hospital, the hospital drawer (equipment, contracts,
 * accounts) and account activation. Super Admin only; the work lives in CustomerDirectoryService.
 */
class SuperAdminCustomerDirectoryController extends Controller
{
    use AuthorizesSuperAdmin;

    private const UNAVAILABLE = 'Customer service is unavailable, please try again.';

    public function __construct(private readonly CustomerDirectoryService $directory)
    {
    }

    public function index(Request $request): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->query(), [
            'search' => 'nullable|string|max:255',
            'branch_id' => 'nullable|string|max:64',
            'page' => 'nullable|integer|min:1',
            'per_page' => 'nullable|integer|min:1|max:100',
            'status' => 'nullable|in:active,inactive,all',
            'sort' => 'nullable|in:recent,name_asc,name_desc',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        // Newest hospitals first unless the caller asks for alphabetical order.
        return $this->guard(fn () => $this->directory->directory(
            $request->query('search'),
            $request->query('branch_id'),
            (int) $request->query('page', 1),
            (int) $request->query('per_page', 10),
            (string) $request->query('status', 'active'),
            (string) ($request->query('sort') ?: 'recent'),
        ));
    }

    /** PATCH a hospital's soft delete state: { active: false } deactivates, { active: true } restores. */
    public function setOrganizationStatus(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), ['active' => 'required|boolean']);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        return $this->rule(fn () => $this->directory->setOrganizationStatus($id, $request->boolean('active'), $this->actorId($request)));
    }

    /** DELETE a deactivated, hand made hospital with nothing attached, and its accounts. */
    public function destroyOrganization(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        return $this->rule(fn () => $this->directory->deleteOrganization($id, $this->actorId($request)));
    }

    /** Runs a hospital write, mapping refused rules and an unreachable customer-service to responses. */
    private function rule(callable $write): JsonResponse
    {
        try {
            return response()->json($write());
        } catch (HospitalRuleException $e) {
            return response()->json(['code' => $e->ruleCode, 'message' => $e->getMessage()] + $e->data, $e->status);
        } catch (CustomerServiceUnavailableException $e) {
            return response()->json(['message' => self::UNAVAILABLE], 502);
        }
    }

    private function actorId(Request $request): int
    {
        return (int) ($request->user()->emp_id ?? $request->user()->id ?? 0);
    }

    public function show(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        return $this->guard(fn () => $this->directory->organization($id), false);
    }

    public function equipment(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        return $this->guard(fn () => $this->directory->equipment($id), false);
    }

    public function contracts(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        return $this->guard(fn () => $this->directory->contracts($id), false);
    }

    public function users(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        return $this->guard(function () use ($id) {
            $users = $this->directory->users($id);

            return $users === null ? null : ['data' => $users];
        }, false);
    }

    public function setAccountStatus(Request $request, int $clientId): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), ['active' => 'required|boolean']);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        $actorId = (int) ($request->user()->emp_id ?? $request->user()->id ?? 0);

        return $this->guard(fn () => $this->directory->setAccountStatus($clientId, $request->boolean('active'), $actorId), false);
    }

    /** Runs a read, answering 404 for null (unless $nullable), and 502 when customer-service is down. */
    private function guard(callable $read, bool $nullable = true): JsonResponse
    {
        try {
            $result = $read();
        } catch (CustomerServiceUnavailableException $e) {
            return response()->json(['message' => self::UNAVAILABLE], 502);
        }

        if ($result === null && !$nullable) {
            return response()->json(['message' => 'Not found.'], 404);
        }

        return response()->json($result);
    }

    private function invalid(array $errors): JsonResponse
    {
        return response()->json(['message' => 'Validation failed.', 'errors' => $errors], 422);
    }
}
