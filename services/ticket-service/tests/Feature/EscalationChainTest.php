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
 * Escalation goes CS -> team lead -> branch admin. A department with no team lead escalates straight
 * to the branch admin; a branch with no branch admin falls back to the superadmins.
 */
class EscalationChainTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH = 971;
    private const OTHER_BRANCH = 972;

    protected Employee $teamLead;
    protected Employee $engineer;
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

        // The reconnect above leaves the rollback transaction on the old connection, so rows these
        // tests write are committed to ticketing_system_test. Clear this file's own fixtures first.
        $this->assertSame('ticketing_system_test', DB::connection('mysql')->getDatabaseName());
        $ticketIds = DB::table('tickets')->where('ticket_number', 'like', 'TCK-ESCCHAIN-%')->pluck('ticket_ID');
        DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_assignments')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('notifications')->whereIn('ticket_id', $ticketIds)->delete();
        DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->delete();
        $empIds = DB::table('employees')->where('email', 'like', '%.escchain@example.com')->pluck('emp_id');
        DB::table('ticket_assignments')->whereIn('employee_ID', $empIds)->delete();
        DB::table('employees')->whereIn('emp_id', $empIds)->delete();
        DB::table('branches')->whereIn('id', [self::BRANCH, self::OTHER_BRANCH])->delete();

        foreach ([self::BRANCH, self::OTHER_BRANCH] as $id) {
            DB::table('branches')->insert(['id' => $id, 'slug' => "branch-{$id}", 'name' => "Branch {$id}", 'code' => "B{$id}", 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'color_code' => 'green', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 5], ['status_name' => 'Escalated', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('clients')->updateOrInsert(['id' => 9601], [
            'client_name' => 'Chain Customer', 'email' => 'cust.escchain@example.com', 'contact_number' => '5559601',
            'address' => '9601 Road', 'status' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->teamLead = $this->employee(89601, 'Lea', 'Lead', 'lead', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
        $this->engineer = $this->employee(89602, 'Eli', 'Eng', 'eng', ['role' => 'Engineer', 'department' => 'Service']);
        $this->branchAdmin = $this->employee(89603, 'Bea', 'Admin', 'admin', ['role' => 'admin', 'department' => 'IT', 'position_level' => 'Admin']);

        $this->ticketId = DB::table('tickets')->insertGetId([
            'ticket_number' => 'TCK-ESCCHAIN-001', 'title' => 'Escalated ticket', 'description' => 'Test', 'created_by' => 9601,
            'ticket_type_ID' => 1, 'ticket_status_ID' => 5, 'priority_ID' => 1, 'branch_id' => (string) self::BRANCH,
            'created_at' => now()->subHour(), 'updated_at' => now(),
        ]);
        DB::table('ticket_assignments')->insert([
            'ticket_ID' => $this->ticketId, 'employee_ID' => $this->engineer->emp_id, 'assigned_by' => $this->teamLead->emp_id,
            'assignment_status' => 'accepted', 'assigned_at' => now(), 'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function employee(int $id, string $first, string $last, string $slug, array $attrs, int $branchId = self::BRANCH): Employee
    {
        return Employee::create(array_merge([
            'emp_id' => $id, 'first_name' => $first, 'last_name' => $last, 'email' => "{$slug}.escchain@example.com",
            'is_active' => 1, 'branch_id' => $branchId, 'password_hash' => bcrypt('password'),
        ], $attrs));
    }

    private function ticket(): object
    {
        return DB::table('tickets')->where('ticket_ID', $this->ticketId)->first();
    }

    public function test_cs_escalation_goes_to_the_assignee_department_team_lead(): void
    {
        $step = app(EscalationChain::class)->firstStep($this->ticket());

        $this->assertSame(EscalationChain::LEVEL_TEAM_LEAD, $step['level']);
        $this->assertSame([(int) $this->teamLead->emp_id], $step['ids']);
    }

    public function test_without_a_team_lead_cs_escalation_goes_straight_to_the_branch_admin(): void
    {
        DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->update(['is_active' => 0]);

        $step = app(EscalationChain::class)->firstStep($this->ticket());

        $this->assertSame(EscalationChain::LEVEL_BRANCH_ADMIN, $step['level']);
        $this->assertSame([(int) $this->branchAdmin->emp_id], $step['ids']);
    }

    public function test_a_branch_admin_of_another_branch_is_never_escalated_to(): void
    {
        DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->update(['is_active' => 0]);
        DB::table('employees')->where('emp_id', $this->branchAdmin->emp_id)->update(['branch_id' => self::OTHER_BRANCH]);
        $superadmin = $this->employee(89604, 'Sue', 'Super', 'super', ['role' => 'superadmin', 'is_active' => 0], self::OTHER_BRANCH);

        $ids = app(EscalationChain::class)->branchAdminIds($this->ticket());

        // No branch admin in the ticket's branch: the superadmins receive it, never the other branch's admin.
        $this->assertNotContains((int) $this->branchAdmin->emp_id, $ids);
        $this->assertContains((int) $superadmin->emp_id, $ids);
    }

    public function test_team_lead_escalates_to_the_branch_admin_once(): void
    {
        app(EscalationParticipants::class)->record($this->ticketId, [$this->teamLead->emp_id], 1, 'employee', 'Needs a lead', EscalationChain::LEVEL_TEAM_LEAD);

        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/escalate-to-branch-admin", ['reason' => 'Customer is a key account, needs branch approval.'])
            ->assertOk()
            ->assertJson(['branch_admin_ids' => [(int) $this->branchAdmin->emp_id]]);

        $levels = app(EscalationParticipants::class)->ticketIdsAtLevel([$this->ticketId], EscalationChain::LEVEL_BRANCH_ADMIN);
        $this->assertSame([$this->ticketId], $levels);
        $this->assertTrue(DB::table('notifications')->where('ticket_id', $this->ticketId)->where('recipient_id', $this->branchAdmin->emp_id)->exists());

        $branchAdminEntry = collect(app(EscalationParticipants::class)->managersFor($this->ticketId))->firstWhere('id', (int) $this->branchAdmin->emp_id);
        $this->assertSame(EscalationChain::LEVEL_BRANCH_ADMIN, $branchAdminEntry['level']);

        // A second escalation is refused: it already reached the branch admin.
        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/escalate-to-branch-admin", ['reason' => 'Trying a second time, should not work.'])
            ->assertForbidden();
    }

    public function test_only_the_escalated_team_lead_may_escalate_to_the_branch_admin(): void
    {
        app(EscalationParticipants::class)->record($this->ticketId, [$this->teamLead->emp_id], 1, 'employee', 'Needs a lead', EscalationChain::LEVEL_TEAM_LEAD);
        $otherLead = $this->employee(89605, 'Ira', 'Other', 'otherlead', ['role' => 'IT Manager', 'department' => 'IT', 'position_level' => 'Manager']);

        $this->actingAs($otherLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/escalate-to-branch-admin", ['reason' => 'Not my ticket, should be refused.'])
            ->assertForbidden();

        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/escalate-to-branch-admin", ['reason' => 'short'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['reason']);
    }

    public function test_cs_escalation_straight_to_the_branch_admin_cannot_be_escalated_again(): void
    {
        app(EscalationParticipants::class)->record($this->ticketId, [$this->branchAdmin->emp_id], 1, 'employee', 'No team lead', EscalationChain::LEVEL_BRANCH_ADMIN);

        $this->assertFalse(app(EscalationChain::class)->canEscalateToBranchAdmin($this->ticket(), (int) $this->teamLead->emp_id));
    }

    public function test_preview_lists_every_team_lead_per_department_then_the_branch_admin(): void
    {
        $secondLead = $this->employee(89606, 'Max', 'Second', 'lead2', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
        $itEngineer = $this->employee(89607, 'Ian', 'Tech', 'iteng', ['role' => 'Engineer', 'department' => 'IT']);

        $preview = $this->actingAs($this->teamLead, 'api')
            ->getJson("/api/tickets/{$this->ticketId}/escalation-preview?employee_ids={$this->engineer->emp_id},{$itEngineer->emp_id}")
            ->assertOk()
            ->json();

        $this->assertSame(EscalationChain::LEVEL_TEAM_LEAD, $preview['first_level']);
        $byDept = collect($preview['departments'])->keyBy('department');
        $this->assertEqualsCanonicalizing([(int) $this->teamLead->emp_id, (int) $secondLead->emp_id], array_column($byDept['Service']['team_leads'], 'id'));
        // IT has no team lead in this branch: listed, with nobody at the team lead step.
        $this->assertSame([], $byDept['IT']['team_leads']);
        $this->assertSame([(int) $this->branchAdmin->emp_id], array_column($preview['branch_admins'], 'id'));
        $this->assertFalse($preview['branch_admin_is_superadmin']);
    }

    public function test_preview_without_team_leads_starts_at_the_branch_admin(): void
    {
        DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->update(['is_active' => 0]);

        // No employee_ids: the ticket's current assignee (the Service engineer) is used.
        $preview = $this->actingAs($this->engineer, 'api')
            ->getJson("/api/tickets/{$this->ticketId}/escalation-preview")
            ->assertOk()
            ->json();

        $this->assertSame(EscalationChain::LEVEL_BRANCH_ADMIN, $preview['first_level']);
        $this->assertSame([], $preview['departments'][0]['team_leads']);
        $this->assertSame([(int) $this->branchAdmin->emp_id], array_column($preview['branch_admins'], 'id'));
    }

    public function test_preview_by_department_lists_team_leads_when_ticket_is_unassigned(): void
    {
        DB::table('tickets')->where('ticket_ID', $this->ticketId)->update(['assigned_to' => null]);
        DB::table('ticket_assignments')->where('ticket_ID', $this->ticketId)->delete();

        $preview = $this->actingAs($this->engineer, 'api')
            ->getJson("/api/tickets/{$this->ticketId}/escalation-preview?department=Service")
            ->assertOk()
            ->json();

        $this->assertSame(EscalationChain::LEVEL_TEAM_LEAD, $preview['first_level']);
        $this->assertSame('Service', $preview['departments'][0]['department']);
        $this->assertSame([(int) $this->teamLead->emp_id], array_column($preview['departments'][0]['team_leads'], 'id'));
        $this->assertSame([(int) $this->branchAdmin->emp_id], array_column($preview['branch_admins'], 'id'));
    }

    public function test_team_lead_ticket_list_offers_escalation_until_it_reaches_the_branch_admin(): void
    {
        app(EscalationParticipants::class)->record($this->ticketId, [$this->teamLead->emp_id], 1, 'employee', 'Needs a lead', EscalationChain::LEVEL_TEAM_LEAD);

        $row = fn () => collect(
            app(ManagerDashboardService::class)->ticketsForManager(DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->first())['tickets']
        )->firstWhere('ticket_ID', $this->ticketId);

        $this->assertTrue($row()['can_escalate_to_branch_admin']);
        $this->assertFalse($row()['escalated_to_branch_admin']);

        app(EscalationParticipants::class)->record($this->ticketId, [$this->branchAdmin->emp_id], $this->teamLead->emp_id, 'employee', 'Up', EscalationChain::LEVEL_BRANCH_ADMIN);

        $this->assertFalse($row()['can_escalate_to_branch_admin']);
        $this->assertTrue($row()['escalated_to_branch_admin']);
    }
}
