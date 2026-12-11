<?php

namespace App\Services;

use App\Services\TicketCacheService;
use App\Services\TicketNotificationService;
use Illuminate\Support\Facades\DB;

class EmployeeReassignmentService
{
    protected TicketNotificationService $notificationService;
    protected TicketCacheService $cacheService;

    public function __construct(TicketNotificationService $notificationService, TicketCacheService $cacheService)
    {
        $this->notificationService = $notificationService;
        $this->cacheService = $cacheService;
    }

    /**
     * Submit an employee request for ticket reassignment.
     */
    public function submitRequest(int $ticketId, int $empId, string $reason): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        $assignment = DB::table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->where('employee_ID', $empId)
            ->where('assignment_status', '!=', DepartmentRoutingService::CLOSED_STATUS)
            ->first();

        if (!$assignment) {
            return ['status' => 403, 'data' => ['message' => 'You are not assigned to this ticket.']];
        }

        // A team lead decides on reassignment requests; they do not ask to be reassigned themself.
        $requester = DB::table('employees')->where('emp_id', $empId)->first(['role', 'position_level']);
        $requesterRole = strtolower(trim((string) ($requester->role ?? '')));
        if ($requester && !str_contains($requesterRole, 'admin')
            && (strtolower(trim((string) ($requester->position_level ?? ''))) === 'manager' || str_contains($requesterRole, 'manager'))) {
            return ['status' => 403, 'data' => [
                'message' => 'Team leads cannot request reassignment. Reassign the ticket to someone in your department instead.',
                'code' => 'TEAM_LEAD_CANNOT_REQUEST_REASSIGNMENT',
            ]];
        }

        // Spec 0048 (AC-5): no reassignment request while an On Hold request is pending.
        $gate = app(HoldRequestGate::class);
        $blocked = $gate->blockedResponse($gate->hasPendingRequest($ticketId));
        if ($blocked !== null) {
            return $blocked;
        }

        // Super Admin can cap how many times one employee asks to be taken off the same ticket.
        $limitBlocked = app(ReassignmentRequestLimit::class)->blockedResponse($ticketId, $empId);
        if ($limitBlocked !== null) {
            return $limitBlocked;
        }

