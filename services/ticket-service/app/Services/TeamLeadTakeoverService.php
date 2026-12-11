<?php

namespace App\Services;

use App\Exceptions\InvalidTicketTransitionException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * A team lead takes over a ticket that was escalated to them and works it themself.
 *
 * The team lead's own department assignees are released (they are notified), assignees from other
 * departments stay on the ticket, and the team lead becomes the accepted assignee. The ticket moves
 * from Escalated to In Progress (employee owned), which also ends the escalation countdown. The
 * resolution SLA keeps running; the ticket then ends like any engineer's: proof that CS evaluates.
 */
class TeamLeadTakeoverService
{
    public const ACTION = 'team_lead_take_over';

    public function __construct(
        protected EscalationChain $chain,
        protected TicketStateMachine $stateMachine,
        protected TicketNotificationService $notifications,
        protected TicketCacheService $cache,
    ) {}

    /**
     * Whether this team lead may take the ticket over: it is Escalated, the escalation is theirs
     * (named on it, or they manage the department working it) and the branch admin does not hold it.
     */
    public function canTakeOver(object $ticket, int $empId): bool
    {
        return (int) ($ticket->ticket_status_ID ?? 0) === TicketStateMachine::STATUS_ID_ESCALATED
            && $this->chain->canEscalateToBranchAdmin($ticket, $empId);
    }

    /**
     * @return array{status: int, data: array}
     */
    public function takeOver(int $ticketId, object $actor): array
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        if (!$ticket) {
            return ['status' => 404, 'data' => ['message' => 'Ticket not found.']];
        }

        $leadId = (int) ($actor->emp_id ?? 0);
        if (!$this->canTakeOver($ticket, $leadId)) {
            return ['status' => 403, 'data' => [
                'message' => 'Only the team lead this escalated ticket went to can take it over, while the branch admin does not hold it.',
                'code' => 'CANNOT_TAKE_OVER',
            ]];
        }

        $leadDepartment = strtolower(trim((string) DB::table('employees')->where('emp_id', $leadId)->value('department')));
        $periods = app(AssignmentPeriodRecorder::class);

        try {
            $released = DB::transaction(function () use ($ticket, $ticketId, $leadId, $leadDepartment, $actor, $periods) {
                // Refuse before touching any assignment when the matrix forbids Escalated -> In Progress.
                $this->stateMachine->validateTransition(
                    $ticket,
                    $this->stateMachine->resolveState($ticket),
                    TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE
                );

                // Closed department routing rows are history and stay untouched.
                $released = DB::table('ticket_assignments as ta')
                    ->join('employees as e', 'e.emp_id', '=', 'ta.employee_ID')
                    ->where('ta.ticket_ID', $ticketId)
                    ->where('ta.assignment_status', '!=', 'department_closed')
                    ->where('ta.employee_ID', '!=', $leadId)
                    ->whereRaw('LOWER(TRIM(e.department)) = ?', [$leadDepartment])
                    ->pluck('ta.employee_ID')
                    ->map(fn ($id) => (int) $id)
                    ->unique()
                    ->values()
                    ->all();

                if (!empty($released)) {
                    DB::table('ticket_assignments')
                        ->where('ticket_ID', $ticketId)
                        ->whereIn('employee_ID', $released)
                        ->where('assignment_status', '!=', 'department_closed')
                        ->delete();
                    $periods->release($ticketId, AssignmentPeriodRecorder::REASON_REASSIGNED, $released);
                }

                $existing = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('employee_ID', $leadId)
                    ->where('assignment_status', '!=', 'department_closed')
                    ->first();
                if ($existing) {
                    DB::table('ticket_assignments')->where('assignment_ID', $existing->assignment_ID)->update([
                        'assignment_status' => 'accepted',
                        'accepted_at' => now(),
                        'updated_at' => now(),
                    ]);
                } else {
                    DB::table('ticket_assignments')->insert([
                        'ticket_ID' => $ticketId,
                        'employee_ID' => $leadId,
                        'assigned_by' => $leadId,
                        'assignment_status' => 'accepted',
                        'assigned_at' => now(),
                        'accepted_at' => now(),
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                }

                $update = ['updated_at' => now()];
                if (empty($ticket->assigned_to) || in_array((int) $ticket->assigned_to, $released, true)) {
                    $update['assigned_to'] = $leadId;
                }
                DB::table('tickets')->where('ticket_ID', $ticketId)->update($update);

                $periods->open($ticketId, $leadId, $leadId);
                $periods->accept($ticketId, $leadId);

                // Leaving Escalated also ends the escalation countdown (the state machine tells it).
                $result = $this->stateMachine->applyTransition(
                    $ticketId,
                    TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE,
                    ['reason' => 'Team lead took over the escalated ticket.'],
                    $actor
                );
                if ((int) ($result['status'] ?? 500) >= 300) {
                    throw new \RuntimeException(json_encode($result['data'] ?? []));
                }

                $leadName = trim(($actor->first_name ?? '') . ' ' . ($actor->last_name ?? '')) ?: 'The team lead';
                DB::table('ticket_audit_logs')->insert([
                    'ticket_ID' => $ticketId,
                    'action_type' => self::ACTION,
                    'event_type' => 'assignment',
                    'action_by_ID' => $leadId,
                    'actor_type' => 'employee',
                    'details' => json_encode([
                        'team_lead_id' => $leadId,
                        'team_lead_name' => $leadName,
                        'released_employee_ids' => $released,
                        'description' => "{$leadName} (Team Lead) took over the escalated ticket.",
                    ]),
                    'is_system' => 0,
                    'is_internal' => 1,
                    'created_at' => now(),
                ]);

                return $released;
            });
        } catch (InvalidTicketTransitionException $e) {
            return ['status' => 422, 'data' => ['message' => $e->getMessage(), 'code' => 'INVALID_TICKET_TRANSITION']];
        }

        $ref = TicketNumberGeneratorService::refFor($ticketId, $ticket->ticket_number ?? null);
        foreach ($released as $employeeId) {
            try {
                $this->notifications->notifyRecipient(
                    $employeeId,
                    'employee',
                    'Ticket Taken Over',
                    "Your team lead took over Ticket {$ref}: \"{$ticket->title}\". You are no longer assigned to it.",
                    $ticketId,
                    ['ticket_id' => $ticketId, 'ticket_ref' => $ref, 'type' => 'ticket_unassigned']
                );
            } catch (\Throwable $e) {
                Log::warning("Failed to notify employee {$employeeId} about the take over of ticket #{$ticketId}: " . $e->getMessage());
            }
        }

        // Clear before broadcasting: clients refetch as soon as the event arrives.
        $this->cache->clearTicketCaches();

        try {
            $this->notifications->broadcastTicketChange('assigned', $ticketId, [
                'ticket_id' => $ticketId,
                'status' => 'In Progress',
                'assigned_to' => $leadId,
                'removed_employee_ids' => $released,
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to broadcast the take over of ticket #{$ticketId}: " . $e->getMessage());
        }

        return ['status' => 200, 'data' => [
            'message' => 'You took over this ticket. It is now In Progress under your name.',
            'released_employee_ids' => $released,
        ]];
    }
}
