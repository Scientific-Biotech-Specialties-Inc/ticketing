<?php

namespace App\Services;

use App\Http\Controllers\EmployeeDirectoryController;
use App\Models\EmployeeLeaveRequest;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Ticketing\Auth\Access\TicketingAccess;

/**
 * Employee leave requests, approval routing, and active-leave availability lookup.
 *
 * Approval hierarchy:
 *  - Regular employees / engineers / CS -> their department manager (fallback: branch admin)
 *  - Department managers (IT / Service / CS) -> their branch admin (fallback: superadmin)
 *  - Branch admins -> superadmin
 */
class EmployeeLeaveService
{
    public const STATUS_PENDING = 'pending';
    public const STATUS_APPROVED = 'approved';
    public const STATUS_REJECTED = 'rejected';
    public const STATUS_CANCELLED = 'cancelled';

    public const LEAVE_TYPES = ['vacation', 'sick', 'emergency', 'other'];

    public const TIER_DEPARTMENT_MANAGER = 'department_manager';
    public const TIER_BRANCH_ADMIN = 'branch_admin';
    public const TIER_SUPERADMIN = 'superadmin';

    public function __construct(
        protected DepartmentManagerResolver $managers,
        protected TicketingAccessService $access,
        protected TicketNotificationService $notifications,
    ) {}

    /**
     * List the authenticated employee's own leave requests (newest first).
     */
    public function myRequests($user): array
    {
        $employee = $this->resolveEmployee($user);
        if (!$employee) {
            return ['status' => 404, 'data' => ['message' => 'Employee profile not found.']];
        }

        $rows = EmployeeLeaveRequest::where('emp_id', (int) $employee->emp_id)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->get();

        $moved = $this->handovers()->movedTicketsByLeave($rows->pluck('id')->map(fn ($id) => (int) $id)->all());

        return [
            'status' => 200,
            'data' => [
                'requests' => $rows->map(fn ($r) => $this->formatLeave($r, $employee, $user) + [
                    'handovers' => $moved[(int) $r->id] ?? [],
                ])->values()->all(),
                'approver_label' => $this->approverTierLabel($this->determineApproverTier($employee, $user)),
            ],
        ];
    }

    /**
     * Submit a new leave request for the authenticated employee.
     */
    public function submit($user, array $validated): array
    {
        $employee = $this->resolveEmployee($user);
        if (!$employee) {
            return ['status' => 404, 'data' => ['message' => 'Employee profile not found.']];
        }

        if ($this->access->isSuperAdmin($user) || TicketingAccess::normalizeRole($employee->role ?? '') === 'superadmin') {
            return [
                'status' => 422,
                'data' => ['message' => 'Superadmin accounts do not submit leave requests for approval.'],
            ];
        }

        $empId = (int) $employee->emp_id;
        $startDate = (string) $validated['start_date'];
        $endDate = (string) $validated['end_date'];

        $overlap = EmployeeLeaveRequest::where('emp_id', $empId)
            ->whereIn('status', [self::STATUS_PENDING, self::STATUS_APPROVED])
            ->where('start_date', '<=', $endDate)
            ->where('end_date', '>=', $startDate)
            ->exists();

        if ($overlap) {
            return [
                'status' => 422,
                'data' => ['message' => 'You already have a pending or approved leave request overlapping these dates.'],
            ];
        }

        $tier = $this->determineApproverTier($employee, $user);

        $leave = EmployeeLeaveRequest::create([
            'emp_id' => $empId,
            'leave_type' => (string) $validated['leave_type'],
            'start_date' => $startDate,
            'end_date' => $endDate,
            'reason' => trim((string) $validated['reason']),
            'status' => self::STATUS_PENDING,
            'approver_tier' => $tier,
        ]);

        $this->notifyApproversOnSubmit($employee, $leave);

        return [
            'status' => 201,
            'data' => [
                'message' => 'Leave request submitted for ' . $this->approverTierLabel($tier) . ' approval.',
                'request' => $this->formatLeave($leave, $employee, $user),
            ],
        ];
    }

