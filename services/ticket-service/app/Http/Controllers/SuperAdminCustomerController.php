<?php

namespace App\Http\Controllers;

use App\Exceptions\CustomerItemConflictException;
use App\Exceptions\CustomerItemInsertException;
use App\Exceptions\CustomerItemRuleException;
use App\Exceptions\CustomerServiceUnavailableException;
use App\Services\CustomerItemService;
use App\Services\SuperAdminCustomerService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;

/**
 * Super Admin Customers page API: list items, search hospitals, check an email or hospital,
 * create an item with its account (and optional manual contract), and edit or delete hand made
 * items. Super Admin only; the work lives in SuperAdminCustomerService and CustomerItemService.
 */
class SuperAdminCustomerController extends Controller
{
    use AuthorizesSuperAdmin;

    private const UNAVAILABLE = 'Customer service is unavailable, please try again.';

    /** Optional contract fields shared by create and edit; the pair and order rules run in contractChecks(). */
    private const CONTRACT_RULES = [
        'contract_code' => ['nullable', 'string', 'max:64', 'not_regex:/^\s*cms-/i'],
        'contract_start_date' => 'nullable|date_format:Y-m-d',
        'contract_end_date' => 'nullable|date_format:Y-m-d',
    ];

    private const CONTRACT_MESSAGES = [
        'contract_code.not_regex' => 'Codes starting with CMS- are reserved for the CMS.',
        'contract_start_date.date_format' => 'Use a valid date.',
        'contract_end_date.date_format' => 'Use a valid date.',
    ];

    public function __construct(
        private readonly SuperAdminCustomerService $customers,
        private readonly CustomerItemService $items,
    ) {
    }

    public function index(Request $request): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->query(), [
            'search' => 'nullable|string|max:255',
            'type' => ['nullable', Rule::in([SuperAdminCustomerService::TYPE_SERVICE, SuperAdminCustomerService::TYPE_SOFTWARE])],
            'contract_status' => ['nullable', Rule::in(\App\Support\ContractStatus::ALL)],
            'branch_id' => 'nullable|string|max:64',
            'page' => 'nullable|integer|min:1',
            'per_page' => 'nullable|integer|min:1|max:100',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        return response()->json($this->customers->list($validator->validated()));
    }

    public function organizations(Request $request): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->query(), [
            'search' => 'required|string|min:1|max:255',
            'limit' => 'nullable|integer|min:1|max:20',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        try {
            $data = $this->customers->searchOrganizations((string) $request->query('search'), (int) $request->query('limit', 20));
        } catch (CustomerServiceUnavailableException $e) {
            return $this->unavailable();
        }

        return response()->json(['data' => $data]);
    }

