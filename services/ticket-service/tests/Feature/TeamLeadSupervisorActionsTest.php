<?php

namespace Tests\Feature;

use App\Models\Employee;
use App\Services\EscalationChain;
use App\Services\EscalationParticipants;
use App\Services\ManagerDashboardService;
use App\Services\TicketService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * A team lead supervises tickets escalated to them (or breaching in their department): they may
 * close, hold and resume them, and take an escalated ticket over. Other staff who are not Customer
 * Service may not close or cancel customer tickets.
 */
class TeamLeadSupervisorActionsTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH = 981;

    protected Employee $teamLead;
    protected Employee $engineer;
    protected Employee $itEngineer;
    protected Employee $branchAdmin;
    protected int $ticketId;

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'mysql']);
        config(['database.connections.mysql.database' => 'ticketing_system_test']);
        DB::purge('mysql');
        DB::reconnect('mysql');
        Cache::flush();
        Http::fake(['*' => Http::response([], 404)]);

        // As in EscalationChainTest, the reconnect commits rows to ticketing_system_test, so this
        // file clears its own fixtures first.
        $this->assertSame('ticketing_system_test', DB::connection('mysql')->getDatabaseName());
        $ticketIds = DB::table('tickets')->where('ticket_number', 'like', 'TCK-TLSUP-%')->pluck('ticket_ID');
        DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_assignment_periods')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_assignments')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('notifications')->whereIn('ticket_id', $ticketIds)->delete();
        DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->delete();
        $empIds = DB::table('employees')->where('email', 'like', '%.tlsup@example.com')->pluck('emp_id');
        DB::table('ticket_assignments')->whereIn('employee_ID', $empIds)->delete();
        DB::table('employees')->whereIn('emp_id', $empIds)->delete();
        DB::table('branches')->where('id', self::BRANCH)->delete();

        DB::table('branches')->insert(['id' => self::BRANCH, 'slug' => 'branch-' . self::BRANCH, 'name' => 'Branch ' . self::BRANCH, 'code' => 'B' . self::BRANCH, 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'color_code' => 'green', 'created_at' => now(), 'updated_at' => now()]);
        foreach ([2 => 'In Progress', 4 => 'Closed', 5 => 'Escalated', 9 => 'Discarded', 11 => 'On Hold'] as $id => $name) {
            DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => $id], ['status_name' => $name, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('clients')->updateOrInsert(['id' => 9801], [
            'client_name' => 'Supervisor Customer', 'email' => 'cust.tlsup@example.com', 'contact_number' => '5559801',
            'address' => '9801 Road', 'status' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->teamLead = $this->employee(89801, 'Tia', 'Lead', 'lead', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
        $this->engineer = $this->employee(89802, 'Sam', 'Eng', 'eng', ['role' => 'Engineer', 'department' => 'Service']);
        $this->itEngineer = $this->employee(89803, 'Ivy', 'Tech', 'it', ['role' => 'Engineer', 'department' => 'IT']);
        $this->branchAdmin = $this->employee(89804, 'Ben', 'Admin', 'admin', ['role' => 'admin', 'department' => 'IT', 'position_level' => 'Admin']);

        $this->ticketId = DB::table('tickets')->insertGetId([
            'ticket_number' => 'TCK-TLSUP-001', 'title' => 'Escalated ticket', 'description' => 'Test', 'created_by' => 9801,
            'ticket_type_ID' => 1, 'ticket_status_ID' => 5, 'priority_ID' => 1, 'branch_id' => (string) self::BRANCH,
            'is_internal' => 0, 'assigned_to' => $this->engineer->emp_id,
            'created_at' => now()->subHour(), 'updated_at' => now(),
        ]);
        foreach ([$this->engineer, $this->itEngineer] as $assignee) {
            DB::table('ticket_assignments')->insert([
                'ticket_ID' => $this->ticketId, 'employee_ID' => $assignee->emp_id, 'assigned_by' => 1,
                'assignment_status' => 'accepted', 'assigned_at' => now(), 'created_at' => now(), 'updated_at' => now(),
            ]);
        }
    }

    private function employee(int $id, string $first, string $last, string $slug, array $attrs): Employee
    {
        return Employee::create(array_merge([
            'emp_id' => $id, 'first_name' => $first, 'last_name' => $last, 'email' => "{$slug}.tlsup@example.com",
            'is_active' => 1, 'is_ticketing_employee' => 1, 'branch_id' => self::BRANCH, 'password_hash' => bcrypt('password'),
        ], $attrs));
    }

    private function escalateToTeamLead(): void
    {
        app(EscalationParticipants::class)->record($this->ticketId, [$this->teamLead->emp_id], 1, 'employee', 'Needs a lead', EscalationChain::LEVEL_TEAM_LEAD);
    }

    private function ticket(): object
    {
        return DB::table('tickets')->where('ticket_ID', $this->ticketId)->first();
    }

    private function listRow(): array
    {
        return collect(
            app(ManagerDashboardService::class)->ticketsForManager(DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->first())['tickets']
        )->firstWhere('ticket_ID', $this->ticketId);
    }

    public function test_team_lead_supervises_and_closes_a_ticket_escalated_to_them(): void
    {
        $this->escalateToTeamLead();

        $row = $this->listRow();
        $this->assertTrue($row['is_supervised']);
        $this->assertTrue($row['can_close']);
        $this->assertTrue($row['can_take_over']);
        // The default matrix never holds an Escalated ticket.
        $this->assertFalse($row['can_hold']);

        $result = app(TicketService::class)->closeTicket($this->ticketId, $this->teamLead, 'Customer confirmed it works after the reset.');

        $this->assertSame(200, $result['status'], json_encode($result['data']));
        $this->assertSame(4, (int) $this->ticket()->ticket_status_ID);
    }

    public function test_team_lead_cannot_close_a_ticket_they_do_not_supervise(): void
    {
        // In Progress, not escalated and not breaching: it stays with CS and the assignee.
        DB::table('tickets')->where('ticket_ID', $this->ticketId)->update([
            'ticket_status_ID' => 2, 'in_progress_owner' => 'employee', 'resolution_due_at' => now()->addDay(),
        ]);

        $this->assertFalse($this->listRow()['can_close']);
        $result = app(TicketService::class)->closeTicket($this->ticketId, $this->teamLead, 'Should be refused.');

        $this->assertSame(403, $result['status']);
        $this->assertSame(2, (int) $this->ticket()->ticket_status_ID);
    }

    public function test_an_engineer_cannot_close_or_cancel_a_customer_ticket(): void
    {
        $this->escalateToTeamLead();

        $close = app(TicketService::class)->closeTicket($this->ticketId, $this->engineer, 'Not mine to close.');
        $cancel = app(TicketService::class)->cancelTicket($this->ticketId, $this->engineer, 'Not mine to cancel.');
        $discard = app(TicketService::class)->destroyTicket($this->ticketId, $this->engineer, 'Not mine to cancel.');

        $this->assertSame(403, $close['status']);
        $this->assertSame(403, $cancel['status']);
        $this->assertSame(403, $discard['status']);
        $this->assertSame(5, (int) $this->ticket()->ticket_status_ID);
    }

    public function test_team_lead_takes_over_an_escalated_ticket(): void
    {
        $this->escalateToTeamLead();

        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/take-over")
            ->assertOk()
            ->assertJson(['released_employee_ids' => [(int) $this->engineer->emp_id]]);

        $ticket = $this->ticket();
        $this->assertSame(TicketStateMachine::STATUS_ID_IN_PROGRESS, (int) $ticket->ticket_status_ID);
        $this->assertSame(TicketStateMachine::OWNER_EMPLOYEE, $ticket->in_progress_owner);
        $this->assertSame((int) $this->teamLead->emp_id, (int) $ticket->assigned_to);

        $assignments = DB::table('ticket_assignments')->where('ticket_ID', $this->ticketId)->pluck('assignment_status', 'employee_ID');
        // The Service engineer is released, the IT engineer stays, the team lead is the accepted assignee.
        $this->assertFalse($assignments->has($this->engineer->emp_id));
        $this->assertSame('accepted', $assignments[$this->itEngineer->emp_id] ?? null);
        $this->assertSame('accepted', $assignments[$this->teamLead->emp_id] ?? null);
        $this->assertTrue(DB::table('ticket_audit_logs')->where('ticket_ID', $this->ticketId)->where('action_type', 'team_lead_take_over')->exists());

        // Now they work it themself: it shows as theirs, ends with proof, and is no longer supervised.
        $row = $this->listRow();
        $this->assertTrue($row['assigned_to_me']);
        $this->assertFalse($row['can_close']);
        $this->assertTrue($row['can_escalate_to_branch_admin']);
    }

    public function test_take_over_is_refused_when_the_ticket_was_not_escalated_to_the_team_lead(): void
    {
        DB::table('tickets')->where('ticket_ID', $this->ticketId)->update(['ticket_status_ID' => 2, 'in_progress_owner' => 'employee']);

        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/take-over")
            ->assertForbidden();
        $this->assertSame(2, (int) $this->ticket()->ticket_status_ID);
    }

    public function test_team_lead_who_held_a_ticket_can_resume_it(): void
    {
        DB::table('tickets')->where('ticket_ID', $this->ticketId)->update([
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_ON_HOLD,
            'held_from_status_ID' => TicketStateMachine::STATUS_ID_IN_PROGRESS,
            'in_progress_owner' => null,
        ]);
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $this->ticketId, 'action_type' => 'hold', 'event_type' => 'hold',
            'action_by_ID' => $this->teamLead->emp_id, 'actor_type' => 'employee',
            'details' => json_encode(['reason' => 'Waiting for parts']), 'is_system' => 0, 'is_internal' => 1,
            'created_at' => now(),
        ]);

        $this->assertTrue($this->listRow()['can_resume']);

        $result = app(TicketService::class)->resumeTicket($this->ticketId, $this->teamLead);

        $this->assertSame(200, $result['status'], json_encode($result['data']));
        $this->assertSame(TicketStateMachine::STATUS_ID_IN_PROGRESS, (int) $this->ticket()->ticket_status_ID);
    }

    public function test_once_the_branch_admin_holds_it_the_team_lead_no_longer_supervises_it(): void
    {
        $this->escalateToTeamLead();
        app(EscalationParticipants::class)->record($this->ticketId, [$this->branchAdmin->emp_id], $this->teamLead->emp_id, 'employee', 'Up', EscalationChain::LEVEL_BRANCH_ADMIN);

        $row = $this->listRow();
        $this->assertFalse($row['can_close']);
        $this->assertFalse($row['can_take_over']);
        $this->assertSame(403, app(TicketService::class)->closeTicket($this->ticketId, $this->teamLead, 'Branch admin holds it.')['status']);
    }
}