    /**
     * Cancel the employee's own pending or upcoming approved leave request.
     */
    public function cancel($user, int $id): array
    {
        $employee = $this->resolveEmployee($user);
        if (!$employee) {
            return ['status' => 404, 'data' => ['message' => 'Employee profile not found.']];
        }

        $leave = EmployeeLeaveRequest::find($id);
        if (!$leave) {
            return ['status' => 404, 'data' => ['message' => 'Leave request not found.']];
        }

        if ((int) $leave->emp_id !== (int) $employee->emp_id) {
            return ['status' => 403, 'data' => ['message' => 'You can only cancel your own leave requests.']];
        }

        if (!in_array($leave->status, [self::STATUS_PENDING, self::STATUS_APPROVED], true)) {
            return ['status' => 409, 'data' => ['message' => 'Only pending or approved leave requests can be cancelled.']];
        }

        $today = $this->todayInBusinessTz();
        if ($leave->status === self::STATUS_APPROVED && $leave->end_date->format('Y-m-d') < $today) {
            return ['status' => 409, 'data' => ['message' => 'Past leave requests cannot be cancelled.']];
        }

        $leave->update(['status' => self::STATUS_CANCELLED]);

        return [
            'status' => 200,
            'data' => [
                'message' => 'Leave request cancelled.',
                'request' => $this->formatLeave($leave->fresh(), $employee, $user),
            ],
        ];
    }

    /**
     * List leave requests visible to an authorized approver (Department Manager, Branch Admin, SuperAdmin).
     */
    public function listForApprover($user, ?string $status = null): array
    {
        if (!$this->isApproverRole($user)) {
            return ['status' => 403, 'data' => ['message' => 'Only managers, branch admins, or superadmins can review leave requests.']];
        }

        $actorEmp = $this->resolveEmployee($user);
        $actorEmpId = (int) ($actorEmp->emp_id ?? $user->emp_id ?? $user->id ?? 0);

        $query = EmployeeLeaveRequest::query()
            ->where('emp_id', '!=', $actorEmpId)
            ->orderByRaw("CASE WHEN status = 'pending' THEN 0 ELSE 1 END")
            ->orderByDesc('created_at')
            ->orderByDesc('id');

        if ($status && in_array($status, [self::STATUS_PENDING, self::STATUS_APPROVED, self::STATUS_REJECTED, self::STATUS_CANCELLED], true)) {
            $query->where('status', $status);
        }

        $rows = $query->get();
        if ($rows->isEmpty()) {
            return ['status' => 200, 'data' => ['requests' => [], 'pending_count' => 0]];
        }

        $empMap = DB::table('employees')
            ->whereIn('emp_id', $rows->pluck('emp_id')->unique()->all())
            ->get()
            ->keyBy('emp_id');

        $openTicketCounts = $this->openTicketCountsByEmployee($rows->pluck('emp_id')->unique()->all());
        $handoverActorEmp = $this->handovers()->employeeFor($user);

        $visible = [];
        $visibleRows = [];
        $pendingCount = 0;

        foreach ($rows as $row) {
            $requester = $empMap->get($row->emp_id);
            if (!$requester) {
                continue;
            }
            // Handover actors also see leaves outside their approver tier, to hand over the tickets;
            // approving or rejecting still follows the approver tier rules.
            $canHandover = $this->handovers()->actorRole($user, $handoverActorEmp, $requester) !== null;
            if (!$this->canActorView($user, $actorEmp, $row, $requester) && !$canHandover) {
                continue;
            }
            $canAct = $row->status === self::STATUS_PENDING && $this->canActorApprove($user, $actorEmp, $row, $requester);
            if ($row->status === self::STATUS_PENDING && $canAct) {
                $pendingCount++;
            }
            $visible[] = $this->formatLeave(
                $row,
                $requester,
                null,
                $canAct,
                (int) ($openTicketCounts[$row->emp_id] ?? 0)
            ) + ['can_handover' => $canHandover];
            $visibleRows[] = $row;
        }

        $handoverPending = $this->handovers()->pendingCounts($visibleRows);
        foreach ($visible as $i => $request) {
            $visible[$i]['handover_pending_count'] = $request['can_handover'] ? ($handoverPending[$request['id']] ?? 0) : 0;
        }

        return [
            'status' => 200,
            'data' => [
                'requests' => $visible,
                'pending_count' => $pendingCount,
            ],
        ];
    }