    public function check(Request $request): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), [
            'email' => 'required|email|max:255',
            'organization_id' => 'nullable|integer|min:1',
            'organization_name' => 'nullable|string|max:255',
        ]);
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        try {
            $result = $this->customers->check(
                (string) $request->input('email'),
                $request->filled('organization_id') ? (int) $request->input('organization_id') : null,
                $request->filled('organization_name') ? (string) $request->input('organization_name') : null,
            );
        } catch (CustomerServiceUnavailableException $e) {
            return $this->unavailable();
        }

        return response()->json($result);
    }

    public function store(Request $request): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), [
            'asset_type' => ['required', Rule::in(['equipment', 'software'])],
            'item_name' => 'required|string|max:255',
            'brand' => 'nullable|string|max:255',
            'serial_number' => 'exclude_if:asset_type,software|required|string|max:255',
            'branch_id' => [
                'required', 'string', 'max:64',
                Rule::exists('branches', 'slug')->where('is_active', 1),
            ],
            'email' => 'required|email|max:255',
            'mode' => ['required', Rule::in(['new', 'attach'])],
            'attach_client_id' => 'required_if:mode,attach|nullable|integer|min:1',
            'organization_id' => 'nullable|integer|min:1',
            'organization_name' => 'nullable|string|max:255',
            'confirm_same_hospital' => 'sometimes|boolean',
        ] + self::CONTRACT_RULES, [
            'branch_id.exists' => 'Choose an active SBSI branch.',
        ] + self::CONTRACT_MESSAGES);
        $validator->after(function ($v) use ($request) {
            if ($request->input('mode') === 'new' && !$request->filled('organization_id') && trim((string) $request->input('organization_name')) === '') {
                $v->errors()->add('organization_name', 'Choose a hospital or add a new one.');
            }
            $this->contractChecks($v, $request);
        });
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        $input = $validator->validated();
        $input['confirm_same_hospital'] = filter_var($request->input('confirm_same_hospital', false), FILTER_VALIDATE_BOOLEAN);

        try {
            $result = $this->customers->create($input, $request->user()?->getAuthIdentifier());
        } catch (CustomerItemConflictException $e) {
            return response()->json(['code' => $e->conflictCode, 'message' => $e->getMessage()] + $e->data, 409);
        } catch (CustomerServiceUnavailableException $e) {
            return $this->unavailable();
        } catch (CustomerItemInsertException $e) {
            $message = $e->accountStatus === 'created'
                ? 'The account was created but the item could not be saved. Try again: the account will be reused.'
                : 'The item could not be saved. Please try again.';

            return response()->json([
                'message' => $message,
                'account_status' => $e->accountStatus,
                'client_id' => $e->clientId,
            ], 500);
        }

        return response()->json($result, 201);
    }

    /** PATCH a hand made item (source manual). Keys left out stay as they are. */
    public function updateItem(Request $request, int $machineId): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        $validator = Validator::make($request->all(), [
            'item_name' => 'sometimes|required|string|max:255',
            'brand' => 'sometimes|nullable|string|max:255',
            'serial_number' => 'sometimes|required|string|max:255',
            'branch_id' => [
                'sometimes', 'required', 'string', 'max:64',
                Rule::exists('branches', 'slug')->where('is_active', 1),
            ],
        ] + self::CONTRACT_RULES, [
            'branch_id.exists' => 'Choose an active SBSI branch.',
        ] + self::CONTRACT_MESSAGES);
        $validator->after(fn ($v) => $this->contractChecks($v, $request));
        if ($validator->fails()) {
            return $this->invalid($validator->errors()->toArray());
        }

        try {
            $this->items->update($machineId, $validator->validated(), $request->user()?->getAuthIdentifier());
        } catch (CustomerItemRuleException $e) {
            return $this->ruleRefused($e);
        } catch (CustomerServiceUnavailableException $e) {
            return $this->unavailable();
        }

        return response()->json($this->customers->item($machineId));
    }

    /** DELETE a hand made item with no tickets. */
    public function destroyItem(Request $request, int $machineId): JsonResponse
    {
        if ($denied = $this->denyUnlessSuperAdmin($request)) {
            return $denied;
        }

        try {
            $this->items->delete($machineId, $request->user()?->getAuthIdentifier());
        } catch (CustomerItemRuleException $e) {
            return $this->ruleRefused($e);
        }

        return response()->json(null, 204);
    }

    /** Both contract dates or neither, and start on or before end. */
    private function contractChecks($validator, Request $request): void
    {
        $start = $request->input('contract_start_date');
        $end = $request->input('contract_end_date');
        $hasStart = is_string($start) && trim($start) !== '';
        $hasEnd = is_string($end) && trim($end) !== '';

        if ($hasStart && !$hasEnd) {
            $validator->errors()->add('contract_end_date', 'Enter the contract end date too.');
        } elseif ($hasEnd && !$hasStart) {
            $validator->errors()->add('contract_start_date', 'Enter the contract start date too.');
        } elseif ($hasStart && $hasEnd && $start > $end) {
            $validator->errors()->add('contract_end_date', 'End date must be on or after the start date.');
        }
    }

    private function ruleRefused(CustomerItemRuleException $e): JsonResponse
    {
        if ($e->status === 422) {
            return $this->invalid($e->errors);
        }

        return response()->json(['code' => $e->ruleCode, 'message' => $e->getMessage()] + $e->data, $e->status);
    }

    private function invalid(array $errors): JsonResponse
    {
        return response()->json(['message' => 'Validation failed.', 'errors' => $errors], 422);
    }

    private function unavailable(): JsonResponse
    {
        return response()->json(['message' => self::UNAVAILABLE], 502);
    }
}
