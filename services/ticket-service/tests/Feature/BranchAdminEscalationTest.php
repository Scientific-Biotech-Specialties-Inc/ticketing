<?php

namespace Tests\Feature;

use App\Models\Employee;
use App\Services\EscalationChain;
use App\Services\EscalationParticipants;
use App\Services\ManagerDashboardService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * The branch admin is the last escalation level: they see their own branch's escalations and send
 * the ones they hold back down to the team lead or to CS.
 */
class BranchAdminEscalationTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH = 981;
    private const OTHER_BRANCH = 982;

    protected Employee $cs;
    protected Employee $teamLead;
    protected Employee $engineer;
    protected Employee $branchAdmin;
    protected Employee $otherAdmin;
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

        // The reconnect leaves the rollback transaction on the old connection, so rows these tests
        // write are committed to ticketing_system_test. Clear this file's own fixtures first.
        $this->assertSame('ticketing_system_test', DB::connection('mysql')->getDatabaseName());
        $ticketIds = DB::table('tickets')->where('ticket_number', 'like', 'TCK-BAESC-%')->pluck('ticket_ID');
        DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_assignments')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('notifications')->whereIn('ticket_id', $ticketIds)->delete();
        DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->delete();
        $empIds = DB::table('employees')->where('email', 'like', '%.baesc@example.com')->pluck('emp_id');
        DB::table('ticket_assignments')->whereIn('employee_ID', $empIds)->delete();
        DB::table('employees')->whereIn('emp_id', $empIds)->delete();
        DB::table('branches')->whereIn('id', [self::BRANCH, self::OTHER_BRANCH])->delete();

        foreach ([self::BRANCH, self::OTHER_BRANCH] as $id) {
            DB::table('branches')->insert(['id' => $id, 'slug' => "branch-{$id}", 'name' => "Branch {$id}", 'code' => "A{$id}", 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'color_code' => 'green', 'created_at' => now(), 'updated_at' => now()]);
        foreach ([2 => 'In Progress', 5 => 'Escalated'] as $id => $name) {
            DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => $id], ['status_name' => $name, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('clients')->updateOrInsert(['id' => 9801], [
            'client_name' => 'Admin Customer', 'email' => 'cust.baesc@example.com', 'contact_number' => '5559801',
            'address' => '9801 Road', 'status' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->cs = $this->employee(89801, 'Cas', 'Service', 'cs', ['role' => 'cs', 'department' => 'Customer Service']);
        $this->teamLead = $this->employee(89802, 'Lea', 'Lead', 'lead', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
        $this->engineer = $this->employee(89803, 'Eli', 'Eng', 'eng', ['role' => 'Engineer', 'department' => 'Service']);
        $this->branchAdmin = $this->employee(89804, 'Bea', 'Admin', 'admin', ['role' => 'admin', 'department' => 'IT', 'position_level' => 'Admin']);
        $this->otherAdmin = $this->employee(89805, 'Oto', 'Admin', 'otheradmin', ['role' => 'admin', 'department' => 'IT', 'position_level' => 'Admin'], self::OTHER_BRANCH);

        $this->ticketId = $this->escalatedToBranchAdmin('TCK-BAESC-001');
    }

    private function employee(int $id, string $first, string $last, string $slug, array $attrs, int $branchId = self::BRANCH): Employee
    {
        return Employee::create(array_merge([
            'emp_id' => $id, 'first_name' => $first, 'last_name' => $last, 'email' => "{$slug}.baesc@example.com",
            'is_active' => 1, 'is_ticketing_employee' => 1, 'branch_id' => $branchId, 'password_hash' => bcrypt('password'),
        ], $attrs));
    }

    /** A ticket CS escalated to the team lead, who passed it on to the branch admin. */
    private function escalatedToBranchAdmin(string $number, int $branchId = self::BRANCH): int
    {
        $id = DB::table('tickets')->insertGetId([
            'ticket_number' => $number, 'title' => 'Printer down', 'description' => 'Test', 'created_by' => 9801,
            'ticket_type_ID' => 1, 'ticket_status_ID' => 5, 'priority_ID' => 1, 'branch_id' => (string) $branchId,
            'assigned_to' => $this->engineer->emp_id, 'created_at' => now()->subHour(), 'updated_at' => now(),
        ]);
        DB::table('ticket_assignments')->insert([
            'ticket_ID' => $id, 'employee_ID' => $this->engineer->emp_id, 'assigned_by' => $this->cs->emp_id,
            'assignment_status' => 'accepted', 'assigned_at' => now(), 'created_at' => now(), 'updated_at' => now(),
        ]);
        $participants = app(EscalationParticipants::class);
        $participants->record($id, [$this->teamLead->emp_id], $this->cs->emp_id, 'employee', 'Customer waited too long', EscalationChain::LEVEL_TEAM_LEAD);
        $admin = $branchId === self::BRANCH ? $this->branchAdmin : $this->otherAdmin;
        $participants->record($id, [$admin->emp_id], $this->teamLead->emp_id, 'employee', 'Needs branch approval', EscalationChain::LEVEL_BRANCH_ADMIN);

        return $id;
    }

    private function queue(Employee $as, string $tab = 'open'): array
    {
        return $this->actingAs($as, 'api')->getJson("/api/admin/escalations?tab={$tab}")->assertOk()->json();
    }

    private function row(array $queue, int $ticketId): ?array
    {
        return collect($queue['tickets'])->firstWhere('ticket_ID', $ticketId);
    }

    public function test_the_branch_admin_sees_the_escalations_of_their_own_branch_only(): void
    {
        $otherTicket = $this->escalatedToBranchAdmin('TCK-BAESC-002', self::OTHER_BRANCH);

        $queue = $this->queue($this->branchAdmin);
        $row = $this->row($queue, $this->ticketId);
        $this->assertNotNull($row);
        $this->assertNull($this->row($queue, $otherTicket));
        $this->assertSame(1, $queue['open_count']);
        $this->assertSame('Lea Lead', $row['escalated_by']);
        $this->assertFalse($row['escalated_automatically']);
        $this->assertSame('Needs branch approval', $row['escalation_reason']);
        $this->assertSame([['id' => (int) $this->teamLead->emp_id, 'name' => 'Lea Lead']], $row['team_leads']);
        $this->assertSame((int) $this->cs->emp_id, $row['escalated_by_cs']['id']);
        $this->assertSame(['Service'], $row['departments']);
        $this->assertTrue($row['can_return_to_team_lead']);
        $this->assertTrue($row['can_return_to_cs']);

        $this->assertNull($this->row($this->queue($this->otherAdmin), $this->ticketId));
        $this->assertNotNull($this->row($this->queue($this->otherAdmin), $otherTicket));
    }

    public function test_only_branch_admins_open_the_queue(): void
    {
        $this->actingAs($this->teamLead, 'api')->getJson('/api/admin/escalations')->assertForbidden();
        $this->actingAs($this->branchAdmin, 'api')->getJson('/api/admin/escalations?tab=bogus')->assertStatus(422);
    }

    public function test_returning_to_the_team_lead_keeps_it_escalated_with_them(): void
    {
        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'team_lead', 'note' => 'Please handle this within your team first.'])
            ->assertOk()
            ->assertJson(['target' => 'team_lead', 'notified_ids' => [(int) $this->teamLead->emp_id]]);

        $this->assertSame(5, (int) DB::table('tickets')->where('ticket_ID', $this->ticketId)->value('ticket_status_ID'));
        $this->assertTrue(DB::table('notifications')->where('ticket_id', $this->ticketId)->where('recipient_id', $this->teamLead->emp_id)->exists());

        // Off the admin's open list, on the handled list with the return.
        $this->assertNull($this->row($this->queue($this->branchAdmin), $this->ticketId));
        $handled = $this->row($this->queue($this->branchAdmin, 'handled'), $this->ticketId);
        $this->assertSame('team_lead', $handled['returned']['target']);
        $this->assertSame(['Lea Lead'], $handled['returned']['to']);
        $this->assertFalse($handled['can_act']);

        // The team lead holds it again: no "With Branch Admin" badge, and it may go up a second time.
        $listRow = fn () => collect(
            app(ManagerDashboardService::class)->ticketsForManager(DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->first())['tickets']
        )->firstWhere('ticket_ID', $this->ticketId);
        $this->assertFalse($listRow()['escalated_to_branch_admin']);
        $this->assertTrue($listRow()['can_escalate_to_branch_admin']);

        // Sending it back again is refused: the admin no longer holds it.
        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'cs', 'note' => 'Trying again, should be refused.'])
            ->assertStatus(409);

        // The second escalation puts it back on the admin's open list.
        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/escalate-to-branch-admin", ['reason' => 'Tried within the team, still needs branch approval.'])
            ->assertOk();
        $this->assertNotNull($this->row($this->queue($this->branchAdmin), $this->ticketId));
        $this->assertTrue($listRow()['escalated_to_branch_admin']);
        $this->assertFalse($listRow()['can_escalate_to_branch_admin']);
    }

    public function test_returning_to_cs_moves_it_out_of_escalated(): void
    {
        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'cs', 'note' => 'Customer needs a call back from CS first.'])
            ->assertOk()
            ->assertJson(['target' => 'cs', 'notified_ids' => [(int) $this->cs->emp_id]]);

        $ticket = DB::table('tickets')->where('ticket_ID', $this->ticketId)->first();
        $this->assertSame(2, (int) $ticket->ticket_status_ID);
        $this->assertSame('cs', $ticket->in_progress_owner);
        $this->assertTrue(DB::table('notifications')->where('ticket_id', $this->ticketId)->where('recipient_id', $this->cs->emp_id)->exists());

        $entry = DB::table('ticket_audit_logs')->where('ticket_ID', $this->ticketId)->where('action_type', EscalationParticipants::RETURN_EVENT)->first();
        $this->assertNotNull($entry);
        $this->assertStringContainsString('returned the ticket to Customer Service', json_decode($entry->details, true)['message']);

        // The person it returned to never becomes an escalation manager.
        $this->assertNotContains((int) $this->cs->emp_id, app(EscalationParticipants::class)->managerIds($this->ticketId));
    }

    public function test_return_is_refused_outside_the_branch_without_a_lead_or_with_a_bad_request(): void
    {
        $this->actingAs($this->otherAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'cs', 'note' => 'Not my branch, should be refused.'])
            ->assertForbidden();
        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'cs', 'note' => 'Not a branch admin, should be refused.'])
            ->assertForbidden();
        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'superadmin', 'note' => 'short'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['target', 'note']);

        DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->update(['is_active' => 0]);
        $this->assertFalse($this->row($this->queue($this->branchAdmin), $this->ticketId)['can_return_to_team_lead']);
        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/admin/return", ['target' => 'team_lead', 'note' => 'Please handle this within your team first.'])
            ->assertStatus(422)
            ->assertJson(['code' => 'NO_TEAM_LEAD']);
    }

    public function test_the_branch_admin_can_add_a_note_and_resolve_an_escalation_they_hold(): void
    {
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 3], ['status_name' => 'Resolved', 'created_at' => now(), 'updated_at' => now()]);

        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/internal-notes", ['content' => 'Approved a replacement unit for this customer.', 'note' => 'Approved a replacement unit for this customer.'])
            ->assertSuccessful();

        $this->actingAs($this->branchAdmin, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/resolve")
            ->assertSuccessful();
        $this->assertSame(3, (int) DB::table('tickets')->where('ticket_ID', $this->ticketId)->value('ticket_status_ID'));

        // Resolved: no longer open with the admin, listed as handled.
        $this->assertNull($this->row($this->queue($this->branchAdmin), $this->ticketId));
        $this->assertNotNull($this->row($this->queue($this->branchAdmin, 'handled'), $this->ticketId));
    }
}