    /**
     * Approve or reject a pending leave request.
     */
    public function respond($user, int $id, string $action, ?string $decisionNote = null): array
    {
        if (!$this->isApproverRole($user)) {
            return ['status' => 403, 'data' => ['message' => 'Only managers, branch admins, or superadmins can decide leave requests.']];
        }

        $actorEmp = $this->resolveEmployee($user);
        $actorEmpId = (int) ($actorEmp->emp_id ?? $user->emp_id ?? $user->id ?? 0);

        $leave = EmployeeLeaveRequest::find($id);
        if (!$leave) {
            return ['status' => 404, 'data' => ['message' => 'Leave request not found.']];
        }

        if ((int) $leave->emp_id === $actorEmpId) {
            return ['status' => 403, 'data' => ['message' => 'Self-approval is not permitted.']];
        }

        $requester = DB::table('employees')->where('emp_id', (int) $leave->emp_id)->first();
        if (!$requester || !$this->canActorApprove($user, $actorEmp, $leave, $requester)) {
            return ['status' => 403, 'data' => ['message' => 'You are not authorized to approve or reject this leave request.']];
        }

        if ($leave->status !== self::STATUS_PENDING) {
            return ['status' => 409, 'data' => ['message' => 'This leave request has already been processed.']];
        }

        // A leave is approved only once nothing is left with the employee: every open ticket must be
        // reassigned, returned to the department queue, or dropped from its escalation first.
        // Rejecting is never blocked.
        if ($action === 'approve') {
            $stillOpen = $this->openTicketCountsByEmployee([(int) $leave->emp_id])[(int) $leave->emp_id] ?? 0;
            if ($stillOpen > 0) {
                return ['status' => 409, 'data' => [
                    'message' => "Hand over this employee's {$stillOpen} open " . ($stillOpen === 1 ? 'ticket' : 'tickets')
                        . ' (reassign or return to the department queue) before approving the leave.',
                    'code' => 'HANDOVER_REQUIRED',
                    'open_tickets_count' => $stillOpen,
                ]];
            }
        }

        $newStatus = $action === 'approve' ? self::STATUS_APPROVED : self::STATUS_REJECTED;
        $actorName = $actorEmp
            ? trim(($actorEmp->first_name ?? '') . ' ' . ($actorEmp->last_name ?? ''))
            : trim((string) ($user->name ?? $user->email ?? 'Approver'));

        $leave->update([
            'status' => $newStatus,
            'approver_emp_id' => $actorEmpId,
            'approver_name' => $actorName !== '' ? $actorName : 'Approver',
            'decision_note' => $decisionNote !== null ? trim($decisionNote) : null,
            'decided_at' => now(),
        ]);

        $openCount = $this->openTicketCountsByEmployee([(int) $leave->emp_id])[(int) $leave->emp_id] ?? 0;

        $this->notifyRequesterOnDecision($requester, $leave->fresh(), $actorName, $openCount);

        return [
            'status' => 200,
            'data' => [
                'message' => $newStatus === self::STATUS_APPROVED
                    ? ($openCount > 0
                        ? "Leave request approved. The employee has {$openCount} open ticket(s) to hand over."
                        : 'Leave request approved.')
                    : 'Leave request rejected.',
                'request' => $this->formatLeave($leave->fresh(), $requester, null, false, $openCount) + [
                    'can_handover' => $this->handovers()->actorRole($user, $this->handovers()->employeeFor($user), $requester) !== null,
                    'handover_pending_count' => $this->handovers()->pendingCounts([$leave->fresh()])[(int) $leave->id] ?? 0,
                ],
                'active_open_tickets_count' => $openCount,
            ],
        ];
    }

    /**
     * Map active approved leave records keyed by emp_id for directory & assignment pickers.
     * Safe when the table does not exist yet in isolated test databases.
     */
    public function activeLeavesByEmpIds(array $empIds = [], ?string $onDate = null): array
    {
        return app(ActiveLeaveLookup::class)->activeLeavesByEmpIds($empIds, $onDate);
    }