        DB::transaction(function () use ($ticketId, $empId, $reason) {
            DB::table('reassignment_requests')
                ->where('ticket_id', $ticketId)
                ->where('status', 'pending')
                ->update([
                    'status' => 'superseded',
                    'updated_at' => now(),
                ]);

            DB::table('reassignment_requests')->insert([
                'ticket_id' => $ticketId,
                'employee_id' => $empId,
                'reason' => $reason,
                'status' => 'pending',
                'requested_at' => now(),
                'created_at' => now(),
                'updated_at' => now(),
            ]);

            DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->where('employee_ID', $empId)
                ->where('assignment_status', '!=', DepartmentRoutingService::CLOSED_STATUS)
                ->update([
                    'assignment_status' => 'reassign_requested',
                    'updated_at' => now(),
                ]);

            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => $ticketId,
                'action_type' => 'reassign_request',
                'action_by_ID' => $empId,
                'actor_type' => 'employee',
                'details' => json_encode(['reason' => $reason]),
                'created_at' => now(),
            ]);
        });

        $this->notificationService->broadcastTicketChange('reassign_requested', $ticketId, [
            'employee_id' => $empId,
            'reason' => $reason,
        ]);

        $this->cacheService->clearTicketCaches();

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if ($ticket) {
            $customerId = $ticket->created_by;
            $title = $ticket->title;
            $emp = DB::table('employees')->where('emp_id', $empId)->first();
            $empName = $emp ? ($emp->first_name . ' ' . $emp->last_name) : 'Engineer';
            $ticketRef = 'TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT);

            $csData = [
                'ticket_id' => $ticketId,
                'ticket_ref' => $ticketRef,
                'title' => $title,
                'requesting_employee' => $empName,
                'reason' => $reason,
                'type' => 'reassignment_request',
            ];

            $csTitle = 'Reassignment Requested';
            $csMessage = "Engineer " . $empName . " has requested reassignment for Ticket {$ticketRef}: \"" . $title . "\"." . ($reason !== '' ? " Reason: \"" . $reason . "\"." : "");

            // Route the request to the CSR who delegated the ticket, not every CSR.
            $delegatorId = (int) ($assignment->assigned_by ?? 0);
            $delegator = $delegatorId > 0
                ? DB::table('employees')->where('emp_id', $delegatorId)->where('role', 'customer service')->first()
                : null;

            if ($delegator) {
                $this->notificationService->notifyRecipient(
                    (int) $delegator->emp_id,
                    'employee',
                    $csTitle,
                    $csMessage,
                    $ticketId,
                    $csData,
                    'reassignment',
                    true
                );
            } else {
                // Delegator is unknown or no longer a CSR: fall back to CSRs in the engineer's branch.
                $branchCsIds = $emp && !empty($emp->branch)
                    ? DB::table('employees')
                        ->where('role', 'customer service')
                        ->where('branch', $emp->branch)
                        ->pluck('emp_id')
                    : collect();

                if ($branchCsIds->isNotEmpty()) {
                    foreach ($branchCsIds as $csEmpId) {
                        $this->notificationService->notifyRecipient((int) $csEmpId, 'employee', $csTitle, $csMessage, $ticketId, $csData, 'reassignment', true);
                    }
                } else {
                    $this->notificationService->notifyCS($csTitle, $csMessage, $ticketId, $csData, null, 'reassignment', true);
                }
            }

            // The team lead of the requesting employee's department supervises their work, so they hear
            // about the request too (a team lead who delegated the ticket is not a CSR and was skipped above).
            foreach ($this->teamLeadIdsFor($emp, $empId) as $leadId) {
                try {
                    $this->notificationService->notifyRecipient($leadId, 'employee', $csTitle, $csMessage, $ticketId, $csData, 'reassignment', true);
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::warning("Failed to notify team lead {$leadId} of reassignment request on ticket #{$ticketId}: " . $e->getMessage());
                }
            }

            // Privacy: reassignment is internal handling. Only an internal ticket's employee requester hears about it,
            // never an external customer (notifyCustomer routes internal tickets to requested_by).
            if (!empty($ticket->is_internal)) {
                $this->notificationService->notifyCustomer(
                    $customerId,
                    'Reassignment Requested',
                    "Engineer " . $empName . " has requested reassignment for your ticket {$ticketRef}: \"" . $title . "\".",
                    $ticketId
                );

                $catNameReas = DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '';
                $prioNameReas = DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '';
                $this->notificationService->sendCustomerEmail(
                    $customerId,
                    'Reassignment Requested',
                    "Engineer " . $empName . " has requested reassignment for your ticket {$ticketRef}: \"" . $title . "\".",
                    $ticketId,
                    $title,
                    $catNameReas,
                    $prioNameReas
                );
            }
        }

        return ['status' => 200, 'data' => ['message' => 'Reassignment request submitted successfully.']];
    }

    /**
     * Respond to a pending reassignment request (approve or deny).
     */
    public function respondToRequest(int $ticketId, array $validated, int $csEmpId): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found']];
        }

        if ($ticket->ticket_status_ID == 3) {
            return ['status' => 422, 'data' => ['message' => 'Resolved tickets cannot be reassigned.']];
        }

        $pendingRequest = DB::table('reassignment_requests')
            ->where('ticket_id', $ticketId)
            ->where('status', 'pending')
            ->orderByDesc('request_id')
            ->first();

        if (!$pendingRequest) {
            return ['status' => 404, 'data' => ['message' => 'No pending reassignment request found for this ticket.']];
        }

        $targetEmpId = $pendingRequest->employee_id;
        // One or more replacement employees; `new_employee_id` stays accepted for older clients.
        $newEmpIds = collect($validated['new_employee_ids'] ?? [])
            ->push($validated['new_employee_id'] ?? null)
            ->filter()
            ->map(fn ($id) => (int) $id)
            ->reject(fn ($id) => $id === (int) $targetEmpId)
            ->unique()
            ->values()
            ->all();
        $newEmpId = $newEmpIds[0] ?? null;
        $rawDenyReason = trim($validated['reason'] ?? '');
        $denyReason = $rawDenyReason !== '' ? mb_strtoupper(mb_substr($rawDenyReason, 0, 1)) . mb_substr($rawDenyReason, 1) : '';

        if ($validated['action'] === 'approve' && !empty($newEmpIds)) {
            $track = \App\Http\Controllers\EmployeeDirectoryController::resolveCategoryTrack($ticket);
            foreach ($newEmpIds as $candidateId) {
                $newEmp = DB::table('employees')->where('emp_id', $candidateId)->first();
                if (!$newEmp) {
                    continue;
                }
                // Spec 0045 (AC-11): the new holder must be a designated ticketing employee.
                if (\Ticketing\Auth\Access\TicketingAccess::isAdmin($newEmp) || !$newEmp->is_ticketing_employee || !$newEmp->is_active) {
                    return [
                        'status' => 403,
                        'data' => [
                            'message' => \Ticketing\Auth\Access\TicketingAccess::NOT_TICKETING_MESSAGE,
                            'code' => 'NOT_TICKETING_EMPLOYEE',
                            'employee_id' => (int) $candidateId,
                        ],
                    ];
                }
                // A request that was pending onto someone who has since gone on leave stays pending;
                // approving it is refused so the requester can cancel and ask again.
                if ($refusal = app(ActiveLeaveLookup::class)->assignmentRefusal([(int) $candidateId])) {
                    return $refusal;
                }
                $eligibility = \App\Http\Controllers\EmployeeDirectoryController::checkEligibility($newEmp, $ticket, $track);
                if (!$eligibility['eligible']) {
                    $name = trim(($newEmp->first_name ?? '') . ' ' . ($newEmp->last_name ?? ''));
                    return [
                        'status' => 422,
                        'data' => [
                            'message' => ($name !== '' ? $name : 'The selected employee') . ' is not eligible for this ticket category.',
                            'code' => 'INELIGIBLE_EMPLOYEE',
                            'reason' => $eligibility['reason'],
                            'employee_id' => (int) $candidateId,
                        ],
                    ];
                }
            }
        }

        DB::transaction(function () use ($ticketId, $pendingRequest, $validated, $csEmpId, $targetEmpId, $newEmpId, $newEmpIds, $denyReason) {
            if ($validated['action'] === 'approve') {
                DB::table('reassignment_requests')
                    ->where('request_id', $pendingRequest->request_id)
                    ->update([
                        'status' => 'approved',
                        'reviewed_at' => now(),
                        'updated_at' => now(),
                    ]);

                DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('employee_ID', $targetEmpId)
                    ->delete();

                $updateData = ['updated_at' => now()];
                if ($newEmpId) {
                    $inProgressId = DB::table('ticket_statuses')
                        ->whereRaw('LOWER(status_name) = ?', ['in progress'])
                        ->value('ticket_status_ID') ?? 2;
                    $updateData['assigned_to'] = $newEmpId;
                    $updateData['ticket_status_ID'] = $inProgressId;
                    $updateData['custom_status_id'] = null;
                    $updateData['in_progress_owner'] = 'employee';
                } else {
                    $inProgressId = DB::table('ticket_statuses')
                        ->whereRaw('LOWER(status_name) = ?', ['in progress'])
                        ->value('ticket_status_ID') ?? 2;
                    $updateData['assigned_to'] = null;
                    $updateData['ticket_status_ID'] = $inProgressId;
                    $updateData['custom_status_id'] = null;
                    $updateData['in_progress_owner'] = 'cs';
                }

                DB::table('tickets')
                    ->where('ticket_ID', $ticketId)
                    ->update($updateData);

                // Skip anyone already on the ticket (co-assignees keep their existing row).
                $alreadyAssigned = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->whereIn('employee_ID', $newEmpIds ?: [0])
                    ->pluck('employee_ID')
                    ->map(fn ($id) => (int) $id)
                    ->all();

                foreach ($newEmpIds as $assigneeId) {
                    if (in_array($assigneeId, $alreadyAssigned, true)) {
                        continue;
                    }
                    DB::table('ticket_assignments')->insert([
                        'ticket_ID' => $ticketId,
                        'employee_ID' => $assigneeId,
                        'assigned_by' => $csEmpId,
                        'assignment_status' => 'assigned',
                        'assigned_at' => now(),
                        'completed_at' => null,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                }

                // Spec 0039 (AC-1, AC-3): the requester stops holding the ticket; the new assignee starts.
                $periods = app(AssignmentPeriodRecorder::class);
                $periods->release(
                    $ticketId,
                    $newEmpId ? AssignmentPeriodRecorder::REASON_REASSIGNED : AssignmentPeriodRecorder::REASON_RETURNED_TO_CS,
                    [(int) $targetEmpId]
                );
                foreach ($newEmpIds as $assigneeId) {
                    $periods->open($ticketId, (int) $assigneeId, (int) $csEmpId);
                }

                DB::table('ticket_audit_logs')->insert([
                    'ticket_ID' => $ticketId,
                    'action_type' => 'reassign_approve',
                    'action_by_ID' => $csEmpId,
                    'actor_type' => 'employee',
                    'details' => json_encode([
                        'message' => 'Reassignment request approved.',
                        'new_employee_id' => $newEmpId,
                        'new_employee_ids' => $newEmpIds,
                    ]),
                    'created_at' => now(),
                ]);
            } else {
                DB::table('reassignment_requests')
                    ->where('request_id', $pendingRequest->request_id)
                    ->update([
                        'status' => 'denied',
                        'deny_reason' => $denyReason,
                        'reviewed_at' => now(),
                        'updated_at' => now(),
                    ]);

                // The request overwrote the assignment status with reassign_requested, but accepted_at
                // survives it and tells us whether the employee had already accepted the ticket.
                $requesterAssignment = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('employee_ID', $targetEmpId)
                    ->where('assignment_status', '!=', DepartmentRoutingService::CLOSED_STATUS)
                    ->first();
                $hadAccepted = $requesterAssignment !== null && $requesterAssignment->accepted_at !== null;

                DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('employee_ID', $targetEmpId)
                    ->update([
                        'assignment_status' => $hadAccepted ? 'accepted' : 'assigned',
                        'updated_at' => now(),
                    ]);

                if ($hadAccepted) {
                    // Already being worked on: the employee keeps working it. Asking for reassignment
                    // never changed the ticket status, so it is left as it was.
                    DB::table('tickets')
                        ->where('ticket_ID', $ticketId)
                        ->update([
                            'assigned_to' => $targetEmpId,
                            'updated_at' => now(),
                        ]);
                } else {
                    // Not accepted yet: the ticket goes back to Pending Assignment. The employee keeps it
                    // and must accept it, and CS sees it in the Pending Assignment tab meanwhile. (It used
                    // to go In Progress, which the CS queue counted as pending but hid from the list.)
                    $pendingAssignmentId = DB::table('ticket_statuses')
                        ->whereRaw('LOWER(status_name) = ?', ['pending assignment'])
                        ->value('ticket_status_ID') ?? 10;

                    DB::table('tickets')
                        ->where('ticket_ID', $ticketId)
                        ->update([
                            'assigned_to' => $targetEmpId,
                            'ticket_status_ID' => $pendingAssignmentId,
                            // Leaving the label's base: clear the custom status label (reads ignore it anyway).
                            'custom_status_id' => null,
                            'in_progress_owner' => null,
                            'updated_at' => now(),
                        ]);
                }

                DB::table('ticket_audit_logs')->insert([
                    'ticket_ID' => $ticketId,
                    'action_type' => 'reassign_deny',
                    'action_by_ID' => $csEmpId,
                    'actor_type' => 'employee',
                    'details' => json_encode([
                        'message' => 'Reassignment request denied.',
                        'reason' => $denyReason,
                    ]),
                    'created_at' => now(),
                ]);
            }
        });

        $this->notificationService->broadcastTicketChange('reassigned_response', $ticketId, [
            'ticket_id' => $ticketId,
            'ticket_ID' => $ticketId,
            'ticketId' => $ticketId,
            'action' => $validated['action'],
            'employee_id' => $targetEmpId,
            'assigned_to' => $validated['action'] === 'approve' ? $newEmpId : $targetEmpId,
            'employee_ids' => $validated['action'] === 'approve' ? $newEmpIds : [$targetEmpId],
            'removed_employee_ids' => $validated['action'] === 'approve' ? [$targetEmpId] : [],
            'previous_employee_ids' => $validated['action'] === 'approve' ? [$targetEmpId] : [],
            'disapproval_reason' => $validated['action'] === 'deny' ? $denyReason : null,
            'reassignment_deny_reason' => $validated['action'] === 'deny' ? $denyReason : null,
            'disapprovalReason' => $validated['action'] === 'deny' ? $denyReason : null,
            'reassignmentDenyReason' => $validated['action'] === 'deny' ? $denyReason : null,
        ]);

        $this->cacheService->clearTicketCaches();

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if ($ticket) {
            $customerId = $ticket->created_by;
            $title = $ticket->title;
            $ticketRef = 'TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT);
            $categoryName = DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '';
            $priorityName = DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID)->value('priority_name') ?? '';
            // Who decided: a CSR or the requesting employee's team lead.
            $decider = DB::table('employees')->where('emp_id', $csEmpId)->first(['first_name', 'last_name']);
            $deciderName = $decider ? trim(($decider->first_name ?? '') . ' ' . ($decider->last_name ?? '')) : '';
            $deciderName = $deciderName !== '' ? $deciderName : 'CSR';

            if ($validated['action'] === 'approve') {
                $this->notificationService->notifyRecipient(
                    $targetEmpId,
                    'employee',
                    'Reassignment Approved',
                    "Your reassignment request for Ticket {$ticketRef}: \"" . $title . "\" was approved.",
                    $ticketId,
                    ['ticket_id' => $ticketId, 'ticket_ref' => $ticketRef, 'title' => $title, 'type' => 'reassignment_approved'],
                    'reassignment'
                );

                $newEmpNames = [];
                foreach ($newEmpIds as $assigneeId) {
                    $newEmpData = DB::table('employees')->where('emp_id', $assigneeId)->first();
                    $newEmpName = $newEmpData ? ($newEmpData->first_name . ' ' . $newEmpData->last_name) : 'Engineer';
                    $newEmpNames[] = $newEmpName;

                    $assignData = [
                        'ticket_id' => $ticketId,
                        'ticket_ref' => $ticketRef,
                        'title' => $title,
                        'category' => $categoryName,
                        'priority' => $priorityName,
                        'type' => 'ticket_assigned',
                    ];

                    $this->notificationService->notifyRecipient(
                        $assigneeId,
                        'employee',
                        'Ticket Reassigned',
                        "Ticket {$ticketRef}: \"" . $title . "\" has been reassigned to you.",
                        $ticketId,
                        $assignData
                    );

                    $this->notificationService->sendTicketEmail(
                        $assigneeId,
                        'Ticket Reassigned',
                        "Ticket {$ticketRef}: \"{$title}\" has been reassigned to you.",
                        $ticketId,
                        $title,
                        $categoryName,
                        $priorityName
                    );

                    // If ticket is already breached, re-trigger immediate breach alert to newly assigned employee
                    $isBreached = ($ticket->sla_status ?? '') === 'Breached' || ($ticket->resolution_due_at && \Carbon\Carbon::parse($ticket->resolution_due_at)->isPast());
                    if ($isBreached) {
                        $overdueMinutes = $ticket->resolution_due_at ? max(1, (int) \Carbon\Carbon::parse($ticket->resolution_due_at)->diffInMinutes(now())) : 0;
                        $overdueDuration = $overdueMinutes >= 60
                            ? round($overdueMinutes / 60, 1) . ' hours overdue'
                            : "{$overdueMinutes} minutes overdue";

                        $customerName = $customerId ? (DB::table('clients')->where('id', $customerId)->value('client_name') ?? 'Valued Customer') : 'Valued Customer';

                        $breachData = [
                            'type' => 'overdue_sla_breach',
                            'ticket_id' => $ticketId,
                            'ticket_ref' => $ticketRef,
                            'title' => $title,
                            'summary' => $title,
                            'customer' => $customerName,
                            'category' => $categoryName,
                            'priority' => $priorityName,
                            'overdue_duration' => $overdueDuration,
                            'sla_status' => 'Breached',
                            'due_at' => $ticket->resolution_due_at ? \Carbon\Carbon::parse($ticket->resolution_due_at)->toIso8601String() : null,
                            'link' => "/ticketing/employee/machine",
                            'deep_link' => "/ticketing/employee/machine",
                            'is_reassignment' => true,
                        ];

                        $this->notificationService->notifyRecipient(
                            $assigneeId,
                            'employee',
                            "SLA Alert: Reassigned Ticket {$ticketRef} Already Breached",
                            "Urgent: You have been assigned Ticket {$ticketRef}: \"{$title}\" which has already breached its resolution SLA deadline ({$overdueDuration}). Immediate action required.",
                            $ticketId,
                            $breachData,
                            'overdue_sla_breach'
                        );

                        $this->notificationService->sendTicketEmail(
                            $assigneeId,
                            "SLA Alert: Reassigned Ticket {$ticketRef} Already Breached",
                            "Urgent: You have been assigned Ticket {$ticketRef}: \"{$title}\" which has already breached its resolution SLA deadline ({$overdueDuration}). Immediate action required.",
                            $ticketId,
                            $title,
                            $categoryName,
                            $priorityName,
                            'overdue_sla_breach',
                            [
                                'customer_name' => $customerName,
                                'sla_deadline' => $ticket->resolution_due_at,
                                'overdue_duration' => $overdueDuration,
                            ]
                        );

                        try {
                            DB::table('ticket_audit_logs')->insert([
                                'ticket_ID' => $ticketId,
                                'action_type' => 'sla_breached_reassigned',
                                'action_by_ID' => $csEmpId,
                                'actor_type' => 'employee',
                                'details' => json_encode([
                                    'sla_status' => 'Breached',
                                    'due_at' => $ticket->resolution_due_at,
                                    'overdue_duration' => $overdueDuration,
                                    'new_employee_id' => $assigneeId,
                                ]),
                                'created_at' => now(),
                            ]);
                        } catch (\Throwable $e) {}
                    }
                }

                $this->notificationService->notifyCS(
                    'Reassignment Approved',
                    "Reassignment request for Ticket {$ticketRef}: \"" . $title . "\" was approved." . (!empty($newEmpNames) ? " Ticket reassigned to " . implode(', ', $newEmpNames) . "." : ""),
                    $ticketId,
                    null,
                    $csEmpId
                );
            } else {
                $denialData = [
                    'ticket_id' => $ticketId,
                    'ticket_ref' => $ticketRef,
                    'title' => $title,
                    'type' => 'reassignment_denied',
                    'reason' => $denyReason,
                ];

                $this->notificationService->notifyRecipient(
                    $targetEmpId,
                    'employee',
                    'Reassignment Rejected',
                    "Your reassignment request for Ticket {$ticketRef}: \"" . $title . "\" was rejected." . ($denyReason !== '' ? " Reason: \"" . $denyReason . "\"." : ""),
                    $ticketId,
                    $denialData,
                    'reassignment'
                );

                $this->notificationService->notifyCS(
                    'Reassignment Rejected',
                    "Reassignment request for Ticket {$ticketRef}: \"" . $title . "\" was rejected by {$deciderName}." . ($denyReason !== '' ? " Reason: \"" . $denyReason . "\"." : ""),
                    $ticketId,
                    null,
                    $csEmpId
                );
            }

            // Privacy: only an internal ticket's employee requester hears the outcome, never an external customer.
            if (!empty($ticket->is_internal)) {
                $this->notificationService->notifyCustomer(
                    $customerId,
                    $validated['action'] === 'approve' ? 'Ticket Reassigned' : 'Reassignment Rejected',
                    $validated['action'] === 'approve'
                        ? "Reassignment request for your ticket {$ticketRef}: \"" . $title . "\" was approved. The ticket has been reassigned to a new engineer."
                        : "Reassignment request for ticket {$ticketRef}: \"" . $title . "\" was rejected.",
                    $ticketId
                );

                $reassignEmailSubject = $validated['action'] === 'approve' ? 'Ticket Reassigned' : 'Reassignment Rejected';
                $reassignEmailMessage = $validated['action'] === 'approve'
                    ? "Reassignment request for your ticket {$ticketRef}: \"" . $title . "\" was approved. The ticket has been reassigned to a new engineer."
                    : "Reassignment request for ticket {$ticketRef}: \"" . $title . "\" was rejected.";
                $this->notificationService->sendCustomerEmail(
                    $customerId,
                    $reassignEmailSubject,
                    $reassignEmailMessage,
                    $ticketId,
                    $title,
                    $categoryName,
                    $priorityName
                );
            }
        }

        return ['status' => 200, 'data' => ['message' => 'Reassignment request responded to successfully.']];
    }

    /**
     * List all reassignment requests filtered by status and role.
     */
    public function listRequests($user, ?string $status): array
    {
        $query = DB::table('reassignment_requests as rr')
            ->join('tickets as t', 't.ticket_ID', '=', 'rr.ticket_id')
            ->join('employees as e', 'e.emp_id', '=', 'rr.employee_id')
            ->select(
                'rr.request_id',
                'rr.ticket_id',
                'rr.employee_id',
                'rr.reason',
                'rr.status',
                'rr.requested_at',
                'rr.reviewed_at',
                't.title as ticket_title',
                'e.first_name',
                'e.last_name',
                'e.email as employee_email'
            );

        $role = strtolower(trim((string) ($user->role ?? '')));
        $isCS = in_array($role, ['customer service', 'customer support', 'cs', 'cs_manager', 'cs manager', 'head of cs', 'head of customer service', 'admin', 'superadmin', 'super admin']);
        if (!$isCS) {
            $query->where('rr.employee_id', $user->emp_id);
        } elseif (in_array($role, ['customer service', 'customer support', 'cs'], true)) {
            // A CSR works pending requests for tickets they delegated, plus fallback requests when delegator is absent or not a CSR.
            $csId = (int) $user->emp_id;
            $csBranch = !empty($user->branch) ? trim((string) $user->branch) : null;
            $query->where(function ($q) use ($csId, $csBranch) {
                $q->where('rr.status', '!=', 'pending')
                    ->orWhereExists(function ($sub) use ($csId) {
                        $sub->select(DB::raw(1))
                            ->from('ticket_assignments as ta')
                            ->whereColumn('ta.ticket_ID', 'rr.ticket_id')
                            ->whereColumn('ta.employee_ID', 'rr.employee_id')
                            ->where('ta.assigned_by', $csId);
                    })
                    ->orWhere(function ($fallbackQ) use ($csBranch) {
                        $fallbackQ->whereNotExists(function ($delegatorSub) {
                            $delegatorSub->select(DB::raw(1))
                                ->from('ticket_assignments as ta2')
                                ->join('employees as del', 'del.emp_id', '=', 'ta2.assigned_by')
                                ->whereColumn('ta2.ticket_ID', 'rr.ticket_id')
                                ->whereColumn('ta2.employee_ID', 'rr.employee_id')
                                ->whereIn('del.role', ['customer service', 'customer support', 'cs']);
                        });

                        if ($csBranch) {
                            $fallbackQ->where(function ($bQ) use ($csBranch) {
                                $bQ->where('e.branch', $csBranch)
                                    ->orWhereNull('e.branch')
                                    ->orWhere('e.branch', '');
                            });
                        }
                    });
            });
        }

        if ($status) {
            $query->where('rr.status', $status);
        }

        return $query->orderByDesc('rr.requested_at')->get()->map(function ($row) {
            return [
                'request_id' => $row->request_id,
                'ticket_id' => $row->ticket_id,
                'id' => 'TKT-' . str_pad((string) $row->ticket_id, 4, '0', STR_PAD_LEFT),
                'employee_id' => $row->employee_id,
                'employee_name' => trim($row->first_name . ' ' . $row->last_name),
                'employee_email' => $row->employee_email,
                'reason' => $row->reason,
                'status' => $row->status,
                'requested_at' => $row->requested_at,
                'reviewed_at' => $row->reviewed_at,
                'ticket_title' => $row->ticket_title,
            ];
        })->all();
    }

    /**
     * Whether this employee is a team lead of the department of the employee who has the ticket's
     * pending reassignment request.
     */
    public function isTeamLeadForPendingRequest(int $ticketId, int $actorEmpId): bool
    {
        $requesterId = (int) DB::table('reassignment_requests')
            ->where('ticket_id', $ticketId)
            ->where('status', 'pending')
            ->orderByDesc('request_id')
            ->value('employee_id');
        if ($requesterId <= 0 || $requesterId === $actorEmpId) {
            return false;
        }

        $requester = DB::table('employees')->where('emp_id', $requesterId)->first();

        return in_array($actorEmpId, $this->teamLeadIdsFor($requester, $requesterId), true);
    }

    /**
     * Why a team lead's approval cannot go ahead, or null: they must pick at least one replacement,
     * and every replacement must be in the team lead's own department.
     *
     * @return array{message: string, code: string}|null
     */
    public function teamLeadReplacementError(int $leadEmpId, array $validated): ?array
    {
        $ids = collect($validated['new_employee_ids'] ?? [])
            ->push($validated['new_employee_id'] ?? null)
            ->filter()
            ->map(fn ($id) => (int) $id)
            ->unique()
            ->values();
        if ($ids->isEmpty()) {
            return ['message' => 'Select at least one employee to take over this ticket.', 'code' => 'REPLACEMENT_REQUIRED'];
        }

        $leadDept = strtolower(trim((string) DB::table('employees')->where('emp_id', $leadEmpId)->value('department')));
        $outside = DB::table('employees')
            ->whereIn('emp_id', $ids->all())
            ->get(['emp_id', 'department'])
            ->filter(fn ($e) => strtolower(trim((string) $e->department)) !== $leadDept);
        if ($outside->isNotEmpty()) {
            return ['message' => 'You can only reassign this ticket to employees in your own department.', 'code' => 'OUTSIDE_DEPARTMENT'];
        }

        return null;
    }

    /**
     * Active team leads (managers, never admins) of the employee's department in the employee's
     * branch, excluding the employee themself.
     *
     * @return int[]
     */
    protected function teamLeadIdsFor(?object $employee, int $empId): array
    {
        $department = strtolower(trim((string) ($employee->department ?? '')));
        if ($department === '') {
            return [];
        }
        $branchId = (int) ($employee->branch_id ?? 0);

        return DB::table('employees')
            ->where('is_active', 1)
            ->where('emp_id', '!=', $empId)
            ->whereRaw('LOWER(TRIM(COALESCE(department, ""))) = ?', [$department])
            ->when($branchId > 0, fn ($q) => $q->where('branch_id', $branchId))
            ->whereNotIn(DB::raw('LOWER(TRIM(COALESCE(role, "")))'), ['admin', 'superadmin', 'super admin', 'it admin', 'administrator', 'system administrator'])
            ->where(function ($q) {
                $q->whereRaw('LOWER(TRIM(COALESCE(position_level, ""))) = ?', ['manager'])
                    ->orWhereRaw('LOWER(COALESCE(role, "")) LIKE ?', ['%manager%']);
            })
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }
}
