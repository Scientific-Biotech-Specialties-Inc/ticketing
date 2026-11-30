<?php

namespace App\Http\Controllers;

use App\Exceptions\ContractRuleException;
use App\Exceptions\CustomerServiceUnavailableException;
use App\Services\ContractService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;

/**
 * Super Admin manual contracts: create, edit, delete and set covered items. CMS contracts are read
 * only (409 cms_contract_read_only). The rules live in ContractService.
 */
class SuperAdminContractController extends Controller
{
    use AuthorizesSuperAdmin;

    public function __construct(private readonly ContractService $contracts)
    {
    }

    public function store(Request $request): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), [
            'organization_id' => 'required|integer|min:1',
            'contract_code' => 'required|string|max:64',
            'branch_id' => ['nullable', 'string', 'max:64', Rule::exists('branches', 'slug')],
            'start_date' => 'required|date_format:Y-m-d',
            'end_date' => 'required|date_format:Y-m-d|after_or_equal:start_date',
            'machine_ids' => 'nullable|array',
            'machine_ids.*' => 'integer|min:1',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        return $this->run(fn () => response()->json($this->contracts->create($validator->validated(), $this->actorId($request)), 201));
    }

    public function update(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), [
            'contract_code' => 'sometimes|required|string|max:64',
            'branch_id' => ['sometimes', 'nullable', 'string', 'max:64', Rule::exists('branches', 'slug')],
            'start_date' => 'sometimes|required|date_format:Y-m-d',
            'end_date' => 'sometimes|required|date_format:Y-m-d',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        return $this->run(fn () => response()->json($this->contracts->update($id, $validator->validated(), $this->actorId($request))));
    }

    public function destroy(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        return $this->run(function () use ($id, $request) {
            $this->contracts->delete($id, $this->actorId($request));

            return response()->json(null, 204);
        });
    }

    public function setItems(Request $request, int $id): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), [
            'machine_ids' => 'present|array',
            'machine_ids.*' => 'integer|min:1',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        return $this->run(fn () => response()->json($this->contracts->setItems($id, (array) $request->input('machine_ids', []), $this->actorId($request))));
    }

    private function run(callable $action): JsonResponse
    {
        try {
            return $action();
        } catch (ContractRuleException $e) {
            return response()->json(array_filter([
                'message' => $e->getMessage(),
                'code' => $e->ruleCode,
                'errors' => $e->errors ?: null,
            ], fn ($v) => $v !== null), $e->status);
        } catch (CustomerServiceUnavailableException $e) {
            return response()->json(['message' => 'Customer service is unavailable, please try again.'], 502);
        }
    }

    private function actorId(Request $request): int
    {
        return (int) ($request->user()->emp_id ?? $request->user()->id ?? 0);
    }

    private function invalid(array $errors): JsonResponse
    {
        return response()->json(['message' => 'Validation failed.', 'errors' => $errors], 422);
    }
}