    /**
     * Determine which approver tier owns a requester's leave approval.
     */
    public function determineApproverTier(object $employee, $user = null): string
    {
        $role = TicketingAccess::normalizeRole($user->role ?? $employee->role ?? '');
        if ($role === 'admin' || TicketingAccess::isAdmin($employee)) {
            return self::TIER_SUPERADMIN;
        }

        if (EmployeeDirectoryController::isTeamLeadOrManager($employee)) {
            return $this->hasActiveBranchAdminFor($employee)
                ? self::TIER_BRANCH_ADMIN
                : self::TIER_SUPERADMIN;
        }

        $deptKey = $this->managers->normalize((string) ($employee->department ?? ''));
        if ($deptKey !== '' && $this->hasDepartmentApprover($deptKey)) {
            return self::TIER_DEPARTMENT_MANAGER;
        }

        return $this->hasActiveBranchAdminFor($employee)
            ? self::TIER_BRANCH_ADMIN
            : self::TIER_SUPERADMIN;
    }

    protected function isApproverRole($user): bool
    {
        if (!$user || $user instanceof \App\Models\Client) {
            return false;
        }
        if ($this->access->isSuperAdmin($user) || $this->access->isBranchAdmin($user)) {
            return true;
        }
        $employee = $this->resolveEmployee($user);

        return $employee ? EmployeeDirectoryController::isTeamLeadOrManager($employee) : false;
    }

    protected function canActorView($actorUser, ?object $actorEmp, EmployeeLeaveRequest $leave, object $requester): bool
    {
        if ($this->access->isSuperAdmin($actorUser)) {
            return $leave->approver_tier === self::TIER_SUPERADMIN;
        }

        if ($this->access->isBranchAdmin($actorUser)) {
            return $leave->approver_tier === self::TIER_BRANCH_ADMIN
                && $this->sameBranch($actorUser, $actorEmp, $requester);
        }

        if ($actorEmp && EmployeeDirectoryController::isTeamLeadOrManager($actorEmp)) {
            return $leave->approver_tier === self::TIER_DEPARTMENT_MANAGER
                && $this->sameDepartment($actorEmp, $requester)
                && !EmployeeDirectoryController::isTeamLeadOrManager($requester)
                && !TicketingAccess::isAdmin($requester);
        }

        return false;
    }

    protected function canActorApprove($actorUser, ?object $actorEmp, EmployeeLeaveRequest $leave, object $requester): bool
    {
        return $this->canActorView($actorUser, $actorEmp, $leave, $requester);
    }

    protected function sameDepartment(object $a, object $b): bool
    {
        $deptA = $this->managers->normalize((string) ($a->department ?? ''));
        $deptB = $this->managers->normalize((string) ($b->department ?? ''));

        return $deptA !== '' && $deptA === $deptB;
    }

    protected function sameBranch($actorUser, ?object $actorEmp, object $requester): bool
    {
        $adminBranchId = $this->access->adminBranchId($actorUser);
        $reqBranchId = !empty($requester->branch_id) ? (int) $requester->branch_id : null;
        if ($adminBranchId && $reqBranchId) {
            return $adminBranchId === $reqBranchId;
        }

        $actorBranch = strtolower(trim((string) ($actorUser->branch ?? $actorEmp->branch ?? '')));
        $reqBranch = strtolower(trim((string) ($requester->branch ?? '')));

        return $actorBranch !== '' && $actorBranch === $reqBranch;
    }

    protected function hasDepartmentApprover(string $normalizedDept): bool
    {
        if (($this->managers->managerCounts([$normalizedDept])[$normalizedDept] ?? 0) > 0) {
            return true;
        }

        return DB::table('employees')
            ->where('is_active', true)
            ->whereRaw("LOWER(TRIM(COALESCE(department, ''))) = ?", [$normalizedDept])
            ->whereRaw("LOWER(COALESCE(role, '')) NOT IN ('admin', 'superadmin', 'super admin')")
            ->where(function ($q) {
                $q->whereRaw("LOWER(COALESCE(position_level, '')) = 'lead'")
                  ->orWhereRaw("LOWER(COALESCE(role, '')) LIKE '%team lead%'")
                  ->orWhereRaw("LOWER(COALESCE(role, '')) LIKE '%team_lead%'")
                  ->orWhereRaw("LOWER(COALESCE(technical_role, '')) LIKE '%team lead%'")
                  ->orWhereRaw("LOWER(COALESCE(technical_role, '')) LIKE '%team_lead%'");
            })
            ->exists();
    }

