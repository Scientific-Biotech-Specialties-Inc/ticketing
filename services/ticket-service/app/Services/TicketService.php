<?php

namespace App\Services;

use App\Helpers\RoleHelper;
use App\Jobs\DispatchTicketCreatedSideEffectsJob;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class TicketService
{
    protected TicketNotificationService $notificationService;
    protected TicketCacheService $cacheService;
    protected SLAService $slaService;
    protected TicketLimitService $ticketLimitService;
    protected TicketNumberGeneratorService $numberGeneratorService;
    protected TicketStateMachine $stateMachine;

    public function __construct(
        TicketNotificationService $notificationService,
        TicketCacheService $cacheService,
        SLAService $slaService,
        TicketLimitService $ticketLimitService,
        TicketNumberGeneratorService $numberGeneratorService,
        TicketStateMachine $stateMachine
    ) {
        $this->notificationService = $notificationService;
        $this->cacheService = $cacheService;
        $this->slaService = $slaService;
        $this->ticketLimitService = $ticketLimitService;
        $this->numberGeneratorService = $numberGeneratorService;
        $this->stateMachine = $stateMachine;
    }

    /** Spec 0039: assignment period history writer. */
    protected function periods(): AssignmentPeriodRecorder
    {
        return app(AssignmentPeriodRecorder::class);
    }

    /**
     * Validation rule: reject HTML/script markup in free-text fields (stored XSS defence in depth).
     */
    public function rejectMarkup(): \Closure
    {
        return function ($attribute, $value, $fail) {
            if (is_string($value) && preg_match('/<[\/!?a-z]/i', $value)) {
                $fail("The {$attribute} must not contain HTML or script markup.");
            }
        };
    }

    /**
     * Proper casing validation rule closure.
     */
    public function validateProperCasing(): \Closure
    {
        return function ($attribute, $value, $fail) {
            $trimmed = trim((string) $value);
            if (empty($trimmed)) return;
            if (!preg_match('/^[A-Z0-9]/', $trimmed)) {
                $fail('The title must start with an uppercase letter or number.');
            }
            $lettersOnly = preg_replace('/[^a-zA-Z]/', '', $trimmed);
            if (mb_strlen($lettersOnly) > 4 && $lettersOnly === mb_strtoupper($lettersOnly)) {
                $fail('The title must be in proper casing and not all uppercase.');
            }
            if ($trimmed === mb_strtolower($trimmed)) {
                $fail('The title must be in proper casing and not all lowercase.');
            }
        };
    }

    /**
     * Compute human-readable SLA label based on creation time.
     */
    public function slaLabel($createdAt, $ticket = null): string
    {
        if ($ticket) {
            return $this->slaService->computeTicketSlaMetrics($ticket)['status'];
        }

        if (!$createdAt) {
            return 'On Track';
        }

        $createdAtObj = is_string($createdAt) ? Carbon::parse($createdAt) : $createdAt;
        $hours = now()->diffInHours($createdAtObj);
        if ($hours >= 48) {
            return 'Breached';
        }
        if ($hours >= 24) {
            return 'At Risk';
        }
        return 'On Track';
    }

    /**
     * Formatted ticket summary used across broadcasts and notifications.
     */
    public function getFullTicketDetails(int $ticketId): ?array
    {
        $row = DB::table('tickets as t')
            ->leftJoin('problem_categories as pc', 'pc.problem_category_ID', '=', 't.problem_category_ID')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->leftJoin('employees as req', 'req.emp_id', '=', 't.requested_by')
            ->leftJoin('machines as m', 'm.machine_ID', '=', 't.machine_ID')
            ->leftJoin('machine_categories as mc', 'mc.category_ID', '=', 'm.category_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->leftJoin('employees as e', 'e.emp_id', '=', 't.assigned_to')
            ->leftJoin('ticket_types as tt', 'tt.ticket_type_ID', '=', 't.ticket_type_ID')
            ->select(
                't.ticket_ID',
                't.ticket_number',
                't.title',
                't.is_internal',
                't.requested_by',
                DB::raw("COALESCE(pc.category_name, 'Unclassified') as category_name"),
                'ts.status_name',
                'tp.priority_name',
                'tp.color_code as priority_color',
                'e.department',
                't.created_at',
                'c.client_name',
                'c.email as client_email',
                'req.email as requester_employee_email',
                DB::raw("TRIM(CONCAT(COALESCE(req.first_name, ''), ' ', COALESCE(req.last_name, ''))) as requester_employee_name"),
                'm.machine_name',
                'm.serial_number',
                'mc.category_name as equipment_type',
                't.equipment_name',
                'tt.type_name as ticket_type',
                't.sla_rule_id',
                't.response_due_at',
                't.resolution_due_at',
                't.first_response_at',
                't.resolved_at',
                't.response_sla_status',
                't.resolution_sla_status',
                't.hold_reason',
                't.escalation_reason'
            )
            ->tap(fn ($q) => CustomStatusLabel::joinOnto($q))
            ->where('t.ticket_ID', $ticketId)
            ->first();

        if (!$row) {
            return null;
        }

        // Rows a reopen ended ('reopened_unassigned') are history: the reopened ticket has no
        // assignee until CS assigns it again.
        $assignments = DB::table('ticket_assignments as ta')
            ->leftJoin('employees as ae', 'ae.emp_id', '=', 'ta.employee_ID')
            ->where('ta.ticket_ID', $ticketId)
            ->whereNotIn('ta.assignment_status', ['department_closed', 'reopened_unassigned'])
            ->orderBy('ta.assigned_at')
            ->orderBy('ta.assignment_ID')
            ->get(['ta.*', 'ae.department as employee_department']);

        $assignedIds = $assignments->pluck('employee_ID')->map(fn($id) => (int)$id)->all();
        $assignedDepartments = $this->uniqueDepartmentsFrom(
            $assignments->pluck('employee_department')->all(),
            $row->department ?? null
        );

        $pendingReassign = DB::table('reassignment_requests')
            ->where('ticket_id', $ticketId)
            ->where('status', 'pending')
            ->orderByDesc('request_id')
            ->first();

        $createdAtObj = is_string($row->created_at) ? Carbon::parse($row->created_at) : $row->created_at;
        $slaStatusEval = $this->slaService->evaluateSlaStatusForTicket($row);

        $displayNumber = $row->ticket_number ?: (TicketNumberGeneratorService::refFor($row->ticket_ID, $row->ticket_number ?? null));

        return [
            'id' => $displayNumber,
            'ticket_number' => $displayNumber,
            'ticket_ID' => (int) $row->ticket_ID,
            'customer' => (bool) $row->is_internal
                ? ($row->requester_employee_name ?: 'Internal Requester')
                : ($row->client_name ?: 'Unknown Customer'),
            // The requester's email (customer, or the employee for internal tickets), when on file.
            'customer_email' => (bool) $row->is_internal
                ? ($row->requester_employee_email ?: null)
                : ($row->client_email ?: null),
            'title' => $row->title,
            'category' => $row->category_name,
            'status' => $row->status_name,
            'custom_status' => CustomStatusLabel::fromJoinedRow($row),
            'priority' => $row->priority_name,
            'priority_color' => $row->priority_color ?? null,
            'department' => $row->department ?: ($assignedDepartments[0] ?? null),
            'departments' => $assignedDepartments,
            'equipment' => $row->machine_name
                ? $row->machine_name . ' - ' . $row->serial_number
                : ($row->equipment_name ?: 'Not specified'),
            'equipment_name' => $row->equipment_name ?? null,
            'equipment_type' => $row->equipment_type ?: ($row->category_name ? ($row->category_name . ' Equipment') : 'Medical Equipment'),
            'equipmentType' => $row->equipment_type ?: ($row->category_name ? ($row->category_name . ' Equipment') : 'Medical Equipment'),
            'equipment_category' => $row->equipment_type ?: ($row->category_name ? ($row->category_name . ' Equipment') : 'Medical Equipment'),
            'sla' => $this->slaLabel($createdAtObj),
            'date' => $createdAtObj ? $createdAtObj->format('m/d/Y') : now()->format('m/d/Y'),
            'assigned' => $assignedIds,
            'reassignmentRequested' => !empty($pendingReassign),
            'reassignmentReason' => $pendingReassign ? $pendingReassign->reason : null,
            'hold_reason' => $row->hold_reason ?? null,
            'escalation_reason' => $row->escalation_reason ?? null,
            'type' => $row->ticket_type ?? 'External',
            'ticket_type' => $row->ticket_type ?? 'External',
            'is_internal' => (bool)$row->is_internal,
            'requested_by' => $row->requested_by,
            'sla_rule_id' => $row->sla_rule_id,
            'response_due_at' => $row->response_due_at,
            'resolution_due_at' => $row->resolution_due_at,
            'first_response_at' => $row->first_response_at,
            'resolved_at' => $row->resolved_at,
            'response_sla_status' => $slaStatusEval['response_sla_status'] ?? $row->response_sla_status,
            'resolution_sla_status' => $slaStatusEval['resolution_sla_status'] ?? $row->resolution_sla_status,
        ];
    }

    /**
     * Get cached form options for ticket creation modals.
     */
    public function getFormOptions(): array
    {
        return \Illuminate\Support\Facades\Cache::remember(TicketCacheService::FORM_OPTIONS_KEY, 3600, function () {
            $machines = DB::table('machines')
                ->select('machine_ID', 'machine_name', 'serial_number')
                ->orderBy('machine_name')
                ->get();

            $problemCategories = DB::table('problem_categories')
                ->select('problem_category_ID', 'category_name')
                ->where('is_active', true)
                ->orderBy('category_name')
                ->get();

            // Branch visibility per category (empty array = every branch). The intake forms filter
            // on this; ticket create re-checks it on the server.
            $branchIds = app(CategoryVisibilityService::class)->branchIdsFor($problemCategories->pluck('problem_category_ID')->all());
            $problemCategories = $problemCategories->map(function ($row) use ($branchIds) {
                $row->branch_ids = $branchIds[(int) $row->problem_category_ID] ?? [];
                return $row;
            });

            $ticketTypes = DB::table('ticket_types')
                ->select('ticket_type_ID', 'type_name')
                ->orderBy('type_name')
                ->get();

            $priorities = DB::table('ticket_priorities')
                ->select('priority_ID', 'priority_name', 'color_code')
                ->orderBy('priority_ID')
                ->get();

            return [
                'machines' => $machines,
                'machine_categories' => DB::table('machine_categories')->orderBy('category_name')->get(),
                'problem_categories' => $problemCategories,
                'ticket_types' => $ticketTypes,
                'ticket_priorities' => $priorities,
                'ticket_statuses' => DB::table('ticket_statuses')->orderBy('ticket_status_ID')->get(),
                'slas' => DB::table('slas')->where('is_active', true)->orderBy('sla_ID')->get(),

                'equipment_options' => $machines->map(fn ($row) => [
                    'value' => $row->machine_ID,
                    'label' => $row->machine_name . ' - ' . $row->serial_number,
                ])->values()->all(),
                // track: the department the category belongs to (internal tickets: 'it' makes equipment optional).
                'category_options' => $problemCategories->map(fn ($row) => [
                    'value' => $row->problem_category_ID,
                    'label' => $row->category_name,
                    'track' => app(CategoryTrack::class)->forName((string) $row->category_name),
                    'branch_ids' => $row->branch_ids,
                ])->values()->all(),
                'default_branch_id' => app(TicketBranchResolver::class)->toSlug(config('services.tickets.default_branch')),
                'priority_options' => $priorities->map(fn ($row) => [
                    'value' => $row->priority_ID,
                    'label' => $row->priority_name,
                    'color' => $row->color_code,
                ])->values()->all(),
                'ticket_type_options' => $ticketTypes->map(fn ($row) => [
                    'value' => $row->ticket_type_ID,
                    'label' => $row->type_name,
                ])->values()->all(),
            ];
        });
    }

    /**
     * Create external ticket submitted by a customer.
     */
    public function createTicket(array $validated, $user, ?int $departmentId = 2): array
    {
        if (!$user instanceof \App\Models\Client) {
            throw new \LogicException('Only authenticated customers can create external tickets.');
        }

        $clientId = (int) $user->id;

        // CRMS machine sync: a ticket on a registered machine belongs to that machine's SBSI branch
        // unless the request names a branch itself.
        if (empty($validated['branch_id']) && !empty($validated['machine_ID'])) {
            $validated['branch_id'] = DB::table('machines')
                ->where('machine_ID', (int) $validated['machine_ID'])
                ->value('branch_id');
        }

        $rawTitle = trim(strip_tags((string) $validated['title']));
        $cleanedTitle = preg_replace('/^(?:\d+[\.\)\-:](?!\d)|\b[qQ]\d+[:\.]|\b(?:machine|problem|issue|item)[:\-])\s*/i', '', $rawTitle);
        $finalTitle = !empty(trim($cleanedTitle)) ? trim($cleanedTitle) : $rawTitle;

        $externalTypeId = DB::table('ticket_types')->where('type_name', 'External')->value('ticket_type_ID') ?? 2;

        // Every ticket gets a branch (request, then equipment, then the default), so branch staff see it.
        // Resolved before the number so the branch code segment and the visibility check use it.
        $validated['branch_id'] = app(TicketBranchResolver::class)->resolve(
            $validated['branch_id'] ?? null,
            $validated['machine_ID'] ?? null
        );
        app(CategoryVisibilityService::class)->assertVisible($validated['problem_category_ID'] ?? null, $validated['branch_id']);

        $ticketNumber = $this->numberGeneratorService->generateNextTicketNumber(
            null,
            null,
            $this->numberGeneratorService->branchCodeFor($validated['branch_id'])
        );

        $defaults = TicketConfigurationService::getDefaultsConfig();

        // Status & Priority: apply configured defaults ONLY when no value is supplied or determined
        $priorityId = $validated['priority_ID'] ?? null;
        if (empty($priorityId)) {
            $defaultPriorityName = $defaults['priority'] ?? 'Low';
            $priorityId = DB::table('ticket_priorities')
                ->whereRaw('LOWER(priority_name) = ?', [strtolower(trim($defaultPriorityName))])
                ->value('priority_ID') ?: 1;
        }

        $statusId = $validated['ticket_status_ID'] ?? null;
        if (empty($statusId)) {
            $defaultStatusName = $defaults['status'] ?? 'Open';
            $statusId = DB::table('ticket_statuses')
                ->whereRaw('LOWER(status_name) = ?', [strtolower(trim($defaultStatusName))])
                ->value('ticket_status_ID') ?: 1;
        }

        $ticketData = [
            'ticket_number' => $ticketNumber,
            'machine_ID' => !empty($validated['machine_ID']) ? (int) $validated['machine_ID'] : null,
            'contract_status_at_open' => app(ContractService::class)->statusForMachine(!empty($validated['machine_ID']) ? (int) $validated['machine_ID'] : null),
            'problem_category_ID' => $validated['problem_category_ID'],
            'created_by' => $clientId,
            'requested_by' => null,
            'assigned_to' => null,
            'ticket_type_ID' => $externalTypeId,
            'is_internal' => false,
            'priority_ID' => $priorityId,
            'branch_id' => $validated['branch_id'] ?? null,
            'ticket_status_ID' => $statusId,
            'sla_ID' => null,
            'title' => $finalTitle,
            'description' => strip_tags($validated['description']),
            'resolved_at' => null,
            'closed_at' => null,
            'created_at' => now(),
            'updated_at' => now(),
        ];

        $ticketData['origin'] = $validated['origin'] ?? 'manual';

        $ticketId = DB::transaction(fn () => $this->ticketLimitService->createWithinLimit(
            $clientId,
            false,
            function () use ($ticketData) {
                // Same machine and same problem as a ticket still being worked: refuse it.
                app(DuplicateTicketGuard::class)->assertNotDuplicate(
                    $ticketData['machine_ID'],
                    (string) $ticketData['title'],
                    (string) $ticketData['description']
                );

                return DB::table('tickets')->insertGetId($ticketData);
            }
        ));

        try {
            $priorityName = DB::table('ticket_priorities')->where('priority_ID', $priorityId)->value('priority_name') ?? 'Low';
            $this->slaService->assignSlaToTicket(
                $ticketId,
                (int)$departmentId,
                (int)$validated['problem_category_ID'],
                $priorityName,
                now(),
                $defaults['slaPolicy'] ?? 'dynamic',
                $validated['branch_id'] ?? null
            );
        } catch (\Throwable $e) {
            // Spec 0037 (AC-10): the ticket is still created; flag it so tickets:backfill-sla repairs it.
            Log::error('TicketService::store: SLA assignment failed', ['ticket_ID' => $ticketId, 'error' => $e->getMessage()]);
            try {
                DB::table('tickets')->where('ticket_ID', $ticketId)->update(['sla_status' => 'SLA Unavailable']);
            } catch (\Throwable $inner) {
                Log::error('TicketService::store: could not flag SLA Unavailable', ['ticket_ID' => $ticketId, 'error' => $inner->getMessage()]);
            }
        }

        $attachmentIds = $validated['attachments'] ?? [];
        if (!empty($attachmentIds)) {
            try {
                Http::post(config('services.attachment.url') . '/api/bind', [
                    'ticket_id' => $ticketId,
                    'attachment_ids' => $attachmentIds,
                    'is_proof' => false
                ]);
            } catch (\Exception $e) {
                Log::error("Failed to bind attachments in store: " . $e->getMessage());
            }
        }

        $storedAttachments = [];
        try {
            $resp = Http::get(config('services.attachment.url') . "/api/attachments?ticket_id={$ticketId}");
            if ($resp->successful()) {
                $storedAttachments = $resp->json('attachments') ?? [];
            }
        } catch (\Exception $e) {
            Log::error("Failed to fetch attachments in store: " . $e->getMessage());
        }

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $this->cacheService->forgetCachesForNewTicket($ticketId, $validated['branch_id'] ?? null);

        $dashboardTicket = DB::table('tickets as t')
            ->leftJoin('machines as m', 'm.machine_ID', '=', 't.machine_ID')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->select('t.ticket_ID', 't.title', 'm.machine_name', 'm.serial_number', 'ts.status_name')
            ->where('t.ticket_ID', $ticketId)
            ->first();

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $ticketId,
            'action_type' => 'create',
            'event_type' => 'ticket_created',
            'action_by_ID' => $clientId,
            'actor_type' => 'customer',
            'actor_role' => 'customer',
            'before_state' => null,
            'after_state' => json_encode([
                'status_id' => $statusId,
                'priority_id' => $priorityId,
                'category_id' => $validated['problem_category_ID'],
            ]),
            'details' => json_encode([
                'machine_ID' => $validated['machine_ID'] ?? null,
                'problem_category_ID' => $validated['problem_category_ID'],
                'title' => $finalTitle,
            ]),
            'is_system' => 0,
            'is_internal' => 0,
            'created_at' => now(),
        ]);

        DispatchTicketCreatedSideEffectsJob::dispatch(
            $ticketId,
            $ticketNumber,
            $finalTitle,
            $clientId,
            false,
            isset($validated['problem_category_ID']) ? (int) $validated['problem_category_ID'] : null,
            (int) $priorityId,
            (int) $statusId
        );

        return [
            'message' => 'Ticket created successfully.',
            'ticket' => $ticket,
            'dashboard_ticket' => $dashboardTicket ? [
                'id' => $ticketNumber,
                'ticket_number' => $ticketNumber,
                'title' => $dashboardTicket->title,
                'equipment' => $dashboardTicket->machine_name ? ($dashboardTicket->machine_name . ($dashboardTicket->serial_number ? ' - ' . $dashboardTicket->serial_number : '')) : 'General Issue',
                'status' => $dashboardTicket->status_name,
            ] : null,
            'attachments' => $storedAttachments,
        ];
    }

    /**
     * The branch slug of the employee's own branch, read from the employees row (not the cached
     * session). Matches by branch id first, then by branch name. Null when it cannot be resolved.
     */
    protected function requesterBranchSlug(int $empId): ?string
    {
        $employee = DB::table('employees')->where('emp_id', $empId)->first(['branch_id', 'branch']);
        if (!$employee) {
            return null;
        }

        if (!empty($employee->branch_id)) {
            $slug = DB::table('branches')->where('id', (int) $employee->branch_id)->value('slug');
            if ($slug) {
                return $slug;
            }
        }

        if (!empty($employee->branch)) {
            return DB::table('branches')
                ->whereRaw('LOWER(name) = ?', [strtolower(trim((string) $employee->branch))])
                ->value('slug') ?: null;
        }

        return null;
    }

    /**
     * The 422 response used when a reclassification picks a category hidden from the ticket's branch,
     * or null when the category is visible there.
     */
    protected function categoryVisibilityError(int $categoryId, ?string $branchSlug): ?array
    {
        if (app(CategoryVisibilityService::class)->visibleTo($categoryId, $branchSlug)) {
            return null;
        }

        $message = CategoryVisibilityService::NOT_AVAILABLE_MESSAGE;

        return [
            'status' => 422,
            'data' => [
                'message' => $message,
                'errors' => ['problem_category_ID' => [$message]],
            ],
        ];
    }

    /**
     * Create internal ticket submitted by an employee.
     */
    public function createInternalTicket(array $validated, $user, ?int $requestedDepartmentId = null): array
    {
        // Strip markup once so every sink (DB, audit log, notifications, broadcasts) gets plain text.
        $cleanTitle = trim(strip_tags((string) $validated['title']));
        $cleanDescription = trim(strip_tags((string) $validated['description']));
        $internalTypeId = DB::table('ticket_types')->where('type_name', 'Internal')->value('ticket_type_ID');
        $empId = (int) $user->emp_id;

        // An internal ticket belongs to the requester's own branch unless the request names one.
        // Without this it is saved with no branch, and branch scoped queues (CS dashboard, incoming)
        // only show branchless tickets to the main branch, so every other branch's CS never sees it.
        if (empty($validated['branch_id'])) {
            $validated['branch_id'] = $this->requesterBranchSlug($empId);
        }

        // Internal tickets: request, then equipment, then the requesting employee's branch, then the default.
        // Resolved before the number so the branch code segment and the visibility check use it.
        $validated['branch_id'] = app(TicketBranchResolver::class)->resolve(
            $validated['branch_id'] ?? null,
            $validated['machine_ID'] ?? null,
            $user->branch_id ?? $user->branch ?? null
        );
        app(CategoryVisibilityService::class)->assertVisible($validated['problem_category_ID'] ?? null, $validated['branch_id']);

        $ticketNumber = $this->numberGeneratorService->generateNextTicketNumber(
            null,
            null,
            $this->numberGeneratorService->branchCodeFor($validated['branch_id'])
        );

        $defaults = TicketConfigurationService::getDefaultsConfig();

        // Status & Priority: apply configured defaults ONLY when no value is supplied or determined
        $priorityId = $validated['priority_ID'] ?? null;
        if (empty($priorityId)) {
            $defaultPriorityName = $defaults['priority'] ?? 'Low';
            $priorityId = DB::table('ticket_priorities')
                ->whereRaw('LOWER(priority_name) = ?', [strtolower(trim($defaultPriorityName))])
                ->value('priority_ID') ?: 1;
        }

        $statusId = $validated['ticket_status_ID'] ?? null;
        if (empty($statusId)) {
            $defaultStatusName = $defaults['status'] ?? 'Open';
            $statusId = DB::table('ticket_statuses')
                ->whereRaw('LOWER(status_name) = ?', [strtolower(trim($defaultStatusName))])
                ->value('ticket_status_ID') ?: 1;
        }

        $ticketId = $this->ticketLimitService->createWithinLimit(
            $empId,
            true,
            fn () => DB::table('tickets')->insertGetId([
                'ticket_number' => $ticketNumber,
                'machine_ID' => $validated['machine_ID'] ?? null,
                'contract_status_at_open' => app(ContractService::class)->statusForMachine(!empty($validated['machine_ID']) ? (int) $validated['machine_ID'] : null),
                'equipment_name' => isset($validated['equipment_name']) ? trim(strip_tags((string) $validated['equipment_name'])) : null,
                'problem_category_ID' => $validated['problem_category_ID'],
                'created_by' => 1,
                'requested_by' => $empId,
                'assigned_to' => null,
                'ticket_type_ID' => $internalTypeId,
                'is_internal' => true,
                'priority_ID' => $priorityId,
                'branch_id' => $validated['branch_id'] ?? null,
                'ticket_status_ID' => $statusId,
                'sla_ID' => null,
                'title' => $cleanTitle,
                'description' => $cleanDescription,
                'resolved_at' => null,
                'closed_at' => null,
                'created_at' => now(),
                'updated_at' => now(),
            ])
        );

        try {
            $deptId = $requestedDepartmentId;
            if (!$deptId && !empty($user->department)) {
                $deptId = DB::table('departments')->whereRaw('LOWER(name) = ?', [strtolower($user->department)])->value('id');
            }
            if (!$deptId) {
                $deptId = 2;
            }
            $priorityName = DB::table('ticket_priorities')->where('priority_ID', $priorityId)->value('priority_name') ?? 'Low';
            $this->slaService->assignSlaToTicket(
                $ticketId,
                (int)$deptId,
                (int)$validated['problem_category_ID'],
                $priorityName,
                now(),
                $defaults['slaPolicy'] ?? 'dynamic',
                $validated['branch_id'] ?? null
            );
        } catch (\Throwable $e) {
            // Spec 0037 (AC-10): the ticket is still created; flag it so tickets:backfill-sla repairs it.
            Log::error('TicketService::storeInternalTicket: SLA assignment failed', ['ticket_ID' => $ticketId, 'error' => $e->getMessage()]);
            try {
                DB::table('tickets')->where('ticket_ID', $ticketId)->update(['sla_status' => 'SLA Unavailable']);
            } catch (\Throwable $inner) {
                Log::error('TicketService::storeInternalTicket: could not flag SLA Unavailable', ['ticket_ID' => $ticketId, 'error' => $inner->getMessage()]);
            }
        }

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $ticketId,
            'action_type' => 'create',
            'event_type' => 'ticket_created',
            'action_by_ID' => $empId,
            'actor_type' => 'employee',
            'actor_role' => $user->role ?? 'employee',
            'before_state' => null,
            'after_state' => json_encode([
                'status_id' => $statusId,
                'priority_id' => $priorityId,
                'category_id' => $validated['problem_category_ID'],
            ]),
            'details' => json_encode([
                'machine_ID' => $validated['machine_ID'] ?? null,
                'equipment_name' => $validated['equipment_name'] ?? null,
                'problem_category_ID' => $validated['problem_category_ID'],
                'title' => $cleanTitle,
            ]),
            'is_system' => 0,
            'is_internal' => 1,
            'created_at' => now(),
        ]);

        $attachmentIds = $validated['attachments'] ?? [];
        if (!empty($attachmentIds)) {
            try {
                Http::post(config('services.attachment.url') . '/api/bind', [
                    'ticket_id' => $ticketId,
                    'attachment_ids' => $attachmentIds,
                    'is_proof' => false
                ]);
            } catch (\Exception $e) {
                Log::error("Failed to bind attachments in storeInternalTicket: " . $e->getMessage());
            }
        }

        $storedAttachments = [];
        try {
            $resp = Http::get(config('services.attachment.url') . "/api/attachments?ticket_id={$ticketId}");
            if ($resp->successful()) {
                $storedAttachments = $resp->json('attachments') ?? [];
            }
        } catch (\Exception $e) {
            Log::error("Failed to fetch attachments in storeInternalTicket: " . $e->getMessage());
        }

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $this->cacheService->forgetCachesForNewTicket($ticketId, $validated['branch_id'] ?? null);

        DispatchTicketCreatedSideEffectsJob::dispatch(
            $ticketId,
            $ticketNumber,
            $cleanTitle,
            $empId,
            true,
            isset($validated['problem_category_ID']) ? (int) $validated['problem_category_ID'] : null,
            (int) $priorityId,
            (int) $statusId
        );

        return [
            'message' => 'Internal ticket created successfully.',
            'ticket' => $ticket,
            'id' => $ticketNumber,
            'ticket_number' => $ticketNumber,
            'attachments' => $storedAttachments,
        ];
    }

    /**
     * Get detailed ticket data including timeline, attachments, worklogs, and SLA.
     */
    /**
     * Managers a ticket is escalated to: every recorded escalation, or, for an open breached ticket
     * with none recorded (breached before breach escalations were recorded), the department managers
     * the breach alert goes to.
     *
     * @return array<int, array{id: int, name: string, department: ?string, automatic: bool, level: ?string}>
     */
    protected function escalatedTo(object $ticket): array
    {
        $ticketId = (int) ($ticket->ticket_ID ?? 0);
        $recorded = app(EscalationParticipants::class)->managersFor($ticketId);
        if (!empty($recorded)) {
            return $recorded;
        }

        $finished = ['resolved', 'closed', 'discarded', 'cancelled'];
        if (in_array(strtolower(trim((string) ($ticket->status_name ?? ''))), $finished, true)
            || ($this->slaService->computeTicketSlaMetrics($ticket)['status'] ?? null) !== 'Breached') {
            return [];
        }

        return collect($this->slaService->resolveDepartmentManagersForTicket($ticket))
            ->filter()
            ->unique('emp_id')
            ->map(fn ($m) => [
                'id' => (int) $m->emp_id,
                'name' => trim(($m->first_name ?? '') . ' ' . ($m->last_name ?? '')) ?: 'Manager #' . $m->emp_id,
                'department' => $m->department ?? null,
                'automatic' => true,
                'level' => null,
            ])
            ->values()
            ->all();
    }

    public function showTicket(int $ticketId, $user, bool $isCustomer): ?array
    {
        $ticket = DB::table('tickets as t')
            ->leftJoin('problem_categories as pc', 'pc.problem_category_ID', '=', 't.problem_category_ID')
            ->join('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->leftJoin('machines as m', 'm.machine_ID', '=', 't.machine_ID')
            ->leftJoin('machine_categories as mc', 'mc.category_ID', '=', 'm.category_ID')
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->leftJoin('employees as req', 'req.emp_id', '=', 't.requested_by')
            ->leftJoin('ticket_types as tt', 'tt.ticket_type_ID', '=', 't.ticket_type_ID')
            ->leftJoin('branches as br', 'br.slug', '=', 't.branch_id')
            ->select(
                't.ticket_ID',
                't.ticket_number',
                't.title',
                't.description',
                't.problem_category_ID',
                't.branch_id',
                'br.name as branch_name',
                't.machine_ID',
                DB::raw("COALESCE(pc.category_name, 'Unclassified') as category_name"),
                'ts.status_name',
                'tp.priority_name',
                'tp.color_code as priority_color',
                't.created_at',
                't.updated_at',
                'm.machine_name',
                'm.serial_number',
                'mc.category_name as equipment_type',
                't.equipment_name',
                'm.model as machine_model',
                'm.brand as machine_brand',
                'mc.category_name as equipment_type',
                'c.client_name',
                'c.email as client_email',
                'req.email as requester_employee_email',
                DB::raw("TRIM(CONCAT(COALESCE(req.first_name, ''), ' ', COALESCE(req.last_name, ''))) as requester_employee_name"),
                't.created_by',
                't.assigned_to',
                't.proof_rejected',
                't.rejection_reason',
                't.resolved_at',
                't.closed_at',
                't.is_internal',
                't.requested_by',
                'tt.type_name as ticket_type',
                't.ticket_status_ID',
                't.in_progress_owner',
                't.previous_in_progress_owner',
                't.resolution_due_at',
                't.response_due_at',
                't.first_response_at',
                't.response_sla_status',
                't.resolution_sla_status',
                't.last_reminder_sent_at',
                't.hold_reason',
                't.held_from_status_ID',
                't.escalation_reason',
                't.contract_status_at_open'
            )
            ->tap(fn ($q) => CustomStatusLabel::joinOnto($q))
            ->where('t.ticket_ID', $ticketId)
            ->first();

        if (!$ticket) {
            return null;
        }

        if ($user instanceof \App\Models\Client) {
            // Every account of the creator's hospital sees the ticket.
            if ((int)$ticket->is_internal !== 0 || !in_array((int) $ticket->created_by, app(HospitalScope::class)->memberIds((int) $user->id), true)) {
                return null;
            }
        }

        $assignment = null;
        if (!($user instanceof \App\Models\Client)) {
            $assignment = DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->where('employee_ID', $user->emp_id)
                ->where('assignment_status', '!=', 'department_closed')
                ->first();
        }
        $accepted = $assignment && $assignment->assignment_status === 'accepted';

        $pendingReassign = DB::table('reassignment_requests as rr')
            ->leftJoin('employees as e', 'e.emp_id', '=', 'rr.employee_id')
            ->where('rr.ticket_id', $ticketId)
            ->where('rr.status', 'pending')
            ->orderByDesc('rr.request_id')
            ->select(
                'rr.*',
                DB::raw("CONCAT(e.first_name, ' ', e.last_name) as requesting_employee_name"),
                'e.department as requesting_employee_department'
            )
            ->first();

        $latestReassign = DB::table('reassignment_requests as rr')
            ->where('rr.ticket_id', $ticketId)
            ->orderByDesc('rr.request_id')
            ->select('rr.*')
            ->first();

        $deniedReassign = (empty($pendingReassign) && $latestReassign && $latestReassign->status === 'denied')
            ? $latestReassign
            : null;

        $latestDenyAuditReason = null;
        if ($deniedReassign) {
            $latestDenyAudit = DB::table('ticket_audit_logs')
                ->where('ticket_ID', $ticketId)
                ->whereIn('action_type', ['reassign_deny', 'reassign_reject'])
                ->orderByDesc('log_ID')
                ->first();
            if ($latestDenyAudit) {
                $denyDetails = json_decode($latestDenyAudit->details ?? '{}', true);
                $latestDenyAuditReason = $denyDetails['reason'] ?? null;
            }
        }
        $actualDenyReason = $deniedReassign ? ($deniedReassign->deny_reason ?: $latestDenyAuditReason) : null;
        // Latest request state (pending, denied, approved, superseded) so open modals can replace stale local state.
        $reassignmentStatus = $latestReassign ? ucfirst((string) $latestReassign->status) : null;

        // Privacy: reassignment requests, reasons and denials are internal handling and must never reach a customer.
        if ($isCustomer) {
            $pendingReassign = null;
            $deniedReassign = null;
            $actualDenyReason = null;
            $reassignmentStatus = null;
        }

        $auditLogs = DB::table('ticket_audit_logs as tal')
            ->leftJoin('employees as e', function ($join) {
                $join->on('e.emp_id', '=', 'tal.action_by_ID')
                    ->whereIn('tal.actor_type', ['employee', 'superadmin', 'admin', 'cs', 'customerservice']);
            })
            ->leftJoin('clients as c', function ($join) {
                $join->on('c.id', '=', 'tal.action_by_ID')
                    ->where('tal.actor_type', '=', 'customer');
            })
            ->select(
                'tal.*',
                DB::raw("CONCAT(e.first_name, ' ', e.last_name) as employee_name"),
                'c.client_name as customer_name',
                'c.email as customer_email'
            )
            ->where('tal.ticket_ID', $ticketId)
            ->orderBy('tal.created_at', 'asc')
            ->get();

        if ($isCustomer) {
            $auditLogs = $auditLogs->reject(function ($log) {
                $action = strtolower((string) ($log->action_type ?? ''));
                return str_contains($action, 'reassign')
                    || str_contains(strtolower((string) ($log->event_type ?? '')), 'reassign')
                    // Spec 0048 (AC-15): hold requests and every internal row stay staff only.
                    || str_starts_with($action, 'hold_request')
                    || (int) ($log->is_internal ?? 0) === 1;
            })->values();
        }

        $prioritiesMap = DB::table('ticket_priorities')->pluck('priority_name', 'priority_ID')->toArray();
        $statusesMap = DB::table('ticket_statuses')->pluck('status_name', 'ticket_status_ID')->toArray();
        $categoriesMap = DB::table('problem_categories')->pluck('category_name', 'problem_category_ID')->toArray();
        $machinesMap = DB::table('machines')->pluck('machine_name', 'machine_ID')->toArray();

        $employeeIds = [];
        foreach ($auditLogs as $log) {
            if ($log->action_type === 'update') {
                $details = json_decode($log->details, true);
                if (($details['field'] ?? '') === 'assigned_to' && !empty($details['new'])) {
                    $employeeIds[] = (int)$details['new'];
                }
            }
        }

        $employeeNamesMap = [];
        if (!empty($employeeIds)) {
            $employeeNamesMap = DB::table('employees')
                ->whereIn('emp_id', array_unique($employeeIds))
                ->select('emp_id', DB::raw("CONCAT(first_name, ' ', last_name) as name"))
                ->pluck('name', 'emp_id')
                ->toArray();
        }

        $timeline = [];
        foreach ($auditLogs as $log) {
            $formattedTime = $log->created_at ? Carbon::parse($log->created_at)->toIso8601String() : '';
            $details = json_decode($log->details, true) ?? [];

            $actorName = '';
            if ($log->actor_type === 'customer') {
                $actorName = trim($log->customer_name ?? '') ?: 'Customer';
                // Several logins share one hospital, so name the exact email that acted.
                if (!empty($log->customer_email)) {
                    $actorName .= " ({$log->customer_email})";
                }
            } elseif ($log->actor_type === 'system' || (int)$log->action_by_ID === 0) {
                $actorName = 'System';
            } else {
                $emp = trim($log->employee_name ?? '');
                $actorName = $emp ?: 'CS Representative';
            }

            $timelineText = '';
            if ($log->action_type === 'create') {
                $timelineText = "Ticket created by {$actorName}.";
            } elseif ($log->action_type === 'reopen') {
                $reason = $details['reason'] ?? '';
                $timelineText = "Ticket reopened by {$actorName}." . ($reason !== '' ? " Reason: \"{$reason}\"." : '');
            } elseif ($log->action_type === 'accept') {
                $timelineText = "Assignment accepted by {$actorName}.";
            } elseif ($log->action_type === 'assign') {
                $assignedTo = $details['assigned_to'] ?? '';
                $empName = $employeeNamesMap[$assignedTo] ?? ($details['employee_name'] ?? ($assignedTo ? "Employee #{$assignedTo}" : 'an engineer'));
                $timelineText = "Ticket assigned to {$empName} by {$actorName}.";
            } elseif ($log->action_type === 'reassign') {
                $assignedTo = $details['assigned_to'] ?? '';
                $empName = $employeeNamesMap[$assignedTo] ?? ($details['employee_name'] ?? ($assignedTo ? "Employee #{$assignedTo}" : 'an engineer'));
                $timelineText = "Ticket reassigned to {$empName} by {$actorName}.";
            } elseif ($log->action_type === 'reassign_request') {
                $reason = $details['reason'] ?? '';
                $timelineText = "Reassignment request submitted by {$actorName}. Reason: \"{$reason}\"";
            } elseif ($log->action_type === 'reassign_approve') {
                $timelineText = "Reassignment request approved by {$actorName}. Ticket status reset to Open.";
            } elseif ($log->action_type === 'reassign_deny' || $log->action_type === 'reassign_reject') {
                $reason = $details['reason'] ?? '';
                $timelineText = "Reassignment request denied by {$actorName}." . ($reason !== '' ? " Reason: \"{$reason}\"." : '') . " Ticket status returned to In Progress.";
            } elseif ($log->action_type === 'hold') {
                $reason = $details['reason'] ?? '';
                $timelineText = "Ticket placed on hold by {$actorName}." . ($reason !== '' ? " Reason: \"{$reason}\"." : '');
            } elseif ($log->action_type === 'hold_requested') {
                $remarks = $details['remarks'] ?? '';
                $timelineText = "On Hold requested by {$actorName}." . ($remarks !== '' ? " Remarks: \"{$remarks}\"." : '');
            } elseif ($log->action_type === 'hold_request_cancelled') {
                $why = $details['details'] ?? '';
                $timelineText = "On Hold request cancelled by {$actorName}." . ($why !== '' ? " ({$why})" : '');
            } elseif ($log->action_type === 'hold_request_approved') {
                $note = $details['note'] ?? '';
                $via = ($details['via'] ?? '') === 'direct_hold' ? ' (closed by a direct hold)' : '';
                $timelineText = "On Hold request approved by {$actorName}{$via}." . ($note !== '' && $note !== null ? " Note: \"{$note}\"." : '');
            } elseif ($log->action_type === 'hold_request_rejected') {
                $reason = $details['reason'] ?? '';
                $timelineText = "On Hold request rejected by {$actorName}." . ($reason !== '' ? " Reason: \"{$reason}\"." : '');
            } elseif ($log->action_type === 'resume') {
                $timelineText = "Ticket resumed from hold by {$actorName}.";
            } elseif ($log->action_type === 'resolve') {
                $notes = $details['resolution_notes'] ?? ($details['remarks'] ?? '');
                $timelineText = "Ticket resolved by {$actorName}." . ($notes !== '' ? " Notes: \"{$notes}\"." : '');
            } elseif ($log->action_type === 'close') {
                $timelineText = "Ticket closed by {$actorName}.";
            } elseif ($log->action_type === 'cancel') {
                $reason = $details['reason'] ?? '';
                $timelineText = "Ticket cancelled by {$actorName}." . ($reason !== '' ? " Reason: \"{$reason}\"." : '');
            } elseif ($log->action_type === 'in_progress') {
                $timelineText = "Ticket marked in progress by {$actorName}.";
            } elseif ($log->action_type === 'status_change') {
                $newStatus = $details['status'] ?? '';
                $remarks = $details['remarks'] ?? '';
                $filesText = !empty($details['files']) ? ' (Attached: ' . implode(', ', $details['files']) . ')' : '';
                $timelineText = "Status updated to \"{$newStatus}\" by {$actorName}." . ($remarks !== '' ? " Remarks: \"{$remarks}\"" : '') . $filesText;
            } elseif ($log->action_type === 'proof_uploaded') {
                $timelineText = "Proof of completion uploaded by {$actorName}.";
            } elseif ($log->action_type === 'internal_note_added') {
                $timelineText = "Internal note added by {$actorName}.";
            } elseif ($log->action_type === 'reclassification') {
                $newCat = $categoriesMap[$details['new_category_id'] ?? 0] ?? ($details['new_category'] ?? 'updated category');
                $timelineText = "Ticket reclassified to \"{$newCat}\" by {$actorName}.";
            } elseif ($log->action_type === 'update') {
                $field = $details['field'] ?? '';
                $newVal = $details['new'] ?? '';
                if ($field === 'priority_ID') {
                    $priorityName = $prioritiesMap[$newVal] ?? $newVal;
                    $timelineText = "Priority updated to \"{$priorityName}\" by {$actorName}.";
                } elseif ($field === 'assigned_to') {
                    $empName = $employeeNamesMap[$newVal] ?? $newVal;
                    $timelineText = "Ticket assigned to {$empName} by {$actorName}.";
                } elseif ($field === 'ticket_status_ID') {
                    $statusName = $statusesMap[$newVal] ?? $newVal;
                    $timelineText = "Status updated to \"{$statusName}\" by {$actorName}.";
                } elseif ($field === 'title') {
                    $timelineText = "Ticket title edited by {$actorName} to \"{$newVal}\".";
                } elseif ($field === 'description') {
                    $timelineText = "Ticket description edited by {$actorName}.";
                } elseif ($field === 'problem_category_ID') {
                    $catName = $categoriesMap[$newVal] ?? $newVal;
                    $timelineText = "Category updated to \"{$catName}\" by {$actorName}.";
                } elseif ($field === 'machine_ID') {
                    $machName = $machinesMap[$newVal] ?? $newVal;
                    $timelineText = "Machine updated to \"{$machName}\" by {$actorName}.";
                } elseif ($field === 'proof_rejected') {
                    $timelineText = "Proof of completion rejected by {$actorName}.";
                } elseif ($field === 'rejection_reason') {
                    $timelineText = "Rejection reason updated by {$actorName} to: \"{$newVal}\".";
                } else {
                    $timelineText = "Ticket updated by {$actorName}: {$field} changed.";
                }
            } elseif ($log->action_type === 'reminder_sent') {
                $recipient = $details['recipient_name'] ?? ($details['recipient_id'] ? "Employee #{$details['recipient_id']}" : 'assigned technician');
                $msg = trim($details['message'] ?? '');
                $timelineText = "Reminder sent to {$recipient} by {$actorName}." . ($msg !== '' ? " Message: \"{$msg}\"" : '');
            } elseif (str_starts_with((string) $log->action_type, 'department_')) {
                // Department routing rows are written by employee-service; without a sentence here
                // they were silently dropped from the ticket detail timeline.
                $timelineText = $this->describeDepartmentRoutingEvent((string) $log->action_type, $details, $actorName);
            }

            if ($timelineText) {
                $timeline[] = [
                    'id' => 'timeline-' . $log->log_ID,
                    'type' => $log->action_type === 'reminder_sent' ? 'reminder' : 'system',
                    'text' => $timelineText,
                    'timestamp' => $formattedTime,
                ];
            }
        }

        $statusHistory = [];
        $hasCreateLog = false;
        foreach ($auditLogs as $log) {
            $actor = $log->employee_name ?: 'Employee';
            if ($log->actor_type === 'customer') {
                $actor = $log->customer_name ?: 'Customer';
            } elseif ($log->actor_type === 'system' || (int)$log->action_by_ID === 0) {
                $actor = 'System';
            }

            $details = json_decode($log->details, true) ?? [];
            $logTime = $log->created_at ? Carbon::parse($log->created_at)->toIso8601String() : '';

            if ($log->action_type === 'create') {
                $hasCreateLog = true;
                $statusHistory[] = [
                    'status' => 'Open',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'status_change') {
                $statusHistory[] = [
                    'status' => $details['status'] ?? '',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'assign' || $log->action_type === 'reassign') {
                $statusHistory[] = [
                    'status' => 'Pending Assignment',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'accept' || $log->action_type === 'in_progress') {
                $statusHistory[] = [
                    'status' => 'In Progress',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'hold') {
                $statusHistory[] = [
                    'status' => 'On Hold',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'resume') {
                $statusHistory[] = [
                    'status' => 'In Progress',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'resolve') {
                $statusHistory[] = [
                    'status' => 'Resolved',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'close') {
                $statusHistory[] = [
                    'status' => 'Closed',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'reopen') {
                $statusHistory[] = [
                    'status' => 'In Progress',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'cancel') {
                $statusHistory[] = [
                    'status' => 'Cancelled',
                    'timestamp' => $logTime,
                    'actor' => $actor,
                ];
            } elseif ($log->action_type === 'update') {
                if (($details['field'] ?? '') === 'ticket_status_ID') {
                    $statusName = $statusesMap[$details['new'] ?? 0] ?? 'Unknown';
                    $statusHistory[] = [
                        'status' => $statusName,
                        'timestamp' => $logTime,
                        'actor' => $actor,
                    ];
                }
            }
        }

        if (!$hasCreateLog) {
            array_unshift($statusHistory, [
                'status' => 'Open',
                'timestamp' => $ticket->created_at ? Carbon::parse($ticket->created_at)->toIso8601String() : '',
                'actor' => 'System',
            ]);
        }

        // Deduplicate consecutive identical statuses in status history
        $dedupedStatusHistory = [];
        $lastStatus = null;
        foreach ($statusHistory as $sh) {
            if ($sh['status'] && $sh['status'] !== $lastStatus) {
                $dedupedStatusHistory[] = $sh;
                $lastStatus = $sh['status'];
            }
        }
        $statusHistory = $dedupedStatusHistory;

        $dbNotes = [];
        if (!$isCustomer) {
            $dbNotes = DB::table('internal_notes as in')
                ->join('employees as e', 'e.emp_id', '=', 'in.employee_id')
                ->select('in.*', DB::raw("CONCAT(e.first_name, ' ', e.last_name) as employee_name"))
                ->where('in.ticket_id', $ticketId)
                ->orderBy('in.created_at', 'asc')
                ->get()
                ->map(fn($row) => [
                    'id' => 'note-' . $row->id,
                    'text' => $row->note,
                    'author' => $row->employee_name ?: 'Staff Member',
                    'timestamp' => $row->created_at ? Carbon::parse($row->created_at)->toIso8601String() : '',
                ])
                ->all();
        }

        $dbRemarks = DB::table('ticket_remarks as tr')
            ->join('employees as e', 'e.emp_id', '=', 'tr.employee_id')
            ->select('tr.*', DB::raw("CONCAT(e.first_name, ' ', e.last_name) as employee_name"))
            ->where('tr.ticket_id', $ticketId)
            ->orderBy('tr.created_at', 'asc')
            ->get()
            ->map(fn($row) => [
                'id' => 'remark-' . $row->id,
                'remark' => $row->remark,
                'author' => $row->employee_name ?: 'Staff Member',
                'timestamp' => $row->created_at ? Carbon::parse($row->created_at)->toIso8601String() : '',
            ])
            ->all();

        $auditRemarks = [];
        foreach ($auditLogs as $log) {
            if ($log->action_type === 'status_change') {
                $details = json_decode($log->details, true) ?? [];
                if (!empty($details['remarks'])) {
                    $author = 'Staff Member';
                    if ($log->actor_type === 'customer') {
                        $author = $log->customer_name ?: 'Customer';
                    } elseif ($log->actor_type === 'system' || (int)$log->action_by_ID === 0) {
                        $author = 'System';
                    } elseif ($log->employee_name) {
                        $author = $log->employee_name;
                    }
                    $auditRemarks[] = [
                        'id' => 'audit-remark-' . $log->log_ID,
                        'remark' => $details['remarks'],
                        'status' => $details['status'] ?? null,
                        'author' => $author,
                        'timestamp' => $log->created_at ? Carbon::parse($log->created_at)->toIso8601String() : '',
                    ];
                }
            } elseif ($log->action_type === 'reassign_request') {
                $details = json_decode($log->details, true) ?? [];
                if (!empty($details['reason'])) {
                    $auditRemarks[] = [
                        'id' => 'reassign-remark-' . $log->log_ID,
                        'remark' => 'Reassignment request reason: ' . $details['reason'],
                        'status' => 'Pending Reassignment',
                        'author' => $log->employee_name ?: 'Assigned Employee',
                        'timestamp' => $log->created_at ? Carbon::parse($log->created_at)->toIso8601String() : '',
                    ];
                }
            }
        }

        $rawMergedRemarks = array_merge($dbRemarks, $auditRemarks);
        usort($rawMergedRemarks, function($a, $b) {
            return strcmp($a['timestamp'], $b['timestamp']);
        });

        $allRemarks = [];
        $seenRemarkKeys = [];
        foreach ($rawMergedRemarks as $rem) {
            $norm = strtolower(trim((string)($rem['remark'] ?? '')));
            if ($norm === '') continue;
            $authorKey = strtolower(trim((string)($rem['author'] ?? '')));
            $dedupKey = $norm . '|' . $authorKey;
            if (!isset($seenRemarkKeys[$dedupKey])) {
                $seenRemarkKeys[$dedupKey] = true;
                $allRemarks[] = $rem;
            }
        }

        foreach ($allRemarks as $rem) {
            // Check if remark text is already covered in a timeline status event
            $normRem = strtolower(trim((string)$rem['remark']));
            $alreadyInTimeline = false;
            foreach ($timeline as $tEvt) {
                if (str_contains(strtolower($tEvt['text'] ?? ''), $normRem)) {
                    $alreadyInTimeline = true;
                    break;
                }
            }
            if (!$alreadyInTimeline) {
                $timeline[] = [
                    'id' => 'timeline-remark-' . $rem['id'],
                    'type' => 'remark',
                    'text' => "Remark added by " . $rem['author'] . ": \"" . $rem['remark'] . "\"",
                    'timestamp' => $rem['timestamp'],
                ];
            }
        }

        if (!$isCustomer) {
            foreach ($dbNotes as $note) {
                $timeline[] = [
                    'id' => 'timeline-note-' . $note['id'],
                    'type' => 'internal_note',
                    'text' => "Added staff internal note: \"" . $note['text'] . "\"",
                    'timestamp' => $note['timestamp'],
                ];
            }
        }

        usort($timeline, function($a, $b) {
            return strcmp($a['timestamp'], $b['timestamp']);
        });

        $attachmentCacheKey = "ticket_attachments_data_{$ticketId}";
        $cachedAttachmentData = Cache::get($attachmentCacheKey);
        if ($cachedAttachmentData !== null && is_array($cachedAttachmentData)) {
            $attachments = $cachedAttachmentData['attachments'] ?? [];
            $proofAttachments = $cachedAttachmentData['proofAttachments'] ?? [];
        } else {
            $attachments = [];
            try {
                $resp = Http::timeout(5.0)->get(config('services.attachment.url') . "/api/attachments?ticket_id={$ticketId}");
                if ($resp->successful()) {
                    $attachments = $resp->json('attachments') ?? [];
                }
            } catch (\Exception $e) {
                Log::warning("Failed to fetch attachments for ticket {$ticketId}: " . $e->getMessage());
            }

            if (empty($attachments)) {
                try {
                    $dbAttachments = DB::table('ticket_attachments')
                        ->where('ticket_id', $ticketId)
                        ->get()
                        ->map(function ($row) {
                            return [
                                'id' => $row->attachment_id ?? $row->id,
                                'name' => $row->file_name ?? $row->name,
                                'url' => str_starts_with($row->file_path ?? '', 'http') ? $row->file_path : '/storage/' . ($row->file_path ?? ''),
                                'file_type' => $row->file_type ?? null,
                                'uploaded_at' => $row->uploaded_at ?? $row->created_at ?? null,
                            ];
                        })
                        ->all();
                    if (!empty($dbAttachments)) {
                        $attachments = $dbAttachments;
                    }
                } catch (\Throwable $e) {}
            }

            $proofAttachments = [];
            try {
                $assignments = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->pluck('assignment_ID')
                    ->all();

                foreach ($assignments as $assignmentId) {
                    try {
                        $resp = Http::timeout(1.5)->get(config('services.attachment.url') . "/api/attachments?assignment_id={$assignmentId}");
                        if ($resp->successful()) {
                            $assignmentAttachments = $resp->json('attachments') ?? [];
                            $proofAttachments = array_merge($proofAttachments, $assignmentAttachments);
                        }
                    } catch (\Exception $e) {}
                }

                if (empty($proofAttachments) && !empty($assignments)) {
                    $dbProofs = DB::table('proof_of_completion')
                        ->whereIn('assignment_ID', $assignments)
                        ->get()
                        ->map(function ($row) {
                            return [
                                'id' => $row->proof_ID,
                                'name' => $row->file_name,
                                'url' => str_starts_with($row->file_path, 'http') ? $row->file_path : '/storage/' . $row->file_path,
                                'file_type' => $row->file_type,
                                'size' => $row->file_size,
                                'uploaded_at' => $row->uploaded_at
                            ];
                        })
                        ->all();
                    $proofAttachments = $dbProofs;
                }
            } catch (\Exception $e) {
                Log::warning("Failed to fetch proof attachments for ticket {$ticketId}: " . $e->getMessage());
            }

            $latestRejectionAt = app(ProofReviewService::class)->latestRejectionAt($ticketId);
            if (!empty($proofAttachments)) {
                $proofAttachments = array_map(function ($att) use ($latestRejectionAt) {
                    $isPrevious = false;
                    if ($latestRejectionAt && !empty($att['uploaded_at'])) {
                        try {
                            $isPrevious = Carbon::parse($att['uploaded_at'])->lt($latestRejectionAt);
                        } catch (\Throwable $e) {
                            $isPrevious = false;
                        }
                    }
                    $att['is_previous'] = $isPrevious;
                    return $att;
                }, $proofAttachments);
            }

            try {
                Cache::put($attachmentCacheKey, [
                    'attachments' => $attachments,
                    'proofAttachments' => $proofAttachments,
                ], 60);
            } catch (\Exception $e) {}
        }

        $createdAtIso = $ticket->created_at ? Carbon::parse($ticket->created_at)->toIso8601String() : null;
        $updatedAtIso = $ticket->updated_at ? Carbon::parse($ticket->updated_at)->toIso8601String() : $createdAtIso;
        $resolvedAtIso = $ticket->resolved_at ? Carbon::parse($ticket->resolved_at)->toIso8601String() : null;
        $closedAtIso = $ticket->closed_at ? Carbon::parse($ticket->closed_at)->toIso8601String() : null;

        $assignedEmployees = DB::table('ticket_assignments as ta')
            ->join('employees as e', 'e.emp_id', '=', 'ta.employee_ID')
            ->where('ta.ticket_ID', $ticketId)
            // Spec 0051: closed department manager rows are history, not assignees.
            ->where('ta.assignment_status', '!=', 'department_closed')
            ->select(
                'e.emp_id as id',
                DB::raw("CONCAT(e.first_name, ' ', e.last_name) as name"),
                'e.email',
                'e.department',
                'e.role',
                'e.is_active',
                'e.last_seen_at',
                'ta.assignment_status',
                'ta.assigned_at',
                'ta.accepted_at',
                // Spec 0038 AC-7 / AC-8: per assignee activity and reminder cooldown.
                'ta.completed_at',
                'ta.last_reminder_sent_at'
            )
            ->orderBy('ta.assigned_at')
            ->orderBy('ta.assignment_ID')
            ->get();

        // Feedback still rates everyone who worked the ticket, including people a reopen
        // released, so it keeps the full history.
        $assignmentHistory = $assignedEmployees;

        // Rows a reopen ended ('reopened_unassigned') are history: until CS assigns someone
        // again, the reopened ticket has no current assignee.
        $assignedEmployees = $assignedEmployees
            ->reject(fn ($e) => $e->assignment_status === 'reopened_unassigned')
            ->values();

        $assigned = $assignedEmployees->pluck('id')->map(fn($id) => (int)$id)->all();
        $primaryAssignedName = $assignedEmployees->first()?->name;

        if (!$primaryAssignedName && $ticket->assigned_to) {
            $primaryAssignedName = DB::table('employees')
                ->where('emp_id', $ticket->assigned_to)
                ->select(DB::raw("CONCAT(first_name, ' ', last_name) as name"))
                ->value('name');
        }

        $assignedDepartments = $this->uniqueDepartmentsFrom(
            $assignedEmployees->pluck('department')->all()
        );
        if (empty($assignedDepartments) && !empty($assigned)) {
            $assignedDepartments = $this->uniqueDepartmentsFrom(
                DB::table('employees')
                    ->whereIn('emp_id', $assigned)
                    ->pluck('department')
                    ->all()
            );
        }
        $department = $assignedDepartments[0] ?? null;

        $feedbackPersonnel = $this->feedbackPersonnel($ticketId, $ticket->status_name ?? '', $assignmentHistory);

        $equipmentType = $ticket->equipment_type ?: ($ticket->category_name ? ($ticket->category_name . ' Equipment') : 'Medical Equipment');

        return [
            'id' => TicketNumberGeneratorService::refFor($ticket->ticket_ID, $ticket->ticket_number ?? null),
            'ticket_ID' => $ticket->ticket_ID,
            'title' => $ticket->title,
            'description' => $ticket->description,
            'category' => $ticket->category_name,
            'problem_category_ID' => $ticket->problem_category_ID,
            // Branch slug and display name: staff screens limit branch scoped categories to this branch.
            'branch_id' => $ticket->branch_id,
            'branch_name' => $ticket->branch_name,
            'machine_ID' => $ticket->machine_ID,
            'machine_name' => $ticket->machine_name,
            'serial_number' => $ticket->serial_number,
            // Free-text equipment / software name typed by staff on internal tickets.
            'equipment_name' => $ticket->equipment_name ?? null,
            'machine_model' => $ticket->machine_model ?? null,
            'machine_brand' => $ticket->machine_brand ?? null,
            'equipment_type' => $equipmentType,
            'equipmentType' => $equipmentType,
            'equipment_category' => $equipmentType,
            // Staff get the full contract; customers only its status and end date.
            'contract' => app(ContractService::class)->ticketContract(
                $ticket->machine_ID !== null ? (int) $ticket->machine_ID : null,
                $ticket->contract_status_at_open ?? null,
                !$isCustomer
            ),
            'contract_status_at_open' => $isCustomer ? null : ($ticket->contract_status_at_open ?? null),
            'status' => $ticket->status_name,
            'custom_status' => CustomStatusLabel::fromJoinedRow($ticket),
            'ticket_status_ID' => (int) $ticket->ticket_status_ID,
            'in_progress_owner' => $ticket->in_progress_owner,
            // Status the ticket was in before going On Hold; it resumes there, so the stepper shows that step.
            'held_from_status_ID' => $ticket->held_from_status_ID !== null ? (int) $ticket->held_from_status_ID : null,
            'state' => $this->stateMachine->resolveState($ticket),
            'allowed_transitions' => $this->stateMachine->getAllowedTransitions($this->stateMachine->resolveState($ticket)),
            // Whether the customer may cancel now: also true for a reopened ticket nobody has been
            // assigned to since the reopen, which reads In Progress while it waits for CS.
            'can_cancel' => $isCustomer && !empty($this->customerCancellableTicketIds([$ticket])),
            // Reopened and back with CS, nobody assigned since: shown as "Reopened" to customers.
            'reopened_awaiting_cs' => !empty($this->reopenedAwaitingCsTicketIds([$ticket])),
            'priority' => $ticket->priority_name,
            'priority_color' => $ticket->priority_color ?? null,
            'date' => $createdAtIso,
            'lastUpdate' => $updatedAtIso,
            'created_at' => $createdAtIso,
            'updated_at' => $updatedAtIso,
            'date_created' => $createdAtIso,
            'last_updated' => $updatedAtIso,
            'slaStatus' => $this->slaLabel($ticket->created_at, $ticket),
            'sla' => $this->slaLabel($ticket->created_at, $ticket),
            'sla_status' => $this->slaLabel($ticket->created_at, $ticket),
            'resolution_due_at' => (!empty($ticket->resolution_due_at)) ? Carbon::parse($ticket->resolution_due_at)->toIso8601String() : null,
            'response_due_at' => (!empty($ticket->response_due_at)) ? Carbon::parse($ticket->response_due_at)->toIso8601String() : null,
            'first_response_at' => (!empty($ticket->first_response_at)) ? Carbon::parse($ticket->first_response_at)->toIso8601String() : null,
            'response_sla_status' => $ticket->response_sla_status ?? ($this->slaService->evaluateSlaStatusForTicket($ticket)['response_sla_status'] ?? null),
            'sla_metrics' => $this->slaService->computeTicketSlaMetrics($ticket),
            // Managers the ticket is escalated to, by hand or automatically on an SLA breach.
            'escalated_to' => $isCustomer ? [] : $this->escalatedTo($ticket),
            'equipment' => $ticket->machine_name ? ($ticket->machine_name . ($ticket->serial_number ? ' - ' . $ticket->serial_number : '')) : ($ticket->serial_number ?: ($ticket->equipment_name ?: 'Not specified')),
            'customer' => (bool) $ticket->is_internal
                ? (($ticket->requester_employee_name !== '' && $ticket->requester_employee_name !== null)
                    ? $ticket->requester_employee_name
                    : ($ticket->requested_by ? 'Employee #' . $ticket->requested_by : 'Internal Requester'))
                : ($ticket->client_name ?: 'Unknown Customer'),
            // The requester's email (customer, or the employee for internal tickets), when on file.
            'customer_email' => (bool) $ticket->is_internal
                ? ($ticket->requester_employee_email ?: null)
                : ($ticket->client_email ?: null),
            'accepted' => $accepted,
            'assigned_employee' => $primaryAssignedName,
            'assigned_employee_name' => $primaryAssignedName,
            'assigned_to_name' => $primaryAssignedName,
            // The people the customer rates on the feedback form, once the ticket is Resolved or Closed.
            'feedback_personnel' => $feedbackPersonnel['people'],
            'feedback_resolved_by_cs_only' => $feedbackPersonnel['cs_only'],
            // Spec 0038 security model: customers see assignee names and departments only.
            'assigned_employees' => $isCustomer
                ? $assignedEmployees->map(fn ($e) => [
                    'id' => (int) $e->id,
                    'name' => $e->name,
                    'department' => $e->department,
                    'assignment_status' => $e->assignment_status,
                    'completed_at' => $e->completed_at,
                ])->values()->all()
                : $assignedEmployees->map(function ($e) {
                    // Spec 0035 presence for staff: online only on a fresh heartbeat, never assumed.
                    $onlineSince = now()->subSeconds(max(1, (int) config('presence.online_window_seconds', 90)));
                    $isOnline = (bool) $e->is_active
                        && !empty($e->last_seen_at)
                        && Carbon::parse($e->last_seen_at)->greaterThanOrEqualTo($onlineSince);
                    $row = (array) $e;
                    unset($row['last_seen_at']);
                    $row['presence'] = !$e->is_active ? 'inactive' : ($isOnline ? 'online' : 'offline');
                    $row['is_online'] = $isOnline;
                    return $row;
                })->values()->all(),
            // Unacknowledged department manager reassignment (staff only; customers never see it).
            'manager_reassignment' => $isCustomer ? null : app(ManagerReassignmentNotice::class)->pendingForTicket((int) $ticketId),
            'reassignmentRequested' => !empty($pendingReassign),
            'reassignmentReason' => $pendingReassign ? $pendingReassign->reason : null,
            'reassignmentRequestedBy' => $pendingReassign ? ($pendingReassign->requesting_employee_name ?: 'Assigned Employee') : null,
            'reassignmentDepartment' => $pendingReassign ? ($pendingReassign->requesting_employee_department ?: $department) : $department,
            'reassignmentRequestedAt' => $pendingReassign ? ($pendingReassign->requested_at ? Carbon::parse($pendingReassign->requested_at)->toIso8601String() : ($pendingReassign->created_at ? Carbon::parse($pendingReassign->created_at)->toIso8601String() : null)) : null,
            'reassignmentEmployeeId' => $pendingReassign ? (int)$pendingReassign->employee_id : null,
            'deniedReassignment' => !empty($deniedReassign),
            'reassignmentDenied' => !empty($deniedReassign),
            'disapprovalReason' => $actualDenyReason,
            'reassignmentDenyReason' => $actualDenyReason,
            // Spec 0048 (AC-9, AC-12, AC-15): staff only; omitted entirely for customers below.
            ...($isCustomer ? [] : app(HoldRequestService::class)->detailsFor($ticket)),
            'triage_lock' => $isCustomer ? null : app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)->activeLockFor((int) $ticket->ticket_ID),
            'proofRejected' => (bool)$ticket->proof_rejected,
            'rejectionReason' => $ticket->rejection_reason,
            'resolved_at' => $resolvedAtIso,
            'closed_at' => $closedAtIso,
            'internalNotes' => $dbNotes,
            'remarks' => $allRemarks,
            'remarks_history' => $allRemarks,
            'timeline' => $timeline,
            'attachments' => $attachments,
            'proofAttachments' => $proofAttachments,
            'proofFiles' => $proofAttachments,
            'assigned' => $assigned,
            'department' => $department,
            'departments' => $assignedDepartments,
            'status_history' => $statusHistory,
            'ticket_type' => $ticket->ticket_type ?? 'External',
            'is_internal' => (bool)$ticket->is_internal,
            'requested_by' => $ticket->requested_by !== null ? (int) $ticket->requested_by : null,
            'last_reminder_sent_at' => $ticket->last_reminder_sent_at ? Carbon::parse($ticket->last_reminder_sent_at)->toIso8601String() : null,
            // Work logs are internal effort records, so customers never receive them. Staff
            // get the author's name with each entry, since a reassigned ticket mixes logs
            // from several technicians.
            'worklogs' => $isCustomer ? [] : DB::table('work_logs as wl')
                ->leftJoin('employees as we', 'we.emp_id', '=', 'wl.employee_id')
                ->where('wl.ticket_id', $ticketId)
                ->orderBy('wl.log_date', 'desc')
                ->orderBy('wl.created_at', 'desc')
                ->get([
                    'wl.*',
                    DB::raw("TRIM(CONCAT(COALESCE(we.first_name, ''), ' ', COALESCE(we.last_name, ''))) as employee_name"),
                ]),
            // Spec 0043 (AC-20): the reclassify modal lists only this customer's registered machines.
            'customer_machines' => (!$isCustomer && !$ticket->is_internal)
                ? DB::table('machines')
                    ->whereIn('client_ID', app(HospitalScope::class)->memberIds((int) $ticket->created_by))
                    ->orderBy('machine_name')
                    ->get(['machine_ID', 'machine_name', 'serial_number'])
                    ->map(fn ($m) => [
                        'machine_ID' => (int) $m->machine_ID,
                        'machine_name' => $m->machine_name,
                        'serial_number' => $m->serial_number,
                        'label' => trim($m->machine_name . ($m->serial_number ? ' - ' . $m->serial_number : '')),
                    ])->values()->all()
                : [],
        ];
    }

    /**
     * Spec 0047 (AC-6): on a customer's own edit the category is never chosen directly; it follows
     * the equipment or software item. Changing the item must name one of the customer's own
     * pickable items, and the category is set again from it. Adjusts $validated in place.
     */
    protected function customerEditError(object $ticket, array &$validated, int $clientId): ?array
    {
        $reject = fn (string $field, string $message) => [
            'status' => 422,
            'data' => ['message' => $message, 'errors' => [$field => [$message]]],
        ];

        // The category is read only for customers; any value sent is ignored.
        unset($validated['problem_category_ID']);

        if (!array_key_exists('machine_ID', $validated)) {
            return null;
        }

        if ($validated['machine_ID'] === null) {
            return $reject('machine_ID', 'Choose one of your registered equipment or software.');
        }

        $assets = app(CustomerAssetService::class);
        $asset = $assets->findPickable($clientId, (int) $validated['machine_ID']);
        if (!$asset) {
            return $reject('machine_ID', 'Choose one of your registered equipment or software.');
        }

        $validated['problem_category_ID'] = $assets->categoryIdFor((string) $asset->asset_type);

        return null;
    }

    /**
     * Update ticket properties, status, or details.
     */
    public function updateTicket(int $ticketId, array $validated, $user): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        // 1. Client cross-ticket and internal ticket isolation
        if ($user instanceof \App\Models\Client) {
            if ((int)$ticket->is_internal !== 0 || !app(\App\Services\HospitalScope::class)->sharesHospital((int) $user->id, (int) $ticket->created_by)) {
                return ['status' => 403, 'data' => ['message' => 'You do not have permission to update this ticket.', 'code' => 'NOT_OWNER']];
            }
        }

        if ($ticket->is_internal && $user instanceof \App\Models\Client) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        // Spec 0048 (AC-2, AC-6): employees cannot set Pending (7) or On Hold (11) themselves; they
        // file a hold request for CS. While one is pending they cannot change the status at all.
        $isEmployeeCaller = !($user instanceof \App\Models\Client) && !RoleHelper::isCsOrAdmin($user);
        $requestedStatus = array_key_exists('ticket_status_ID', $validated) && $validated['ticket_status_ID'] !== null
            ? (int) $validated['ticket_status_ID']
            : null;
        if ($isEmployeeCaller && $requestedStatus !== null) {
            if (in_array($requestedStatus, [TicketStateMachine::STATUS_ID_PENDING, TicketStateMachine::STATUS_ID_ON_HOLD], true)) {
                return [
                    'status' => 422,
                    'data' => [
                        'message' => 'Employees cannot set Pending or On Hold directly. Send an On Hold request for Customer Service to review.',
                        'code' => 'HOLD_APPROVAL_REQUIRED',
                    ],
                ];
            }
            if ($requestedStatus !== (int) $ticket->ticket_status_ID
                && DB::table(HoldRequestRecorder::TABLE)->where('ticket_ID', $ticketId)->where('status', HoldRequestRecorder::STATUS_PENDING)->exists()) {
                return [
                    'status' => 409,
                    'data' => [
                        'message' => 'On Hold request pending CS review. The status cannot change until Customer Service decides.',
                        'code' => 'HOLD_REQUEST_PENDING',
                    ],
                ];
            }
        }

        // 2. Reject status 11 (On Hold) via generic update endpoint
        if (array_key_exists('ticket_status_ID', $validated) && (int) $validated['ticket_status_ID'] === 11) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'Status 11 (On Hold) cannot be set via the generic update endpoint. Use POST /tickets/{id}/hold with a mandatory reason.',
                    'code' => 'USE_DEDICATED_HOLD_ENDPOINT',
                ],
            ];
        }

        // 3. Reject resuming a ticket that is On Hold via generic update endpoint
        if ((int) $ticket->ticket_status_ID === 11 && array_key_exists('ticket_status_ID', $validated) && (int) $validated['ticket_status_ID'] !== 11) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'Tickets on hold must be resumed via POST /tickets/{id}/resume.',
                    'code' => 'USE_DEDICATED_HOLD_ENDPOINT',
                ],
            ];
        }

        // 4. Treat status 8 (or status 2 when ticket is in status 3 or 4) as Reopen
        $statusToSet = array_key_exists('ticket_status_ID', $validated) && $validated['ticket_status_ID'] !== null
            ? (int) $validated['ticket_status_ID']
            : null;

        // Reject re-escalation if already escalated
        if ($statusToSet === 5 && (int)$ticket->ticket_status_ID === 5) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'This ticket is already escalated and cannot be escalated again.',
                    'code' => 'ALREADY_ESCALATED',
                ],
            ];
        }

        // An escalation must reach someone: the department's team lead, or else the branch admin.
        // Superadmins never stand in, so with neither (and no explicit assignee) it is refused.
        if ($statusToSet === 5 && empty($validated['assigned_to'])
            && empty(app(EscalationChain::class)->firstStep($ticket)['ids'])) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'This ticket cannot be escalated: its department has no team lead and its branch has no branch admin.',
                    'code' => 'NO_ESCALATION_RECIPIENT',
                ],
            ];
        }

        // When CS picked specific team leads, at least one of them must be a valid first-step recipient.
        if ($statusToSet === 5 && !empty($validated['escalation_recipient_ids'])) {
            $picked = array_map('intval', $validated['escalation_recipient_ids']);
            if (empty(array_intersect($picked, app(EscalationChain::class)->firstStep($ticket)['ids']))) {
                return [
                    'status' => 422,
                    'data' => [
                        'message' => 'None of the selected people can receive this escalation. Reload the dialog and pick from the listed team leads.',
                        'code' => 'INVALID_ESCALATION_RECIPIENT',
                    ],
                ];
            }
        }

        $isReopenAttempt = ($statusToSet === 8) || ($statusToSet === 2 && in_array((int)$ticket->ticket_status_ID, [3, 4], true));
        if ($isReopenAttempt) {
            $reason = $validated['reason'] ?? $validated['rejection_reason'] ?? null;
            return $this->reopenTicket($ticketId, $user, $reason);
        }

        // 5. Ownership / permission checks on customer setting status 3 or 4
        if ($user instanceof \App\Models\Client && ($statusToSet === 3 || $statusToSet === 4)) {
            if (!app(\App\Services\HospitalScope::class)->sharesHospital((int) $user->id, (int) $ticket->created_by) || (int)$ticket->is_internal !== 0) {
                return ['status' => 403, 'data' => ['message' => 'You do not have permission to update this ticket.', 'code' => 'NOT_OWNER']];
            }
        }

        // 6. Check closed/cancelled classification edit restriction
        $isClosedOrCancelled = in_array((int)$ticket->ticket_status_ID, [4, 5, 9], true);
        $attemptsCategoryChange = array_key_exists('problem_category_ID', $validated) && $validated['problem_category_ID'] !== null && (int)$validated['problem_category_ID'] !== (int)$ticket->problem_category_ID;
        $attemptsPriorityChange = array_key_exists('priority_ID', $validated) && $validated['priority_ID'] !== null && (int)$validated['priority_ID'] !== (int)($ticket->priority_ID ?? 1);

        if ($isClosedOrCancelled && ($attemptsCategoryChange || $attemptsPriorityChange)) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'Cannot edit classification of a closed or cancelled ticket.',
                    'code' => 'TICKET_CLOSED',
                ],
            ];
        }

        // 7. Content & Classification editing permission rules
        if ($user instanceof \App\Models\Client) {
            $isEditingContent = array_key_exists('title', $validated) ||
                array_key_exists('description', $validated) ||
                array_key_exists('problem_category_ID', $validated) ||
                array_key_exists('machine_ID', $validated);

            if ($isEditingContent) {
                $statusName = DB::table('ticket_statuses')->where('ticket_status_ID', $ticket->ticket_status_ID)->value('status_name');
                $isOpen = ($ticket->ticket_status_ID == 1 || strtolower((string) $statusName) === 'open');
                $isAssigned = !empty($ticket->assigned_to);

                if (!$isOpen || $isAssigned) {
                    return ['status' => 403, 'data' => ['message' => 'Tickets can only be edited while Open and not yet assigned to an employee.']];
                }
            }

            if (array_key_exists('priority_ID', $validated) && $validated['priority_ID'] !== null) {
                return ['status' => 403, 'data' => ['message' => 'Customers cannot edit ticket priority.', 'code' => 'FORBIDDEN']];
            }

            // Spec 0043 (AC-17): category and machine rules for a customer's own edit.
            $customerEditError = $this->customerEditError($ticket, $validated, (int) $user->id);
            if ($customerEditError !== null) {
                return $customerEditError;
            }
            // The category may now follow a new item, so the SLA recalculation below sees it.
            $attemptsCategoryChange = array_key_exists('problem_category_ID', $validated) && $validated['problem_category_ID'] !== null
                && (int) $validated['problem_category_ID'] !== (int) $ticket->problem_category_ID;
        } else {
            // Staff / Employee edits:
            // Category edits: Customer service, admin, superadmin may edit on any non-closed ticket.
            if ($attemptsCategoryChange && !RoleHelper::isCsOrAdmin($user)) {
                return [
                    'status' => 403,
                    'data' => [
                        'message' => 'Only Customer Service or Administrators can edit ticket category.',
                        'code' => 'FORBIDDEN',
                    ],
                ];
            }
        }

        // A new category must be visible to the ticket's own branch (its stored branch_id).
        if ($attemptsCategoryChange && ($visibilityError = $this->categoryVisibilityError((int) $validated['problem_category_ID'], $ticket->branch_id ?? null))) {
            return $visibilityError;
        }

        // Spec 0043 (AC-20): nobody is assigned to a ticket that still needs classification.
        if (array_key_exists('assigned_to', $validated) && $validated['assigned_to'] !== null && $ticket->problem_category_ID === null) {
            return ['status' => 422, 'data' => ['message' => 'Classify this ticket before assigning.', 'code' => 'NEEDS_CLASSIFICATION']];
        }

        // 8. State machine validation if ticket_status_ID is present
        if ($statusToSet !== null) {
            $currentState = $this->stateMachine->resolveState($ticket);
            $targetState = $this->stateMachine->resolveTargetState($statusToSet, $ticket, [
                'user' => $user,
                'proof_rejected' => $validated['proof_rejected'] ?? false,
            ]);

            try {
                $this->stateMachine->validateTransition($ticket, $currentState, $targetState, [
                    'user' => $user,
                    'proof_rejected' => $validated['proof_rejected'] ?? false,
                ]);
            } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
                return [
                    'status' => 422,
                    'data' => [
                        'message' => $e->getMessage(),
                        'code' => 'INVALID_TICKET_TRANSITION',
                        'from_status' => $e->fromStatus,
                        'to_status' => $e->toStatus,
                        'allowed_statuses' => $e->allowedStatuses,
                    ]
                ];
            }

            // Spec 0038 AC-32 / AC-33: CS must open every proof file before approving.
            $proofGate = app(ProofReviewService::class)->approvalGateError($ticket, (int) $statusToSet, $user);
            if ($proofGate !== null) {
                return $proofGate;
            }

            if ($statusToSet === 3 && $ticket->is_internal) {
                $isCS = RoleHelper::isCsOrAdmin($user);
                if (!$isCS) {
                    return ['status' => 403, 'data' => ['message' => 'Only the assigned employee or customer service can resolve an internal ticket.']];
                }
            }

            if ($statusToSet === 4 && $ticket->is_internal) {
                $isCS = RoleHelper::isCsOrAdmin($user);
                $isRequestor = ($user && !($user instanceof \App\Models\Client) && $user->emp_id == $ticket->requested_by);
                if (!$isCS && !$isRequestor) {
                    return ['status' => 403, 'data' => ['message' => 'Only the requestor or a customer service agent can close an internal ticket.']];
                }
            }

            if ($statusToSet === 3) {
                $department = DB::table('employees')
                    ->where('emp_id', $ticket->assigned_to)
                    ->value('department');
                if (empty($department)) {
                    return ['status' => 422, 'data' => ['message' => 'Cannot resolve ticket: Department is not set.']];
                }
                $hasAssignment = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('assignment_status', '!=', 'department_closed')
                    ->exists();
                if (!$hasAssignment) {
                    return ['status' => 422, 'data' => ['message' => 'Cannot resolve ticket: No employees are assigned.']];
                }
            }
        }

        $assignedBy = 2;
        $actorType = 'employee';
        if ($user && ($user instanceof \App\Models\Client || ($user->role ?? '') === 'customer')) {
            $actorType = 'customer';
            $assignedBy = $user->id ?? $user->client_id ?? 1;
        } else {
            if ($user && isset($user->emp_id)) {
                $assignedBy = $user->emp_id;
            } else {
                $assignedBy = DB::table('employees')
                    ->where('email', $validated['assigned_by_email'] ?? '')
                    ->value('emp_id') ?? 2;
            }
        }

        $changes = [];

        if ($statusToSet !== null) {
            if ($ticket->ticket_status_ID != $statusToSet) {
                $changes[] = ['field' => 'ticket_status_ID', 'old' => $ticket->ticket_status_ID, 'new' => $statusToSet];
            }
        }

        if (array_key_exists('priority_ID', $validated) && $validated['priority_ID'] !== null) {
            if ($ticket->priority_ID != $validated['priority_ID']) {
                $changes[] = ['field' => 'priority_ID', 'old' => $ticket->priority_ID, 'new' => $validated['priority_ID']];
            }
        }

        if (array_key_exists('proof_rejected', $validated)) {
            if ((bool)$ticket->proof_rejected != (bool)$validated['proof_rejected']) {
                $changes[] = ['field' => 'proof_rejected', 'old' => $ticket->proof_rejected, 'new' => $validated['proof_rejected']];
            }
        }

        if (array_key_exists('rejection_reason', $validated)) {
            if ($ticket->rejection_reason != $validated['rejection_reason']) {
                $changes[] = ['field' => 'rejection_reason', 'old' => $ticket->rejection_reason, 'new' => $validated['rejection_reason']];
            }
        }

        if (array_key_exists('title', $validated) && $validated['title'] !== null) {
            $newTitle = strip_tags(trim($validated['title']));
            if ($ticket->title !== $newTitle) {
                $changes[] = ['field' => 'title', 'old' => $ticket->title, 'new' => $newTitle];
            }
        }

        if (array_key_exists('description', $validated) && $validated['description'] !== null) {
            $newDesc = strip_tags(trim($validated['description']));
            if ($ticket->description !== $newDesc) {
                $changes[] = ['field' => 'description', 'old' => $ticket->description, 'new' => $newDesc];
            }
        }

        if (array_key_exists('problem_category_ID', $validated) && $validated['problem_category_ID'] !== null) {
            if ($ticket->problem_category_ID != $validated['problem_category_ID']) {
                $changes[] = ['field' => 'problem_category_ID', 'old' => $ticket->problem_category_ID, 'new' => $validated['problem_category_ID']];
            }
        }

        if (array_key_exists('machine_ID', $validated) && $validated['machine_ID'] !== null) {
            if ($ticket->machine_ID != $validated['machine_ID']) {
                $changes[] = ['field' => 'machine_ID', 'old' => $ticket->machine_ID, 'new' => $validated['machine_ID']];
            }
        } elseif (array_key_exists('machine_ID', $validated) && $ticket->machine_ID !== null
            && app(CategoryDepartmentResolver::class)->isSoftware(
                !empty($validated['problem_category_ID']) ? (int) $validated['problem_category_ID']
                    : ($ticket->problem_category_ID !== null ? (int) $ticket->problem_category_ID : null)
            )) {
            // Spec 0043 (AC-15): saving a Software ticket clears any stale machine.
            $changes[] = ['field' => 'machine_ID', 'old' => $ticket->machine_ID, 'new' => null];
        }

        if (array_key_exists('assigned_to', $validated) && $validated['assigned_to'] !== null) {
            if ($ticket->assigned_to != $validated['assigned_to']) {
                $changes[] = ['field' => 'assigned_to', 'old' => $ticket->assigned_to, 'new' => $validated['assigned_to']];
            }
        }

        if (array_key_exists('escalation_reason', $validated) && $validated['escalation_reason'] !== null) {
            $changes[] = ['field' => 'escalation_reason', 'old' => $ticket->escalation_reason ?? null, 'new' => $validated['escalation_reason']];
        }

        if (empty($changes)) {
            return ['status' => 200, 'data' => ['message' => 'No changes to update.']];
        }

        DB::transaction(function () use ($ticketId, $validated, $assignedBy, $changes, $ticket, $actorType, $attemptsCategoryChange, $attemptsPriorityChange) {
            $update = ['updated_at' => now()];
            if (array_key_exists('ticket_status_ID', $validated) && $validated['ticket_status_ID'] !== null) {
                $statusToSet = (int) $validated['ticket_status_ID'];

                $update['ticket_status_ID'] = $statusToSet;
                if ($statusToSet === 2) {
                    $update['in_progress_owner'] = !empty($ticket->assigned_to) ? TicketStateMachine::OWNER_EMPLOYEE : TicketStateMachine::OWNER_CS;
                } elseif (in_array($statusToSet, [3, 4, 9, 10], true)) {
                    $update['in_progress_owner'] = null;
                } elseif ($statusToSet === 5) {
                    $update['in_progress_owner'] = null;
                    $escReason = $validated['escalation_reason'] ?? $validated['reason'] ?? null;
                    if ($escReason) {
                        $update['escalation_reason'] = $escReason;
                    }
                    if (!empty($validated['assigned_to'])) {
                        $newAssignedTo = (int) $validated['assigned_to'];
                        $update['assigned_to'] = $newAssignedTo;

                        DB::table('ticket_assignments')->where('ticket_ID', $ticketId)->delete();
                        DB::table('ticket_assignments')->insert([
                            'ticket_ID' => $ticketId,
                            'employee_ID' => $newAssignedTo,
                            'assigned_by' => $assignedBy,
                            'assignment_status' => 'assigned',
                            'assigned_at' => now(),
                            'created_at' => now(),
                            'updated_at' => now(),
                        ]);

                        // Spec 0039 (AC-1, AC-3): everyone else stops holding it, the new assignee starts.
                        $holders = DB::table(AssignmentPeriodRecorder::TABLE)
                            ->where('ticket_ID', $ticketId)
                            ->whereNull('released_at')
                            ->where('employee_ID', '!=', $newAssignedTo)
                            ->pluck('employee_ID')
                            ->all();
                        $this->periods()->release($ticketId, AssignmentPeriodRecorder::REASON_REASSIGNED, $holders);
                        $this->periods()->open($ticketId, $newAssignedTo, (int) $assignedBy);
                    }
                }
                
                if ($statusToSet == 3 || $statusToSet == 4) {
                    if (!$ticket->resolved_at) {
                        $update['resolved_at'] = now();
                    }
                    if ($statusToSet == 4) {
                        $update['closed_at'] = now();
                    }
                    try {
                        $this->slaService->recordResolution($ticketId, now());
                    } catch (\Exception $e) {
                        Log::warning("Failed to record resolution SLA in updateTicket: " . $e->getMessage());
                    }
                }

                // Spec 0039 (AC-3): Resolved, Closed or Discarded ends every holding period.
                if ((int) $ticket->ticket_status_ID !== $statusToSet) {
                    $this->periods()->releaseForStatus($ticketId, $statusToSet);

                    // Spec 0048 (AC-16): a status change that does not end On Hold cancels a pending hold request.
                    $endsOnHold = $this->stateMachine->resolveTargetState($statusToSet, $ticket) === TicketStateMachine::STATE_ON_HOLD;
                    if (!$endsOnHold) {
                        app(HoldRequestRecorder::class)->cancelForTransition((int) $ticketId, $statusToSet);
                    }
                }

                if ($actorType === 'employee') {
                    try {
                        $this->slaService->recordFirstResponse($ticketId, now());
                    } catch (\Exception $e) {}
                }
                
                if ($statusToSet == 2 && $ticket->ticket_status_ID == 6) {
                    $isProofRejection = (array_key_exists('proof_rejected', $validated) && $validated['proof_rejected']);
                    if (!$isProofRejection) {
                        $update['resolved_at'] = null;
                        $update['closed_at'] = null;
                        $update['proof_rejected'] = false;
                        $update['rejection_reason'] = null;
                        $update['assigned_to'] = null;
                        DB::table('ticket_assignments')->where('ticket_ID', $ticketId)->delete();
                        // Spec 0039 (AC-3): the ticket goes back to CS with no assignee.
                        $this->periods()->release($ticketId, AssignmentPeriodRecorder::REASON_RETURNED_TO_CS);
                    } else {
                        $update['resolved_at'] = null;
                        $update['closed_at'] = null;
                    }
                }
            }
            if (array_key_exists('priority_ID', $validated) && $validated['priority_ID'] !== null) {
                $update['priority_ID'] = $validated['priority_ID'];
            }
            if (array_key_exists('proof_rejected', $validated)) {
                $update['proof_rejected'] = $validated['proof_rejected'];
            }
            if (array_key_exists('rejection_reason', $validated)) {
                $update['rejection_reason'] = $validated['rejection_reason'];
            }
            if (array_key_exists('title', $validated) && $validated['title'] !== null) {
                $update['title'] = strip_tags(trim($validated['title']));
            }
            if (array_key_exists('description', $validated) && $validated['description'] !== null) {
                $update['description'] = strip_tags(trim($validated['description']));
            }
            if (array_key_exists('problem_category_ID', $validated) && $validated['problem_category_ID'] !== null) {
                $update['problem_category_ID'] = $validated['problem_category_ID'];
            }
            if (array_key_exists('machine_ID', $validated) && $validated['machine_ID'] !== null) {
                $update['machine_ID'] = $validated['machine_ID'];
            } elseif (collect($changes)->contains(fn ($c) => $c['field'] === 'machine_ID' && $c['new'] === null)) {
                $update['machine_ID'] = null;
            }
            if (array_key_exists('assigned_to', $validated) && $validated['assigned_to'] !== null && empty($update['assigned_to'])) {
                $update['assigned_to'] = (int) $validated['assigned_to'];
            }
            if (array_key_exists('escalation_reason', $validated) && $validated['escalation_reason'] !== null && empty($update['escalation_reason'])) {
                $update['escalation_reason'] = $validated['escalation_reason'];
            }

            DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);

            // Recalculate SLA if category or priority changed
            if ($attemptsCategoryChange || $attemptsPriorityChange) {
                try {
                    $newCat = $validated['problem_category_ID'] ?? $ticket->problem_category_ID;
                    $newPrio = $validated['priority_ID'] ?? ($ticket->priority_ID ?? 1);
                    $this->slaService->recalculateForReclassification($ticketId, $newCat, $newPrio);
                } catch (\Throwable $e) {
                    Log::warning("SLA recalculateForReclassification failed in updateTicket: " . $e->getMessage());
                }
            }

            foreach ($changes as $chg) {
                $actionType = 'update';
                if ($chg['field'] === 'problem_category_ID' || $chg['field'] === 'priority_ID') {
                    $actionType = 'update';
                }

                DB::table('ticket_audit_logs')->insert([
                    'ticket_ID' => $ticketId,
                    'action_type' => $actionType,
                    'action_by_ID' => $assignedBy,
                    'actor_type' => $actorType,
                    'details' => json_encode($chg),
                    'created_at' => now(),
                ]);
            }
        });

        // This endpoint writes status and assignee directly, so it tells the escalation countdown
        // itself: leaving Escalated ends it, and a team lead reassigning counts as acting on it.
        try {
            $stepUp = app(EscalationStepUpService::class);
            $staffActorId = $actorType === 'customer' ? null : ((int) $assignedBy ?: null);
            if ($statusToSet !== null && $statusToSet !== 5 && (int) $ticket->ticket_status_ID !== $statusToSet) {
                $stepUp->onStatusChanged($ticketId, (int) $ticket->ticket_status_ID, $statusToSet, $staffActorId);
            }
            if (collect($changes)->contains(fn ($c) => $c['field'] === 'assigned_to')) {
                $stepUp->onAssigneesChanged($ticketId, $staffActorId);
            }
        } catch (\Throwable $e) {
            Log::warning("Failed to update the escalation step up timer for ticket #{$ticketId}: " . $e->getMessage());
        }

        if ($statusToSet === 5) {
            $escReason = $validated['escalation_reason'] ?? $validated['reason'] ?? 'Escalated by Customer Service for supervisory review.';
            $ticketRef = TicketNumberGeneratorService::refFor($ticketId);
            $ticketTitle = $ticket->title ?? "Ticket #{$ticketId}";

            // Escalation goes to the team lead of each assigned employee's department (for example
            // the IT and the Service team leads when one IT and one Service employee are assigned).
            // A department with no team lead escalates straight to the branch admin of the ticket's
            // branch. An explicit assigned_to still counts.
            $escalationManagerIds = [];
            $escalationLevel = EscalationChain::LEVEL_TEAM_LEAD;
            try {
                $freshTicket = DB::table('tickets')->where('ticket_ID', $ticketId)->first() ?? $ticket;
                $step = app(EscalationChain::class)->firstStep($freshTicket);
                // CS may narrow the first step to the team leads it picked (never anyone outside it).
                if (!empty($validated['escalation_recipient_ids'])) {
                    $picked = array_values(array_intersect($step['ids'], array_map('intval', $validated['escalation_recipient_ids'])));
                    if (!empty($picked)) {
                        $step['ids'] = $picked;
                    }
                }
                $escalationLevel = $step['level'];
                $escalationManagerIds = $step['ids'];
            } catch (\Throwable $e) {
                Log::warning("Failed to resolve escalation managers for ticket #{$ticketId}: " . $e->getMessage());
            }
            if (!empty($validated['assigned_to'])) {
                $escalationManagerIds[] = (int) $validated['assigned_to'];
            }
            $escalationManagerIds = array_values(array_unique(array_filter($escalationManagerIds)));
            $assignedManagerId = $escalationManagerIds[0] ?? null;

            // The escalation managers may join the ticket conversation (messaging-service checks this).
            $escalationAuditId = null;
            try {
                $escalationAuditId = app(EscalationParticipants::class)->record($ticketId, $escalationManagerIds, (int) $assignedBy, (string) $actorType, $escReason, $escalationLevel);
            } catch (\Throwable $e) {
                Log::warning("Failed to record escalation managers for ticket #{$ticketId}: " . $e->getMessage());
            }

            // A team lead escalation starts the countdown to the branch admin; a first step that is
            // already the branch admin has nowhere further to go.
            if ($escalationLevel === EscalationChain::LEVEL_TEAM_LEAD && !empty($step['ids'] ?? [])) {
                try {
                    app(EscalationStepUpService::class)->start($freshTicket, $step['ids'], $escalationAuditId);
                } catch (\Throwable $e) {
                    Log::warning("Failed to start the escalation step up timer for ticket #{$ticketId}: " . $e->getMessage());
                }
            }

            $mgrTitle = "Urgent: Ticket Escalated - {$ticketRef}";
            $mgrMessage = "Manager Alert: Ticket {$ticketRef}: \"{$ticketTitle}\" has been escalated to you. Reason: \"{$escReason}\". Immediate departmental intervention required.";
            $catNameEsc = DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '';
            $prioNameEsc = DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '';

            foreach ($escalationManagerIds as $managerId) {
                try {
                    $this->notificationService->notifyRecipient(
                        $managerId,
                        'employee',
                        $mgrTitle,
                        $mgrMessage,
                        $ticketId,
                        [
                            'ticket_id' => $ticketId,
                            'ticket_ref' => $ticketRef,
                            'type' => 'ticket_escalated',
                            'escalation_reason' => $escReason,
                            'escalation_level' => $escalationLevel,
                            'is_manager_alert' => true,
                            // A branch admin opens it on their Escalations page.
                            'link' => $escalationLevel === EscalationChain::LEVEL_BRANCH_ADMIN ? "/admin/escalations?ticket={$ticketId}" : null,
                        ],
                        'ticket_escalated'
                    );

                    $this->notificationService->sendTicketEmail(
                        $managerId,
                        $mgrTitle,
                        $mgrMessage,
                        $ticketId,
                        $ticketTitle,
                        $catNameEsc,
                        $prioNameEsc,
                        'ticket_escalated',
                        [
                            'escalation_reason' => $escReason,
                        ]
                    );
                } catch (\Throwable $e) {
                    Log::warning("Failed to dispatch manager escalation notification for ticket #{$ticketId} (manager {$managerId}): " . $e->getMessage());
                }
            }

            // The broadcast is delivered synchronously and clients refetch on it, so the cached
            // ticket lists must be gone first or they would read the pre-escalation state.
            $this->cacheService->clearTicketCaches((int) $ticketId);

            try {
                $this->notificationService->broadcastTicketChange('escalated', $ticketId, [
                    'ticket_id' => $ticketId,
                    'status' => 'Escalated',
                    'status_id' => 5,
                    'assigned_to' => $assignedManagerId,
                    'manager_ids' => $escalationManagerIds,
                    'escalation_reason' => $escReason,
                ]);
            } catch (\Throwable $e) {
                Log::warning("Failed to broadcast ticket escalation change: " . $e->getMessage());
            }
        }

        $proofHandledStatus = false;
        if (array_key_exists('proof_rejected', $validated) && $validated['proof_rejected']) {
            $proofHandledStatus = true;
            $ticketRefForProof = TicketNumberGeneratorService::refFor($ticketId);
            $proofRejectReason = (string) ($validated['rejection_reason'] ?? '');
            $assignedEmployeeId = $ticket->assigned_to;
            if ($assignedEmployeeId) {
                $this->notifyAndEmailEmployee(
                    (int) $assignedEmployeeId,
                    $ticket,
                    'Proof of Completion Rejected',
                    "Your proof of completion for ticket {$ticketRefForProof} has been rejected. Reason: \"{$proofRejectReason}\".",
                    [
                        'ticket_id' => $ticketId,
                        'ticket_ref' => $ticketRefForProof,
                        'reason' => $proofRejectReason,
                        'type' => 'proof_rejected',
                    ],
                    'ticket_status_changed',
                    ['ticket_status' => 'In Progress', 'rejection_reason' => $proofRejectReason]
                );
            }

            $this->notifyAndEmailTicketHolder(
                $ticket,
                'Proof of Completion Rejected',
                "The proof of completion for ticket {$ticketRefForProof} has been rejected by customer service.",
                [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ticketRefForProof,
                    'type' => 'proof_rejected',
                ],
                'ticket_status_changed',
                ['ticket_status' => 'In Progress', 'rejection_reason' => $proofRejectReason]
            );
        } else if (array_key_exists('ticket_status_ID', $validated) && ($validated['ticket_status_ID'] == 3 || $validated['ticket_status_ID'] == 4) && $ticket->ticket_status_ID == 6) {
            $proofHandledStatus = true;
            $ticketRefClosed = TicketNumberGeneratorService::refFor($ticketId);
            $statusName = DB::table('ticket_statuses')->where('ticket_status_ID', $validated['ticket_status_ID'])->value('status_name') ?? 'Closed';
            $eventKeyClose = ((int) $validated['ticket_status_ID'] === 3) ? 'ticket_resolved' : 'ticket_closed';
            $closeExtra = [
                'previous_status' => 'Pending',
                'ticket_status' => (string) $statusName,
                'resolved_at' => now()->format('M j, Y g:i A'),
                'closed_at' => now()->format('M j, Y g:i A'),
            ];

            $assignedEmployeeId = $ticket->assigned_to;
            if ($assignedEmployeeId) {
                $this->notifyAndEmailEmployee(
                    (int) $assignedEmployeeId,
                    $ticket,
                    'Proof of Completion Approved',
                    "Your proof of completion for ticket {$ticketRefClosed} has been approved.",
                    [
                        'ticket_id' => $ticketId,
                        'ticket_ref' => $ticketRefClosed,
                        'type' => $eventKeyClose,
                    ],
                    $eventKeyClose,
                    $closeExtra
                );
            }

            $this->notifyAndEmailTicketHolder(
                $ticket,
                "Ticket {$statusName}",
                "Your ticket {$ticketRefClosed} has been marked as {$statusName}.",
                [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ticketRefClosed,
                    'type' => $eventKeyClose,
                ],
                $eventKeyClose,
                $closeExtra
            );
        }

        foreach ($changes as $chg) {
            $field = $chg['field'];
            $oldVal = $chg['old'];
            $newVal = $chg['new'];

            if ($field === 'ticket_status_ID' && $proofHandledStatus) {
                continue;
            }

            $detailText = '';
            $oldStatus = '';
            $newStatus = '';
            if ($field === 'ticket_status_ID') {
                $oldStatus = DB::table('ticket_statuses')->where('ticket_status_ID', $oldVal)->value('status_name') ?? $oldVal;
                $newStatus = DB::table('ticket_statuses')->where('ticket_status_ID', $newVal)->value('status_name') ?? $newVal;
                $detailText = "status was updated from \"{$oldStatus}\" to \"{$newStatus}\"";
            } elseif ($field === 'priority_ID') {
                $oldPriority = DB::table('ticket_priorities')->where('priority_ID', $oldVal)->value('priority_name') ?? $oldVal;
                $newPriority = DB::table('ticket_priorities')->where('priority_ID', $newVal)->value('priority_name') ?? $newVal;
                $detailText = "priority was updated from \"{$oldPriority}\" to \"{$newPriority}\"";
            }

            if ($detailText) {
                $ticketRefFields = TicketNumberGeneratorService::refFor($ticketId);
                $customerTitle = 'Ticket Updated';
                $customerData = ['ticket_id' => $ticketId, 'ticket_ref' => $ticketRefFields];
                $emailEventKey = 'ticket_status_changed';
                $emailData = [];

                if ($field === 'ticket_status_ID') {
                    $newStatusName = DB::table('ticket_statuses')->where('ticket_status_ID', $newVal)->value('status_name') ?? '';
                    if ($newStatusName === 'Resolved') {
                        $customerTitle = 'Ticket Resolved';
                        $customerData['type'] = 'ticket_resolved';
                        $customerData['feedback_link'] = url("/feedback/{$ticketId}");
                    } elseif ($newStatusName === 'Closed') {
                        $customerTitle = 'Ticket Closed';
                        $customerData['type'] = 'ticket_closed';
                    }

                    $emailEventKey = match ($newStatus) {
                        'Resolved' => 'ticket_resolved',
                        'Closed'   => 'ticket_closed',
                        default    => 'ticket_status_changed',
                    };
                    $emailData = [
                        'previous_status' => (string) $oldStatus,
                        'ticket_status'   => (string) $newStatus,
                        'resolved_at'     => now()->format('M j, Y g:i A'),
                        'closed_at'       => now()->format('M j, Y g:i A'),
                    ];
                }

                $this->notifyAndEmailTicketHolder(
                    $ticket,
                    $customerTitle,
                    "Your ticket {$ticketRefFields}: \"" . $ticket->title . "\" {$detailText}.",
                    $customerData,
                    $field === 'ticket_status_ID' ? $emailEventKey : 'ticket_status_changed',
                    $emailData
                );

                if (
                    $field === 'ticket_status_ID'
                    && $statusToSet !== 5
                    && !empty($ticket->assigned_to)
                    && (int) $ticket->assigned_to !== (int) $assignedBy
                    && (!$ticket->is_internal || (int) $ticket->assigned_to !== (int) ($ticket->requested_by ?? 0))
                ) {
                    $this->notifyAndEmailEmployee(
                        (int) $ticket->assigned_to,
                        $ticket,
                        $customerTitle,
                        "Ticket {$ticketRefFields}: \"" . $ticket->title . "\" {$detailText}.",
                        $customerData,
                        $emailEventKey,
                        $emailData
                    );
                }
            }
        }

        if (array_key_exists('ticket_status_ID', $validated) && ($validated['ticket_status_ID'] == 2 || $validated['ticket_status_ID'] == 8) && ($ticket->ticket_status_ID == 3 || $ticket->ticket_status_ID == 4)) {
            $assignedEmployeeId = $ticket->assigned_to;
            if ($assignedEmployeeId) {
                $this->notificationService->notifyRecipient(
                    $assignedEmployeeId,
                    'employee',
                    'Ticket Reopened by Customer',
                    "Ticket " . TicketNumberGeneratorService::refFor($ticketId) . " has been reopened by the customer and is back in progress.",
                    $ticketId
                );
            }
            $this->notificationService->notifyCustomer(
                $ticket->created_by,
                'Ticket Reopened',
                "Your ticket " . TicketNumberGeneratorService::refFor($ticketId) . " has been reopened.",
                $ticketId
            );
            $catNameR = DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '';
            $prioNameR = DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '';
            $this->notificationService->sendCustomerEmail(
                $ticket->created_by,
                'Ticket Reopened',
                "Your ticket " . TicketNumberGeneratorService::refFor($ticketId) . " has been reopened.",
                $ticketId,
                $ticket->title,
                $catNameR,
                $prioNameR
            );
            $this->notificationService->notifyCS(
                'Ticket Reopened by Customer',
                "Ticket " . TicketNumberGeneratorService::refFor($ticketId) . " has been reopened by the customer.",
                $ticketId
            );
        }

        // Clear before broadcasting: clients refetch as soon as the event arrives.
        $this->cacheService->clearTicketCaches((int) $ticketId);

        $this->notificationService->broadcastTicketChange('updated', $ticketId, [
            'ticket_status_ID' => $validated['ticket_status_ID'] ?? $ticket->ticket_status_ID,
            'priority_ID' => $validated['priority_ID'] ?? $ticket->priority_ID,
        ]);

        // Spec 0043 (AC-16): return the saved row so the edit dialog refreshes from the server.
        $saved = DB::table('tickets as t')
            ->leftJoin('problem_categories as pc', 'pc.problem_category_ID', '=', 't.problem_category_ID')
            ->leftJoin('machines as m', 'm.machine_ID', '=', 't.machine_ID')
            ->where('t.ticket_ID', $ticketId)
            ->first(['t.ticket_ID', 't.ticket_number', 't.title', 't.description', 't.machine_ID', 't.problem_category_ID', 't.updated_at', 'pc.category_name', 'm.machine_name', 'm.serial_number']);

        return ['status' => 200, 'data' => [
            'message' => 'Ticket updated successfully.',
            'ticket' => $saved ? [
                'ticket_ID' => (int) $saved->ticket_ID,
                'ticket_number' => $saved->ticket_number,
                'title' => $saved->title,
                'description' => $saved->description,
                'machine_ID' => $saved->machine_ID !== null ? (int) $saved->machine_ID : null,
                'machine_name' => $saved->machine_name,
                'serial_number' => $saved->serial_number,
                'equipment' => $saved->machine_name ? trim($saved->machine_name . ($saved->serial_number ? ' - ' . $saved->serial_number : '')) : null,
                'problem_category_ID' => $saved->problem_category_ID !== null ? (int) $saved->problem_category_ID : null,
                'category' => $saved->category_name ?? 'Unclassified',
                'updated_at' => $saved->updated_at ? Carbon::parse($saved->updated_at)->toIso8601String() : null,
            ] : null,
        ]];
    }

    /**
     * Discard an unassigned open ticket.
     */
    /**
     * Cancel a ticket (status Cancelled, stored as "Discarded"). Customers cancel their own open
     * tickets; Customer Service and admins cancel duplicates, spam or tickets raised in error and
     * must say why, so the cancellation stays out of resolution metrics with a recorded reason.
     */
    public function destroyTicket(int $ticketId, $user, ?string $reason = null): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        $reason = trim((string) $reason);
        $isClient = $user instanceof \App\Models\Client;
        if (!$isClient && ($denied = $this->staffCancelDenied($ticket, $user))) {
            return $denied;
        }
        if (!$isClient && RoleHelper::isCsOrAdmin($user) && mb_strlen($reason) < 3) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'A reason is required to cancel a ticket.',
                    'errors' => ['reason' => ['A reason is required to cancel a ticket.']],
                ],
            ];
        }

        $currentState = $this->stateMachine->resolveState($ticket);
        try {
            $this->stateMachine->validateTransition($ticket, $currentState, TicketStateMachine::STATE_CANCELLED);
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return [
                'status' => 422,
                'data' => [
                    'message' => $e->getMessage(),
                    'code' => 'INVALID_TICKET_TRANSITION',
                    'from_status' => $e->fromStatus,
                    'to_status' => $e->toStatus,
                    'allowed_statuses' => $e->allowedStatuses,
                ]
            ];
        }

        if ($user instanceof \App\Models\Client && !app(\App\Services\HospitalScope::class)->sharesHospital((int) $user->id, (int) $ticket->created_by)) {
            return ['status' => 403, 'data' => ['message' => 'You do not have permission to discard this ticket.']];
        }

        // A customer may discard only a ticket that was never delegated to an employee. The state
        // check above alone is not enough: a ticket returned to CS is In Progress (CS-owned) again
        // but has already been worked on by an employee. A reopened ticket starts over: the
        // assignments the reopen ended are history, so only assignments made after the latest
        // reopen count.
        if ($user instanceof \App\Models\Client) {
            $delegated = !empty($ticket->assigned_to)
                || in_array($ticketId, $this->ticketIdsDelegatedSinceLastReopen([$ticketId]), true);
            if ($delegated) {
                return [
                    'status' => 422,
                    'data' => [
                        'message' => 'This ticket has already been delegated to an employee and can no longer be discarded. Please contact Customer Service.',
                        'code' => 'TICKET_ALREADY_DELEGATED',
                    ],
                ];
            }
        }

        $context = $reason !== '' ? ['reason' => $reason] : [];
        return $this->stateMachine->applyTransition($ticket, TicketStateMachine::STATE_CANCELLED, $context, $user);
    }

    /**
     * One timeline sentence for a department routing audit row (routed, claimed, delegated,
     * returned to CS, rerouted). Returns '' for an unknown department_* action so it is skipped.
     */
    private function describeDepartmentRoutingEvent(string $action, array $details, string $actorName): string
    {
        $department = $details['department'] ?? null;
        $manager = $details['manager_name'] ?? $details['actor_name'] ?? $actorName;
        $managerLabel = trim(($department ? "{$department} " : '') . "Manager {$manager}");

        switch ($action) {
            case 'department_assigned':
                $note = trim((string) ($details['note'] ?? ''));
                return 'Ticket routed to ' . ($department ?: 'a department') . " by {$actorName}."
                    . ($note !== '' ? " Note: \"{$note}\"." : '');
            case 'department_claimed':
                return "Ticket accepted by {$managerLabel}.";
            case 'department_delegated':
                $members = implode(', ', array_filter(array_map(
                    fn ($p) => is_array($p) ? ($p['name'] ?? null) : null,
                    (array) ($details['members'] ?? [])
                )));
                $override = trim((string) ($details['override_reason'] ?? ''));
                return 'Ticket assigned to ' . ($members !== '' ? $members : 'department members') . " by {$managerLabel}."
                    . ($override !== '' ? " Override reason: \"{$override}\"." : '');
            case 'department_returned':
                $reason = trim((string) ($details['reason'] ?? ''));
                return "Ticket returned to CS by {$managerLabel}." . ($reason !== '' ? " Reason: \"{$reason}\"." : '');
            case 'department_rerouted':
                $from = $details['from_department'] ?? 'the department';
                $to = ($details['to'] ?? '') === 'members' ? 'members' : ($details['to_department'] ?? 'another department');
                return "Ticket rerouted from {$from} to {$to} by {$actorName}.";
            default:
                return '';
        }
    }

    /**
     * Of the given ticket ids, the ones delegated to an employee since they were last reopened
     * (ever, for a ticket never reopened). Assignments a reopen ended are history and do not count.
     *
     * @param  int[]  $ticketIds
     * @return int[]
     */
    public function ticketIdsDelegatedSinceLastReopen(array $ticketIds): array
    {
        $ticketIds = array_values(array_unique(array_map('intval', $ticketIds)));
        if (empty($ticketIds)) {
            return [];
        }

        $lastReopenAt = DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $ticketIds)
            ->where('action_type', 'reopen')
            ->groupBy('ticket_ID')
            ->select('ticket_ID', DB::raw('MAX(created_at) as last_reopen_at'))
            ->get()
            ->pluck('last_reopen_at', 'ticket_ID');

        $assignments = DB::table('ticket_assignments')
            ->whereIn('ticket_ID', $ticketIds)
            ->select('ticket_ID', 'assignment_status', DB::raw('COALESCE(assigned_at, created_at) as started_at'))
            ->get();

        $delegated = [];
        foreach ($assignments as $row) {
            $ticketId = (int) $row->ticket_ID;
            $reopenedAt = $lastReopenAt->get($ticketId);
            if ($reopenedAt === null) {
                $delegated[$ticketId] = true;
                continue;
            }
            if ($row->assignment_status === 'reopened_unassigned' || $row->started_at === null) {
                continue;
            }
            if (Carbon::parse($row->started_at)->gte(Carbon::parse($reopenedAt))) {
                $delegated[$ticketId] = true;
            }
        }

        return array_keys($delegated);
    }

    /**
     * Of the given ticket rows (ticket_ID, ticket_status_ID, in_progress_owner, assigned_to), the
     * ids that were reopened and are back with Customer Service with nobody assigned since. Their
     * status stays In Progress; customer screens label them "Reopened" for display only.
     *
     * @return int[]
     */
    public function reopenedAwaitingCsTicketIds(iterable $tickets): array
    {
        $candidates = [];
        foreach ($tickets as $ticket) {
            $ticket = (object) $ticket;
            if (!empty($ticket->assigned_to)
                || (int) ($ticket->ticket_status_ID ?? 0) !== TicketStateMachine::STATUS_ID_IN_PROGRESS
                || ($ticket->in_progress_owner ?? null) !== TicketStateMachine::OWNER_CS) {
                continue;
            }
            $candidates[] = (int) $ticket->ticket_ID;
        }
        if (empty($candidates)) {
            return [];
        }

        $reopened = DB::table('ticket_audit_logs')
            ->whereIn('ticket_ID', $candidates)
            ->where('action_type', 'reopen')
            ->distinct()
            ->pluck('ticket_ID')
            ->map(fn ($id) => (int) $id)
            ->all();

        return array_values(array_diff($reopened, $this->ticketIdsDelegatedSinceLastReopen($reopened)));
    }

    /**
     * Of the given ticket rows (ticket_ID, ticket_status_ID, in_progress_owner, assigned_to), the
     * ids a customer may cancel right now: the matrix allows Cancelled from the current state and
     * no employee holds or has been delegated the ticket since it was last reopened.
     *
     * @return int[]
     */
    public function customerCancellableTicketIds(iterable $tickets): array
    {
        $candidates = [];
        foreach ($tickets as $ticket) {
            $ticket = (object) $ticket;
            if (!empty($ticket->assigned_to)) {
                continue;
            }
            $allowed = $this->stateMachine->getAllowedTransitions($this->stateMachine->resolveState($ticket));
            if (in_array(TicketStateMachine::STATE_CANCELLED, $allowed, true)) {
                $candidates[] = (int) $ticket->ticket_ID;
            }
        }

        return array_values(array_diff($candidates, $this->ticketIdsDelegatedSinceLastReopen($candidates)));
    }

    /**
     * Whether an On Hold based custom status can still be applied to this ticket: active, with the
     * On Hold base, and allowed by the live matrix from the ticket's current state. Used when a
     * hold request is approved, where an unavailable status falls back to plain On Hold.
     */
    protected function customHoldStillAvailable(object $ticket, int $customStatusId): bool
    {
        $row = app(CustomTicketStatusService::class)->findActive($customStatusId);
        if (!$row || $row['base_state'] !== CustomStatusLabel::BASE_ON_HOLD) {
            return false;
        }
        try {
            $this->stateMachine->assertCustomAllowed($ticket, $this->stateMachine->resolveState($ticket), $customStatusId);
            return true;
        } catch (\Throwable $e) {
            return false;
        }
    }

    /**
     * Put an in-progress ticket on hold.
     *
     * Spec 0048 $options (used when CS approves an employee hold request):
     *   hold_request_id             the request being approved, closed in the hold transaction
     *   hold_request_note           the optional CS approval note
     *   skip_assignee_notify_emp_id the requester, who gets "Hold request approved" instead (AC-12)
     *   custom_status_id            an On Hold based custom status to show instead of plain On Hold
     *   custom_status_fallback      true when approving a hold request: if the requested status was
     *                               archived or is no longer allowed, hold as plain On Hold and note
     *                               "requested status no longer available" instead of refusing
     */
    public function holdTicket(int $ticketId, $user, ?string $reason = null, array $options = []): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        // A team lead may hold a ticket they supervise (escalated to them or breaching in their department).
        if (!RoleHelper::isCsOrAdmin($user)
            && !app(EscalationChain::class)->supervisesAsTeamLead($ticket, (int) ($user->emp_id ?? 0))) {
            return [
                'status' => 403,
                'data' => [
                    'message' => 'Only Customer Service, Administrators, or the supervising team lead can put a ticket on hold.',
                    'code' => 'FORBIDDEN',
                ],
            ];
        }

        $trimmedReason = trim((string) $reason);
        if (empty($trimmedReason) || mb_strlen($trimmedReason) < 3) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'A reason is required to put a ticket on hold (minimum 3 characters).',
                    'code' => 'REASON_REQUIRED',
                ],
            ];
        }

        if (mb_strlen($trimmedReason) > 1000) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'The reason cannot exceed 1000 characters.',
                    'code' => 'REASON_TOO_LONG',
                ],
            ];
        }

        try {
            $holdContext = ['reason' => $trimmedReason];
            if (!empty($options['hold_request_id'])) {
                $holdContext['hold_request_id'] = (int) $options['hold_request_id'];
                $holdContext['hold_request_note'] = $options['hold_request_note'] ?? null;
                // The reason is the requesting employee's words, so its staff note is theirs, not the approver's.
                if (!empty($options['hold_reason_author_id'])) {
                    $holdContext['hold_reason_author_id'] = (int) $options['hold_reason_author_id'];
                }
            }
            if (!empty($options['custom_status_id'])) {
                $customId = (int) $options['custom_status_id'];
                if (!empty($options['custom_status_fallback'])) {
                    $holdContext['custom_status_fallback'] = true;
                    if (!$this->customHoldStillAvailable($ticket, $customId)) {
                        $customId = 0;
                        $holdContext['custom_status_note'] = 'requested status no longer available';
                    }
                }
                if ($customId > 0) {
                    $holdContext['custom_status_id'] = $customId;
                }
            }
            $result = $this->stateMachine->applyTransition($ticketId, 'hold', $holdContext, $user);

            if (($result['status'] ?? 0) === 200 && !empty($result['data']['transitioned'])) {
                app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)->clearLock($ticketId);
                try {
                    $ticketRef = TicketNumberGeneratorService::refFor($ticketId);
                    $customerHoldData = [
                        'ticket_id' => $ticketId,
                        'ticket_ref' => $ticketRef,
                        'type' => 'ticket_on_hold',
                    ];
                    $employeeHoldData = [
                        'ticket_id' => $ticketId,
                        'ticket_ref' => $ticketRef,
                        'reason' => $trimmedReason,
                        'type' => 'ticket_on_hold',
                    ];
                    $holdEmailExtra = [
                        'ticket_status' => 'On Hold',
                        'hold_reason' => $trimmedReason,
                    ];

                    $this->notifyAndEmailTicketHolder(
                        $ticket,
                        'Ticket Placed On Hold',
                        "Ticket {$ticketRef} has been placed on hold.",
                        $customerHoldData,
                        'ticket_status_changed',
                        $holdEmailExtra
                    );

                    $skipAssignee = (int) ($options['skip_assignee_notify_emp_id'] ?? 0);
                    if (!empty($ticket->assigned_to) && (int) $ticket->assigned_to !== $skipAssignee) {
                        $this->notifyAndEmailEmployee(
                            (int) $ticket->assigned_to,
                            $ticket,
                            'Assigned Ticket Placed On Hold',
                            "Ticket {$ticketRef} assigned to you has been placed on hold. Reason: \"{$trimmedReason}\".",
                            $employeeHoldData,
                            'ticket_status_changed',
                            $holdEmailExtra
                        );
                    }

                    app(CustomerStatusNotifier::class)->markHandled($ticketId);
                } catch (\Throwable $e) {
                    Log::warning("Failed to dispatch hold notifications for ticket {$ticketId}: " . $e->getMessage());
                }
            }

            return $result;
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return [
                'status' => 422,
                'data' => [
                    'message' => $e->getMessage(),
                    'code' => 'INVALID_TICKET_TRANSITION',
                    'from_status' => $e->fromStatus,
                    'to_status' => $e->toStatus,
                    'allowed_statuses' => $e->allowedStatuses,
                ],
            ];
        }
    }

    /**
     * Resume a ticket from on-hold back to in-progress.
     */
    public function resumeTicket(int $ticketId, $user): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        // An employee assigned to the ticket may resume it too: an On Hold ticket must be
        // resumed before it can be resolved, and the assignee is the one resolving it.
        $resumingEmpId = (int) ($user->emp_id ?? 0);
        $isAssignee = $resumingEmpId > 0 && (
            (int) ($ticket->assigned_to ?? 0) === $resumingEmpId
            || DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->where('employee_ID', $resumingEmpId)
                ->exists()
        );
        $isCsOrAdmin = RoleHelper::isCsOrAdmin($user);
        // The team lead who held it, or one supervising it, may resume it too.
        $isSupervisingLead = !$isCsOrAdmin && !$isAssignee && (
            app(EscalationChain::class)->heldByTeamLead($ticket, $resumingEmpId)
            || app(EscalationChain::class)->supervisesAsTeamLead($ticket, $resumingEmpId)
        );

        if (!$isCsOrAdmin && !$isAssignee && !$isSupervisingLead) {
            return [
                'status' => 403,
                'data' => [
                    'message' => 'Only Customer Service, Administrators, the assigned employee, or the supervising team lead can resume a ticket from on hold.',
                    'code' => 'FORBIDDEN',
                ],
            ];
        }
        $resumedByAssignee = $isAssignee && !$isCsOrAdmin;

        try {
            $result = $this->stateMachine->applyTransition($ticketId, 'resume', [], $user);

            if (($result['status'] ?? 0) === 200 && !empty($result['data']['transitioned'])) {
                // TODO: TS005 per-user notification preferences
                try {
                    $ticketRef = TicketNumberGeneratorService::refFor($ticketId);
                    $resumeData = [
                        'ticket_id' => $ticketId,
                        'ticket_ref' => $ticketRef,
                        'type' => 'ticket_resumed',
                    ];
                    $resumeEmailExtra = [
                        'previous_status' => 'On Hold',
                        'ticket_status' => 'In Progress',
                    ];

                    $this->notifyAndEmailTicketHolder(
                        $ticket,
                        'Ticket Resumed',
                        "Ticket {$ticketRef} has been resumed and is back in progress.",
                        $resumeData,
                        'ticket_status_changed',
                        $resumeEmailExtra
                    );

                    if ($resumedByAssignee) {
                        // Tell the CSR who delegated the ticket that the employee resumed it.
                        $delegatorId = (int) (DB::table('ticket_assignments')
                            ->where('ticket_ID', $ticketId)
                            ->where('employee_ID', $resumingEmpId)
                            ->value('assigned_by') ?? 0);
                        if ($delegatorId > 0 && $delegatorId !== $resumingEmpId) {
                            $emp = DB::table('employees')->where('emp_id', $resumingEmpId)->first();
                            $empName = $emp ? trim($emp->first_name . ' ' . $emp->last_name) : 'The assigned employee';
                            $this->notifyAndEmailEmployee(
                                $delegatorId,
                                $ticket,
                                'Ticket Resumed',
                                "{$empName} resumed Ticket {$ticketRef} from On Hold. It is back in progress.",
                                $resumeData,
                                'ticket_status_changed',
                                $resumeEmailExtra
                            );
                        }
                    } elseif (!empty($ticket->assigned_to)) {
                        $this->notifyAndEmailEmployee(
                            (int) $ticket->assigned_to,
                            $ticket,
                            'Assigned Ticket Resumed',
                            "Ticket {$ticketRef} assigned to you has been resumed.",
                            $resumeData,
                            'ticket_status_changed',
                            $resumeEmailExtra
                        );
                    }

                    app(CustomerStatusNotifier::class)->markHandled($ticketId);
                } catch (\Throwable $e) {
                    Log::warning("Failed to dispatch resume notifications for ticket {$ticketId}: " . $e->getMessage());
                }
            }

            return $result;
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return [
                'status' => 422,
                'data' => [
                    'message' => $e->getMessage(),
                    'code' => 'INVALID_TICKET_TRANSITION',
                    'from_status' => $e->fromStatus,
                    'to_status' => $e->toStatus,
                    'allowed_statuses' => $e->allowedStatuses,
                ],
            ];
        }
    }

    /**
     * Resolve a ticket.
     */
    public function resolveTicket(int $ticketId, $user): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if ($ticket) {
            // Spec 0038 AC-32: proof review gate.
            $proofGate = app(ProofReviewService::class)->approvalGateError($ticket, ProofReviewService::STATUS_RESOLVED, $user);
            if ($proofGate !== null) {
                return $proofGate;
            }
        }
        return $this->stateMachine->applyTransition($ticketId, 'resolve', [], $user);
    }

    /**
     * Close a resolved ticket.
     */
    public function closeTicket(int $ticketId, $user, ?string $remarks = null, ?string $expectedUpdatedAt = null): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        if ($user instanceof \App\Models\Client) {
            if ((int)$ticket->is_internal !== 0 || !app(\App\Services\HospitalScope::class)->sharesHospital((int) $user->id, (int) $ticket->created_by)) {
                return [
                    'status' => 403,
                    'data' => [
                        'message' => 'You do not have permission to close this ticket.',
                        'code' => 'NOT_OWNER',
                    ],
                ];
            }
        } else {
            // Staff: Customer Service and admins, the requester of an internal ticket, or a team lead
            // supervising it. A team lead never closes a Pending Evaluation ticket: CS evaluates the proof.
            $empId = (int) ($user->emp_id ?? 0);
            $isCsOrAdmin = RoleHelper::isCsOrAdmin($user);
            $isRequester = (int) $ticket->is_internal === 1 && $empId > 0 && $empId === (int) $ticket->requested_by;
            $isSupervisingLead = !$isCsOrAdmin && !$isRequester
                && (int) $ticket->ticket_status_ID !== TicketStateMachine::STATUS_ID_PENDING_EVALUATION
                && app(EscalationChain::class)->supervisesAsTeamLead($ticket, $empId);
            if (!$isCsOrAdmin && !$isRequester && !$isSupervisingLead) {
                return [
                    'status' => 403,
                    'data' => [
                        'message' => (int) $ticket->is_internal === 1
                            ? 'Only the requester, Customer Service, or the supervising team lead can close this ticket.'
                            : 'Only Customer Service or the supervising team lead can close this ticket.',
                        'code' => 'FORBIDDEN',
                    ],
                ];
            }

            if ($isCsOrAdmin && $empId > 0) {
                $conflict = DB::transaction(function () use ($ticketId, $empId, $expectedUpdatedAt) {
                    $locked = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
                    return app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)
                        ->mutationConflict($ticketId, $empId, $locked, $expectedUpdatedAt);
                });
                if ($conflict !== null) {
                    return $conflict;
                }
            }
        }

        // Spec 0038 AC-32: proof review gate.
        $proofGate = app(ProofReviewService::class)->approvalGateError($ticket, ProofReviewService::STATUS_CLOSED, $user);
        if ($proofGate !== null) {
            return $proofGate;
        }

        try {
            $context = [];
            $remarks = trim((string) $remarks);
            if ($remarks !== '') {
                $context['reason'] = $remarks;
            }
            $result = $this->stateMachine->applyTransition($ticketId, 'close', $context, $user);

            if ((int) ($result['status'] ?? 500) < 300) {
                app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)->clearLock($ticketId);
            }

            // Keep the remarks next to the ticket's other staff notes.
            if ($remarks !== '' && !($user instanceof \App\Models\Client) && !empty($user->emp_id)
                && (int) ($result['status'] ?? 500) < 300) {
                try {
                    DB::table('internal_notes')->insert([
                        'ticket_id' => $ticketId,
                        'employee_id' => (int) $user->emp_id,
                        'note' => 'Resolve remarks: ' . $remarks,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                } catch (\Throwable $e) {
                    Log::warning("Could not save resolve remarks note for ticket #{$ticketId}: " . $e->getMessage());
                }
            }

            return $result;
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return [
                'status' => 422,
                'data' => [
                    'message' => $e->getMessage(),
                    'code' => 'INVALID_TICKET_TRANSITION',
                    'from_status' => $e->fromStatus,
                    'to_status' => $e->toStatus,
                    'allowed_statuses' => $e->allowedStatuses,
                ],
            ];
        }
    }

    /**
     * Reopen a closed or resolved ticket (routes automatically to In Progress CS-owned).
     */
    public function reopenTicket(int $ticketId, $user, ?string $reason = null): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        $trimmedReason = trim((string) $reason);
        if (empty($trimmedReason) || mb_strlen($trimmedReason) < 3) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'A reason is required to reopen this ticket (minimum 3 characters).',
                    'code' => 'REASON_REQUIRED',
                ],
            ];
        }

        if (mb_strlen($trimmedReason) > 1000) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'The reason cannot exceed 1000 characters.',
                    'code' => 'REASON_TOO_LONG',
                ],
            ];
        }

        // Ownership checks
        if ($user instanceof \App\Models\Client) {
            if ((int)$ticket->is_internal !== 0 || !app(\App\Services\HospitalScope::class)->sharesHospital((int) $user->id, (int) $ticket->created_by)) {
                return [
                    'status' => 403,
                    'data' => [
                        'message' => 'You do not have permission to reopen this ticket.',
                        'code' => 'NOT_OWNER',
                    ],
                ];
            }
        } else {
            if ((int)$ticket->is_internal === 1) {
                $isRequester = isset($user->emp_id) && (int)$user->emp_id === (int)$ticket->requested_by;
                $isCsOrAdmin = RoleHelper::isCsOrAdmin($user);
                if (!$isRequester && !$isCsOrAdmin) {
                    return [
                        'status' => 403,
                        'data' => [
                            'message' => 'Only the requester or Customer Service can reopen this ticket.',
                            'code' => 'FORBIDDEN',
                        ],
                    ];
                }
            } else {
                if (!RoleHelper::isCsOrAdmin($user)) {
                    return [
                        'status' => 403,
                        'data' => [
                            'message' => 'Only Customer Service can reopen customer tickets.',
                            'code' => 'FORBIDDEN',
                        ],
                    ];
                }
            }
        }

        // Validate status is Resolved (3) or Closed (4)
        if (!in_array((int)$ticket->ticket_status_ID, [3, 4], true)) {
            return [
                'status' => 422,
                'data' => [
                    'message' => "Tickets can only be reopened from 'Closed' or 'Resolved' status.",
                    'code' => 'NOT_REOPENABLE',
                ],
            ];
        }

        // Check reopen window
        $windowConfig = TicketConfigurationService::getWindowConfig();
        if (!($windowConfig['reopenEnabled'] ?? true)) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'Reopening tickets is disabled by administrative operational policy.',
                    'code' => 'WINDOW_EXPIRED',
                ],
            ];
        }

        $reopenDays = (int) ($windowConfig['reopenWindowDays'] ?? 2);
        $allowedHours = $reopenDays * 24;
        $cutoffTime = $ticket->closed_at
            ? Carbon::parse($ticket->closed_at)
            : ($ticket->resolved_at ? Carbon::parse($ticket->resolved_at) : null);

        if ($cutoffTime && $cutoffTime->diffInHours(now()) > $allowedHours) {
            $dayLabel = $reopenDays === 1 ? '1 day' : "{$reopenDays} days";
            return [
                'status' => 422,
                'data' => [
                    'message' => "Cannot reopen ticket: More than {$dayLabel} ({$allowedHours} hours) have passed since resolution/closure.",
                    'code' => 'WINDOW_EXPIRED',
                ],
            ];
        }

        // Capture previous assigned employee before state machine nulls it
        $previousAssignedTo = $ticket->assigned_to;
        if (!$previousAssignedTo) {
            $previousAssignedTo = DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->where('assignment_status', '!=', 'department_closed')
                ->orderByDesc('assignment_ID')
                ->value('employee_ID');
        }

        try {
            $transitionResult = $this->stateMachine->applyTransition(
                $ticketId,
                'reopen',
                [
                    'reason' => $trimmedReason,
                    'previous_assigned_to' => $previousAssignedTo,
                ],
                $user
            );
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return [
                'status' => 422,
                'data' => [
                    'message' => $e->getMessage(),
                    'code' => 'WINDOW_EXPIRED',
                ],
            ];
        }

        if (isset($transitionResult['data']) && is_array($transitionResult['data'])) {
            $transitionResult['data']['previous_assigned_to'] = $previousAssignedTo;
        }

        if (($transitionResult['status'] ?? 0) === 200 && !empty($transitionResult['data']['transitioned'])) {
            // TODO: TS005 per-user notification preferences
            try {
                $ticketRef = TicketNumberGeneratorService::refFor($ticketId);
                $reopenNotificationData = [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ticketRef,
                    'reason' => $trimmedReason,
                    'type' => 'ticket_reopened',
                ];
                $reopenEmailExtra = [
                    'ticket_status' => 'In Progress',
                    'reason' => $trimmedReason,
                ];

                // Notify CS
                $this->notificationService->notifyCS(
                    'Ticket Reopened',
                    "Ticket {$ticketRef} has been reopened. Reason: \"{$trimmedReason}\".",
                    $ticketId,
                    $reopenNotificationData,
                    null,
                    'status_update'
                );

                // Notify and email previously assigned employee if one existed
                if ($previousAssignedTo) {
                    $this->notifyAndEmailEmployee(
                        (int) $previousAssignedTo,
                        $ticket,
                        'Assigned Ticket Reopened',
                        "Ticket {$ticketRef} previously assigned to you has been reopened. Reason: \"{$trimmedReason}\".",
                        $reopenNotificationData,
                        'ticket_status_changed',
                        $reopenEmailExtra
                    );
                }

                // Notify and email customer or internal requester
                $this->notifyAndEmailTicketHolder(
                    $ticket,
                    'Ticket Reopened',
                    ($ticket->is_internal && !empty($ticket->requested_by)
                        ? "Ticket {$ticketRef} has been reopened. Reason: \"{$trimmedReason}\"."
                        : "Your ticket {$ticketRef} has been reopened. Reason: \"{$trimmedReason}\"."),
                    $reopenNotificationData,
                    'ticket_status_changed',
                    $reopenEmailExtra
                );

                app(CustomerStatusNotifier::class)->markHandled($ticketId);
            } catch (\Throwable $e) {
                Log::warning("Failed to dispatch reopen notifications for ticket {$ticketId}: " . $e->getMessage());
            }

            // Post reopen message to messaging-service only when actor is a customer
            if ($user instanceof \App\Models\Client) {
                try {
                    $clientName = $user->client_name ?? 'Customer';
                    Http::withHeaders([
                        'X-Internal-Token' => env('INTERNAL_TOKEN'),
                    ])->post(config('services.messaging.url') . "/api/internal/tickets/{$ticketId}/messages", [
                        'message' => "Ticket reopened. Reason: {$trimmedReason}",
                        'sender_name' => $clientName,
                        'sender_type' => 'customer',
                        'sender_id' => (int) $user->id,
                    ]);
                } catch (\Throwable $e) {
                    Log::warning("Failed to post reopen message to messaging-service for ticket {$ticketId}: " . $e->getMessage());
                }
            }
        }

        return $transitionResult;
    }

    /**
     * Reclassify ticket category and/or priority with SLA recalculation.
     * Restricted strictly to Customer Service and Administrators.
     */
    public function reclassifyTicket(int $ticketId, array $validated, $user): array
    {
        if (!RoleHelper::isCsOrAdmin($user)) {
            return [
                'status' => 403,
                'data' => [
                    'message' => 'Only Customer Service or Administrators can reclassify tickets.',
                    'code' => 'FORBIDDEN',
                ],
            ];
        }

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        // Closed (4) or Cancelled (5, 9) tickets cannot be reclassified
        if (in_array((int)$ticket->ticket_status_ID, [4, 5, 9], true)) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'Cannot reclassify a closed or cancelled ticket.',
                    'code' => 'TICKET_CLOSED',
                ],
            ];
        }

        $oldCategory = $ticket->problem_category_ID !== null ? (int) $ticket->problem_category_ID : null;
        $newCategory = array_key_exists('problem_category_ID', $validated) && $validated['problem_category_ID'] !== null
            ? (int) $validated['problem_category_ID']
            : $oldCategory;

        // A new category must be visible to the ticket's own branch (its stored branch_id).
        if ($newCategory !== null && $newCategory !== $oldCategory
            && ($visibilityError = $this->categoryVisibilityError($newCategory, $ticket->branch_id ?? null))) {
            return $visibilityError;
        }

        // Spec 0043 (AC-20): Service needs one of the customer's registered machines; Software clears it.
        $resolver = app(CategoryDepartmentResolver::class);
        $oldMachine = $ticket->machine_ID !== null ? (int) $ticket->machine_ID : null;
        $newMachine = $oldMachine;
        if ($newCategory !== null && $resolver->isSoftware($newCategory)) {
            $newMachine = null;
        } elseif ($newCategory !== null && $resolver->isService($newCategory)) {
            $newMachine = !empty($validated['machine_ID']) ? (int) $validated['machine_ID'] : $oldMachine;
            if ($newMachine === null && $newCategory !== $oldCategory) {
                return [
                    'status' => 422,
                    'data' => [
                        'message' => "Choose one of the customer's registered machines for a Service ticket.",
                        'errors' => ['machine_ID' => ["Choose one of the customer's registered machines for a Service ticket."]],
                        'code' => 'MACHINE_REQUIRED',
                    ],
                ];
            }
            if (empty($ticket->is_internal) && $newMachine !== $oldMachine) {
                // Any machine registered by an account of the ticket's hospital.
                $owned = DB::table('machines')
                    ->where('machine_ID', $newMachine)
                    ->whereIn('client_ID', app(HospitalScope::class)->memberIds((int) $ticket->created_by))
                    ->exists();
                if (!$owned) {
                    return [
                        'status' => 422,
                        'data' => [
                            'message' => 'The selected machine is not registered to this customer.',
                            'errors' => ['machine_ID' => ['The selected machine is not registered to this customer.']],
                            'code' => 'MACHINE_NOT_OWNED',
                        ],
                    ];
                }
            }
        }

        $oldPriority = (int) ($ticket->priority_ID ?? 1);
        $newPriority = array_key_exists('priority_ID', $validated) && $validated['priority_ID'] !== null
            ? (int) $validated['priority_ID']
            : $oldPriority;

        if ($oldCategory === $newCategory && $oldPriority === $newPriority && $oldMachine === $newMachine) {
            return [
                'status' => 200,
                'data' => [
                    'message' => 'No classification changes to update.',
                    'ticket_id' => $ticketId,
                    'problem_category_ID' => $oldCategory,
                    'priority_ID' => $oldPriority,
                ],
            ];
        }

        $isAssigned = !empty($ticket->assigned_to);
        $reassignmentNeeded = $isAssigned;

        $actorId = $user->emp_id ?? $user->id ?? 1;
        $actorType = 'employee';
        if (isset($user->role) && in_array(strtolower(str_replace(' ', '', (string)$user->role)), ['superadmin', 'admin'], true)) {
            $actorType = strtolower(str_replace(' ', '', (string)$user->role));
        }

        $slaRecalc = null;
        $lockConflict = DB::transaction(function () use (
            $ticketId,
            $newCategory,
            $newPriority,
            $oldCategory,
            $oldPriority,
            $actorId,
            $actorType,
            $reassignmentNeeded,
            $newMachine,
            $oldMachine,
            $validated,
            &$slaRecalc
        ) {
            $locked = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
            $conflict = app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)
                ->mutationConflict($ticketId, (int) $actorId, $locked, $validated['expected_updated_at'] ?? null);
            if ($conflict !== null) {
                return $conflict;
            }

            // The ticket number is never touched here (AC-7): it is fixed at creation.
            DB::table('tickets')->where('ticket_ID', $ticketId)->update([
                'problem_category_ID' => $newCategory,
                'priority_ID' => $newPriority,
                'machine_ID' => $newMachine,
                'updated_at' => now(),
            ]);

            try {
                $slaRecalc = $this->slaService->recalculateForReclassification($ticketId, $newCategory, $newPriority);
            } catch (\Throwable $e) {
                Log::warning("SLA recalculateForReclassification failed in reclassifyTicket: " . $e->getMessage());
            }

            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => 'reclassification',
                'action_by_ID' => $actorId,
                'actor_type' => $actorType,
                'details' => json_encode([
                    'old_category_id' => $oldCategory,
                    'new_category_id' => $newCategory,
                    'old_priority_id' => $oldPriority,
                    'new_priority_id' => $newPriority,
                    'old_machine_id' => $oldMachine,
                    'new_machine_id' => $newMachine,
                    'reassignment_needed' => $reassignmentNeeded,
                ]),
                'created_at' => now(),
            ]);

            return null;
        });

        if ($lockConflict !== null) {
            return $lockConflict;
        }

        $department = $resolver->resolve($newCategory);

        $this->cacheService->clearTicketCaches();
        $this->notificationService->broadcastTicketChange('updated', $ticketId, [
            'problem_category_ID' => $newCategory,
            'priority_ID' => $newPriority,
            'machine_ID' => $newMachine,
            'department_id' => $department['id'] ?? null,
        ]);

        // TODO: TS005 per-user notification preferences
        try {
            $ticketRef = TicketNumberGeneratorService::refFor($ticketId);
            $reclassifyData = [
                'ticket_id' => $ticketId,
                'ticket_ref' => $ticketRef,
                'old_category_id' => $oldCategory,
                'new_category_id' => $newCategory,
                'old_priority_id' => $oldPriority,
                'new_priority_id' => $newPriority,
                'type' => 'ticket_reclassified',
            ];

            $this->notifyAndEmailTicketHolder(
                $ticket,
                'Ticket Classification Updated',
                ($ticket->is_internal && !empty($ticket->requested_by)
                    ? "Ticket {$ticketRef} classification has been updated."
                    : "Your ticket {$ticketRef} classification has been updated."),
                $reclassifyData,
                'ticket_status_changed'
            );

            // Notify and email assigned employee if assigned
            if (!empty($ticket->assigned_to)) {
                $this->notifyAndEmailEmployee(
                    (int) $ticket->assigned_to,
                    $ticket,
                    'Assigned Ticket Classification Updated',
                    "Ticket {$ticketRef} assigned to you has been reclassified.",
                    $reclassifyData,
                    'ticket_status_changed'
                );
            }
        } catch (\Throwable $e) {
            Log::warning("Failed to dispatch reclassification notifications for ticket {$ticketId}: " . $e->getMessage());
        }

        return [
            'status' => 200,
            'data' => [
                'message' => 'Ticket classification updated successfully.',
                'ticket_id' => $ticketId,
                'old_category_id' => $oldCategory,
                'new_category_id' => $newCategory,
                'old_priority_id' => $oldPriority,
                'new_priority_id' => $newPriority,
                'problem_category_ID' => $newCategory,
                'machine_ID' => $newMachine,
                'department_id' => $department['id'] ?? null,
                'reassignment_needed' => $reassignmentNeeded,
                'sla' => $slaRecalc,
            ],
        ];
    }

    /**
     * Staff who may cancel a ticket: Customer Service and admins, or the requester of an internal
     * ticket. Null when allowed, otherwise the 403 response.
     */
    protected function staffCancelDenied(object $ticket, $user): ?array
    {
        $empId = (int) ($user->emp_id ?? 0);
        $isRequester = (int) ($ticket->is_internal ?? 0) === 1 && $empId > 0 && $empId === (int) ($ticket->requested_by ?? 0);
        if (RoleHelper::isCsOrAdmin($user) || $isRequester) {
            return null;
        }

        return [
            'status' => 403,
            'data' => [
                'message' => 'Only Customer Service, Administrators, or the requester can cancel this ticket.',
                'code' => 'FORBIDDEN',
            ],
        ];
    }

    /**
     * Cancel / Discard a ticket.
     *
     * Customer Service and admins must give a reason (at least 3 characters), recorded in the
     * audit log and timeline, the same rule the DELETE endpoint applies.
     */
    public function cancelTicket(int $ticketId, $user, ?string $reason = null, ?string $expectedUpdatedAt = null): array
    {
        // Customers go through the discard path so the same-hospital and never-delegated
        // checks apply on this endpoint too.
        if ($user instanceof \App\Models\Client) {
            return $this->destroyTicket($ticketId, $user);
        }

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }
        if ($denied = $this->staffCancelDenied($ticket, $user)) {
            return $denied;
        }

        $empId = (int) ($user->emp_id ?? 0);
        if (RoleHelper::isCsOrAdmin($user) && $empId > 0) {
            $conflict = DB::transaction(function () use ($ticketId, $empId, $expectedUpdatedAt) {
                $locked = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
                return app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)
                    ->mutationConflict($ticketId, $empId, $locked, $expectedUpdatedAt);
            });
            if ($conflict !== null) {
                return $conflict;
            }
        }

        $reason = trim((string) $reason);
        if (RoleHelper::isCsOrAdmin($user) && mb_strlen($reason) < 3) {
            return [
                'status' => 422,
                'data' => [
                    'message' => 'A reason is required to cancel a ticket.',
                    'errors' => ['reason' => ['A reason is required to cancel a ticket.']],
                ],
            ];
        }

        $context = $reason !== '' ? ['reason' => $reason] : [];
        try {
            $result = $this->stateMachine->applyTransition($ticketId, 'cancel', $context, $user);
        } catch (\App\Exceptions\InvalidTicketTransitionException $e) {
            return [
                'status' => 422,
                'data' => [
                    'message' => $e->getMessage(),
                    'code' => 'INVALID_TICKET_TRANSITION',
                    'from_status' => $e->fromStatus,
                    'to_status' => $e->toStatus,
                    'allowed_statuses' => $e->allowedStatuses,
                ],
            ];
        }
        if ((int) ($result['status'] ?? 500) < 300) {
            app(\Ticketing\Auth\Triage\TicketTriageLockStore::class)->clearLock($ticketId);
        }
        return $result;
    }

    private function authorizeContextAccess(int $ticketId, $user): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return [
                'error' => [
                    'status' => 404,
                    'data' => ['message' => 'Ticket not found.', 'code' => 'TICKET_NOT_FOUND'],
                ],
            ];
        }

        // 1. Server-side access control
        if ($user instanceof \App\Models\Client) {
            if ((int) $ticket->is_internal !== 0 || !app(\App\Services\HospitalScope::class)->sharesHospital((int) $user->id, (int) $ticket->created_by)) {
                return [
                    'error' => [
                        'status' => 403,
                        'data' => [
                            'message' => 'Access denied. You do not have permission to view context for this ticket.',
                            'code' => 'UNAUTHORIZED_CONTEXT_ACCESS',
                        ],
                    ],
                ];
            }
        } else {
            $isCSOrAdmin = RoleHelper::isCsOrAdmin($user);

            $empId = $user->emp_id ?? $user->id ?? null;
            $isAssigned = ((int) $ticket->assigned_to === (int) $empId);
            if (!$isAssigned && $empId) {
                $isAssigned = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('employee_ID', $empId)
                    ->whereIn('assignment_status', ['assigned', 'accepted'])
                    ->exists();
            }

            if (!$isAssigned && !$isCSOrAdmin) {
                return [
                    'error' => [
                        'status' => 403,
                        'data' => [
                            'message' => 'Access denied. Only the currently assigned employee or support administrators can view customer and machine context for this ticket.',
                            'code' => 'UNAUTHORIZED_CONTEXT_ACCESS',
                        ],
                    ],
                ];
            }
        }

        return ['ticket' => $ticket];
    }

    /**
     * View customer and machine context for assigned employee, CS, or Admin (TS029).
     * Server-side access control guarantees this context is only returned to the
     * assigned employee or privileged support roles, with sensitive customer billing
     * data strictly excluded.
     */
    public function getCustomerContext(int $ticketId, $user): array
    {
        $auth = $this->authorizeContextAccess($ticketId, $user);
        if (isset($auth['error'])) {
            return $auth['error'];
        }
        $ticket = $auth['ticket'];

        // 2. Customer Contact Details (Sanitized, excluding billing/financial info)
        $customerContext = [];
        if ($ticket->is_internal) {
            $reqId = $ticket->requested_by ?? $ticket->created_by;
            $emp = DB::table('employees')->where('emp_id', $reqId)->first();
            $missingFields = [];
            if (empty($emp?->email)) $missingFields[] = 'email';
            if (empty($emp?->department)) $missingFields[] = 'department';

            $customerContext = [
                'type' => 'internal_employee',
                'id' => $emp ? (int) $emp->emp_id : null,
                'name' => $emp ? trim("{$emp->first_name} {$emp->last_name}") : 'Internal Staff',
                'first_name' => $emp->first_name ?? null,
                'last_name' => $emp->last_name ?? null,
                'email' => $emp->email ?? null,
                'department' => $emp->department ?? null,
                'role' => $emp->role ?? null,
                'phone' => null,
                'address' => null,
                'preferred_contact_method' => 'Email',
                'missing_fields' => $missingFields,
            ];
        } else {
            $client = DB::table('clients')->where('id', $ticket->created_by)->first();
            $missingFields = [];
            if (empty($client?->contact_number)) $missingFields[] = 'phone';
            if (empty($client?->email)) $missingFields[] = 'email';
            if (empty($client?->address)) $missingFields[] = 'address';

            $customerContext = [
                'type' => 'customer',
                'id' => $client ? (int) $client->id : null,
                'name' => $client->client_name ?? 'Unknown Customer',
                'email' => $client->email ?? null,
                'phone' => $client->contact_number ?? null,
                'address' => $client->address ?? null,
                'preferred_contact_method' => !empty($client?->contact_number) ? 'Phone' : 'Email',
                'status' => $client ? (bool) $client->status : false,
                'missing_fields' => $missingFields,
            ];
        }

        // 3. Machine Details & History Summary
        $machineContext = null;
        if (!empty($ticket->machine_ID)) {
            $machine = DB::table('machines as m')
                ->leftJoin('machine_categories as mc', 'mc.category_ID', '=', 'm.category_ID')
                ->where('m.machine_ID', $ticket->machine_ID)
                ->select(
                    'm.machine_ID',
                    'm.machine_name',
                    'm.brand',
                    'm.model',
                    'm.serial_number',
                    'm.status',
                    'm.purchase_date',
                    'm.last_maintenance_date',
                    'mc.category_name as category_name'
                )
                ->first();

            if ($machine) {
                $pastTicketCount = DB::table('tickets')
                    ->where('machine_ID', $ticket->machine_ID)
                    ->where('ticket_ID', '!=', $ticketId)
                    ->count();

                $lastResolved = DB::table('tickets')
                    ->where('machine_ID', $ticket->machine_ID)
                    ->where('ticket_ID', '!=', $ticketId)
                    ->whereNotNull('resolved_at')
                    ->orderByDesc('resolved_at')
                    ->value('resolved_at');

                $lastServiceDate = $lastResolved ?? $machine->last_maintenance_date ?? null;

                $machineContext = [
                    'linked' => true,
                    'machine_id' => (int) $machine->machine_ID,
                    'machine_name' => $machine->machine_name,
                    'make' => $machine->brand ?? 'Unknown',
                    'brand' => $machine->brand ?? 'Unknown',
                    'model' => $machine->model ?? 'Unknown',
                    'serial_number' => $machine->serial_number ?? 'N/A',
                    'status' => $machine->status ?? 'active',
                    'category' => $machine->category_name ?? 'General',
                    'location' => $customerContext['address'] ?? 'Customer Site',
                    'installation_date' => $machine->purchase_date ?? null,
                    'purchase_date' => $machine->purchase_date ?? null,
                    'last_maintenance_date' => $machine->last_maintenance_date ?? null,
                    'history_summary' => [
                        'past_ticket_count' => (int) $pastTicketCount,
                        'last_service_date' => $lastServiceDate ? \Carbon\Carbon::parse($lastServiceDate)->toIso8601String() : null,
                    ],
                ];
            }
        }

        return [
            'status' => 200,
            'data' => [
                'success' => true,
                'ticket_id' => (int) $ticketId,
                'ticket_number' => $ticket->ticket_number ?? null,
                'customer' => $customerContext,
                'machine' => $machineContext,
                'machine_message' => $machineContext ? null : 'No machine details linked',
            ],
        ];
    }

    /**
     * List all related service tickets for the machine linked to the given ticket.
     * Matches the scope of history_summary.past_ticket_count regardless of assignee or status.
     */
    public function getMachineHistory(int $ticketId, $user): array
    {
        $auth = $this->authorizeContextAccess($ticketId, $user);
        if (isset($auth['error'])) {
            return $auth['error'];
        }
        $ticket = $auth['ticket'];

        if (empty($ticket->machine_ID)) {
            return [
                'status' => 200,
                'data' => [
                    'success' => true,
                    'ticket_id' => (int) $ticketId,
                    'machine_id' => null,
                    'tickets' => [],
                ],
            ];
        }

        $rows = DB::table('tickets as t')
            ->leftJoin('problem_categories as pc', 'pc.problem_category_ID', '=', 't.problem_category_ID')
            ->leftJoin('ticket_statuses as ts', 'ts.ticket_status_ID', '=', 't.ticket_status_ID')
            ->leftJoin('ticket_priorities as tp', 'tp.priority_ID', '=', 't.priority_ID')
            ->leftJoin('machines as m', 'm.machine_ID', '=', 't.machine_ID')
            ->leftJoin('clients as c', 'c.id', '=', 't.created_by')
            ->leftJoin('employees as req', 'req.emp_id', '=', 't.requested_by')
            ->leftJoin('ticket_types as tt', 'tt.ticket_type_ID', '=', 't.ticket_type_ID')
            ->where('t.machine_ID', $ticket->machine_ID)
            ->where('t.ticket_ID', '!=', $ticketId)
            ->orderByDesc(DB::raw('COALESCE(t.resolved_at, t.closed_at, t.updated_at, t.created_at)'))
            ->select(
                't.ticket_ID',
                't.machine_ID',
                't.title',
                't.is_internal',
                't.requested_by',
                't.created_at',
                't.updated_at',
                't.resolved_at',
                't.closed_at',
                'pc.category_name',
                'ts.status_name',
                'tp.priority_name',
                'm.machine_name',
                'm.serial_number',
                'c.client_name',
                'c.address as client_address',
                'tt.type_name as ticket_type',
                DB::raw("TRIM(CONCAT(COALESCE(req.first_name, ''), ' ', COALESCE(req.last_name, ''))) as requester_employee_name")
            )
            ->get();

        $tickets = $rows->map(function ($row) {
            $isInternal = (bool) ($row->is_internal ?? false) || ($row->ticket_type ?? '') === 'Internal';
            $customerName = $isInternal
                ? (($row->requester_employee_name ?? '') !== ''
                    ? $row->requester_employee_name
                    : ($row->requested_by ? 'Employee #' . $row->requested_by : 'Internal Requester'))
                : ($row->client_name ?: 'Unknown Customer');

            $lastTs = $row->resolved_at ?? $row->closed_at ?? $row->updated_at ?? $row->created_at;

            return [
                'id' => 'TKT-' . str_pad((string) $row->ticket_ID, 4, '0', STR_PAD_LEFT),
                'ticket_ID' => (int) $row->ticket_ID,
                'machine_ID' => $row->machine_ID ? (int) $row->machine_ID : null,
                'title' => $row->title,
                'customer' => $customerName,
                'facility' => $isInternal ? null : ($row->client_address ?? null),
                'equipment' => ($row->machine_name || $row->serial_number)
                    ? ($row->machine_name . ($row->serial_number ? ' - ' . $row->serial_number : ''))
                    : 'Unspecified Equipment',
                'machine_name' => $row->machine_name ?? null,
                'serial_number' => $isInternal ? null : ($row->serial_number ?: null),
                'category' => $row->category_name ?? 'General',
                'priority' => $row->priority_name ?? 'Low',
                'status' => $row->status_name ?? 'Open',
                'created_at' => $row->created_at ? \Carbon\Carbon::parse($row->created_at)->toIso8601String() : null,
                'updated_at' => $row->updated_at ? \Carbon\Carbon::parse($row->updated_at)->toIso8601String() : null,
                'resolved_at' => $row->resolved_at ? \Carbon\Carbon::parse($row->resolved_at)->toIso8601String() : null,
                'closed_at' => $row->closed_at ? \Carbon\Carbon::parse($row->closed_at)->toIso8601String() : null,
                'lastUpdate' => $lastTs ? \Carbon\Carbon::parse($lastTs)->toIso8601String() : null,
                'is_internal' => $isInternal,
                'ticket_type' => $row->ticket_type ?? ($isInternal ? 'Internal' : 'External'),
            ];
        })->values()->all();

        return [
            'status' => 200,
            'data' => [
                'success' => true,
                'ticket_id' => (int) $ticketId,
                'machine_id' => (int) $ticket->machine_ID,
                'tickets' => $tickets,
            ],
        ];
    }

    /**
     * Dispatch both an in-app notification and email for a status change to the customer or
     * internal employee requester, honoring the 'status_update' delivery channel configuration.
     */
    private function notifyAndEmailTicketHolder(
        object $ticket,
        string $title,
        string $message,
        array $data = [],
        string $eventKey = 'ticket_status_changed',
        array $emailExtra = []
    ): void {
        $ticketId = (int) $ticket->ticket_ID;
        $context = $this->notificationService->ticketEmailContext($ticket);

        if (!empty($ticket->is_internal) && !empty($ticket->requested_by)) {
            $requesterId = (int) $ticket->requested_by;
            $this->notificationService->notifyRecipient($requesterId, 'employee', $title, $message, $ticketId, $data, 'status_update');
            $this->notificationService->sendTicketEmail(
                $requesterId,
                $title,
                $message,
                $ticketId,
                (string) ($ticket->title ?? ''),
                $context['category'],
                $context['priority'],
                $eventKey,
                $emailExtra
            );
            return;
        }

        if (!empty($ticket->created_by)) {
            $customerId = (int) $ticket->created_by;
            $this->notificationService->notifyCustomer($customerId, $title, $message, $ticketId, $data, 'status_update');
            $this->notificationService->sendCustomerEmail(
                $customerId,
                $title,
                $message,
                $ticketId,
                (string) ($ticket->title ?? ''),
                $context['category'],
                $context['priority'],
                $eventKey,
                $emailExtra
            );
        }
    }

    /**
     * Dispatch both an in-app notification and email for a status change to an employee recipient.
     */
    private function notifyAndEmailEmployee(
        int $empId,
        object $ticket,
        string $title,
        string $message,
        array $data = [],
        string $eventKey = 'ticket_status_changed',
        array $emailExtra = []
    ): void {
        $ticketId = (int) $ticket->ticket_ID;
        $context = $this->notificationService->ticketEmailContext($ticket);

        $this->notificationService->notifyRecipient($empId, 'employee', $title, $message, $ticketId, $data, 'status_update');
        $this->notificationService->sendTicketEmail(
            $empId,
            $title,
            $message,
            $ticketId,
            (string) ($ticket->title ?? ''),
            $context['category'],
            $context['priority'],
            $eventKey,
            $emailExtra
        );
    }

    /**
     * Collect distinct, non-empty department names in order while preserving original casing.
     */
    /**
     * Who the customer rates on a Resolved or Closed ticket. Only people who actually worked it:
     * assignees who accepted (or finished their part), and anyone who logged work on it even if they
     * were released later (a team lead taking over, a reassignment). Assignees who never accepted are
     * left out, so a rating is never forced on someone who did not touch the ticket. When nobody
     * worked it, Customer Service resolved it alone: the employee who moved it to Resolved or Closed
     * is the one to rate, and cs_only tells the form to skip the category's service questions.
     * Customers see names and departments only, so the card title is the department.
     *
     * @return array{people: array<int, array{id: int, name: string, department: ?string, jobTitle: string}>, cs_only: bool}
     */
    private function feedbackPersonnel(int $ticketId, string $statusName, $assignedEmployees): array
    {
        if (!in_array(strtolower(trim($statusName)), ['resolved', 'closed'], true)) {
            return ['people' => [], 'cs_only' => false];
        }

        $card = fn ($e, ?string $title = null) => [
            'id' => (int) $e->id,
            'name' => trim((string) $e->name),
            'department' => $e->department,
            'jobTitle' => $title ?? ($e->department ?: 'Support'),
        ];

        $people = [];
        foreach ($assignedEmployees as $e) {
            if (($e->assignment_status ?? null) === 'accepted' || !empty($e->completed_at)) {
                $people[(int) $e->id] = $card($e);
            }
        }

        DB::table('work_logs as wl')
            ->join('employees as e', 'e.emp_id', '=', 'wl.employee_id')
            ->where('wl.ticket_id', $ticketId)
            ->select('e.emp_id as id', DB::raw("CONCAT(e.first_name, ' ', e.last_name) as name"), 'e.department')
            ->distinct()
            ->get()
            ->each(function ($e) use (&$people, $card) {
                $people[(int) $e->id] ??= $card($e);
            });

        if (!empty($people)) {
            return ['people' => array_values($people), 'cs_only' => false];
        }

        $closer = DB::table('ticket_audit_logs as al')
            ->join('employees as e', 'e.emp_id', '=', 'al.action_by_ID')
            ->where('al.ticket_ID', $ticketId)
            ->whereNotIn('al.actor_type', ['customer', 'client', 'system'])
            // The state machine records the new state in after_state; the plain status change
            // action records it in details.new_status. Old rows may hold text that is not JSON.
            ->where(function ($q) {
                $q->whereRaw("(CASE WHEN JSON_VALID(al.after_state) THEN LOWER(JSON_UNQUOTE(JSON_EXTRACT(al.after_state, '$.state'))) END) IN ('resolved', 'closed')")
                    ->orWhereRaw("(CASE WHEN JSON_VALID(al.details) THEN LOWER(JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.new_status'))) END) IN ('resolved', 'closed')");
            })
            ->orderByDesc('al.log_ID')
            ->select('e.emp_id as id', DB::raw("CONCAT(e.first_name, ' ', e.last_name) as name"), 'e.department')
            ->first();

        return [
            'people' => $closer ? [$card($closer, 'Customer Service')] : [],
            'cs_only' => true,
        ];
    }

    private function uniqueDepartmentsFrom(array $assigneeDepartments, ?string $fallbackDepartment = null): array
    {
        $seen = [];
        $result = [];

        foreach ($assigneeDepartments as $dept) {
            $trimmed = trim((string) $dept);
            if ($trimmed === '') {
                continue;
            }
            $key = strtolower($trimmed);
            if (isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $result[] = $trimmed;
        }

        if (empty($result) && $fallbackDepartment !== null) {
            $fallback = trim($fallbackDepartment);
            if ($fallback !== '') {
                $result[] = $fallback;
            }
        }

        return $result;
    }
}