    protected function hasActiveBranchAdminFor(object $employee): bool
    {
        $query = DB::table('employees')
            ->where('is_active', true)
            ->where(function ($q) {
                $q->whereRaw("LOWER(COALESCE(role, '')) IN ('admin', 'branch admin', 'administrator')")
                  ->orWhereRaw("LOWER(COALESCE(position_level, '')) = 'admin'");
            });

        if (!empty($employee->branch_id)) {
            $query->where('branch_id', (int) $employee->branch_id);
        } elseif (!empty($employee->branch)) {
            $query->whereRaw('LOWER(TRIM(COALESCE(branch, ""))) = ?', [strtolower(trim((string) $employee->branch))]);
        }

        return $query->exists();
    }

    protected function resolveEmployee($user): ?object
    {
        if (!$user || $user instanceof \App\Models\Client) {
            return null;
        }

        $columns = ['emp_id', 'first_name', 'last_name', 'email', 'department', 'role', 'position_level', 'technical_role', 'branch', 'branch_id', 'is_active'];

        $empId = $user->emp_id ?? $user->id ?? null;
        if ($empId) {
            $row = DB::table('employees')->where('emp_id', (int) $empId)->first($columns);
            if ($row) {
                return $row;
            }
        }

        $email = strtolower(trim((string) ($user->email ?? '')));
        return $email === ''
            ? null
            : DB::table('employees')->whereRaw('LOWER(email) = ?', [$email])->first($columns);
    }

    protected function openTicketCountsByEmployee(array $empIds): array
    {
        if (empty($empIds)) {
            return [];
        }

        try {
            if (!Schema::hasTable('ticket_assignments') || !Schema::hasTable('tickets') || !Schema::hasTable('ticket_statuses')) {
                return [];
            }

            // Same rule as the handover list, so the count and the list always match.
            return LeaveHandoverService::openAssignmentsQuery($empIds)
                ->selectRaw('ta.employee_ID as emp_id, COUNT(DISTINCT ta.ticket_ID) as total')
                ->groupBy('ta.employee_ID')
                ->pluck('total', 'emp_id')
                ->map(fn ($n) => (int) $n)
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    protected function notifyApproversOnSubmit(object $requester, EmployeeLeaveRequest $leave): void
    {
        $requesterName = trim(($requester->first_name ?? '') . ' ' . ($requester->last_name ?? '')) ?: ($requester->email ?? 'Employee');
        $range = $leave->start_date->format('M d, Y') . ' to ' . $leave->end_date->format('M d, Y');
        $title = "Leave Request: {$requesterName}";
        $message = "{$requesterName} ({$requester->department}) requested {$leave->leave_type} leave from {$range}.";

        $approvers = $this->findApproverRecipients($requester, $leave->approver_tier);
        foreach ($approvers as $approver) {
            if ((int) $approver->emp_id === (int) $requester->emp_id) {
                continue;
            }
            $this->notifications->notifyRecipient(
                (int) $approver->emp_id,
                'employee',
                $title,
                $message,
                null,
                ['type' => 'leave_request', 'leave_request_id' => $leave->id, 'emp_id' => (int) $requester->emp_id],
                'status_update',
                true
            );
        }
    }

    protected function notifyRequesterOnDecision(object $requester, EmployeeLeaveRequest $leave, string $actorName, int $openCount): void
    {
        $range = $leave->start_date->format('M d, Y') . ' to ' . $leave->end_date->format('M d, Y');
        $statusWord = $leave->status === self::STATUS_APPROVED ? 'Approved' : 'Rejected';
        $title = "Leave Request {$statusWord}";
        $message = "Your {$leave->leave_type} leave request ({$range}) was " . strtolower($statusWord) . " by {$actorName}.";
        if ($leave->status === self::STATUS_APPROVED && $openCount > 0) {
            $message .= " You currently have {$openCount} active ticket(s) that may be reassigned while you are away.";
        }

        $this->notifications->notifyRecipient(
            (int) $requester->emp_id,
            'employee',
            $title,
            $message,
            null,
            ['type' => 'leave_decision', 'leave_request_id' => $leave->id, 'status' => $leave->status],
            'status_update',
            true
        );
    }

    protected function findApproverRecipients(object $requester, string $tier)
    {
        if ($tier === self::TIER_DEPARTMENT_MANAGER) {
            $deptName = trim((string) ($requester->department ?? ''));
            if ($deptName !== '') {
                $managers = $this->managers->managersFor((object) ['name' => $deptName]);
                if ($managers->isNotEmpty()) {
                    return $managers;
                }
            }
        }

        if ($tier === self::TIER_BRANCH_ADMIN || $tier === self::TIER_DEPARTMENT_MANAGER) {
            $admins = DB::table('employees')
                ->where('is_active', true)
                ->where(function ($q) {
                    $q->whereRaw("LOWER(COALESCE(role, '')) IN ('admin', 'branch admin', 'administrator')")
                      ->orWhereRaw("LOWER(COALESCE(position_level, '')) = 'admin'");
                })
                ->when(!empty($requester->branch_id), fn ($q) => $q->where('branch_id', (int) $requester->branch_id))
                ->get(['emp_id', 'email', 'first_name', 'last_name']);
            if ($admins->isNotEmpty()) {
                return $admins;
            }
        }

        return DB::table('employees')
            ->where('is_active', true)
            ->whereRaw("LOWER(COALESCE(role, '')) IN ('superadmin', 'super admin', 'system administrator')")
            ->get(['emp_id', 'email', 'first_name', 'last_name']);
    }

    protected function formatLeave(
        EmployeeLeaveRequest $leave,
        ?object $requester = null,
        $requesterUser = null,
        bool $canAct = false,
        int $activeOpenTicketsCount = 0
    ): array {
        $reqName = $requester
            ? trim(($requester->first_name ?? '') . ' ' . ($requester->last_name ?? ''))
            : trim((string) ($requesterUser->name ?? ''));

        return [
            'id' => (int) $leave->id,
            'emp_id' => (int) $leave->emp_id,
            'employee_name' => $reqName !== '' ? $reqName : ($requester->email ?? 'Employee'),
            'employee_email' => $requester->email ?? $requesterUser->email ?? null,
            'department' => $requester->department ?? $requesterUser->department ?? null,
            'branch' => $requester->branch ?? $requesterUser->branch ?? null,
            'employee_role' => $requester->role ?? $requesterUser->role ?? null,
            'leave_type' => $leave->leave_type,
            'start_date' => $leave->start_date->format('Y-m-d'),
            'end_date' => $leave->end_date->format('Y-m-d'),
            'days_count' => $leave->start_date->diffInDays($leave->end_date) + 1,
            'reason' => $leave->reason,
            'status' => $leave->status,
            'approver_tier' => $leave->approver_tier,
            'approver_tier_label' => $this->approverTierLabel($leave->approver_tier),
            'approver_emp_id' => $leave->approver_emp_id,
            'approver_name' => $leave->approver_name,
            'decision_note' => $leave->decision_note,
            'decided_at' => $leave->decided_at ? $leave->decided_at->toISOString() : null,
            'created_at' => $leave->created_at ? $leave->created_at->toISOString() : null,
            'can_act' => $canAct,
            'active_open_tickets_count' => $activeOpenTicketsCount,
            'handover_processed_at' => $leave->handover_processed_at ? $leave->handover_processed_at->toISOString() : null,
        ];
    }

    protected function handovers(): LeaveHandoverService
    {
        return app(LeaveHandoverService::class);
    }

    protected function approverTierLabel(string $tier): string
    {
        return match ($tier) {
            self::TIER_SUPERADMIN => 'Superadmin',
            self::TIER_BRANCH_ADMIN => 'Branch Admin',
            default => 'Department Manager',
        };
    }

    protected function todayInBusinessTz(): string
    {
        return app(ActiveLeaveLookup::class)->today();
    }
}
