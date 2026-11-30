<?php

namespace Tests\Feature;

use App\Events\BranchPriorityChanged;
use App\Events\BranchSlaPolicyChanged;
use App\Models\Employee;
use App\Services\SLAService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Tests\TestCase;

class PrioritySlaSyncTest extends TestCase
{
    use DatabaseTransactions;

    protected Employee $superAdmin;
    protected Employee $regularEmployee;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seedBranch('luzon', 'Luzon Regional Center', 'LUZ');
        $this->seedBranch('main', 'Main Branch', 'MAIN');

        DB::table('ticket_priorities')->updateOrInsert(
            ['priority_ID' => 3],
            [
                'priority_name' => 'High',
                'color_code' => 'bg-orange-100 text-orange-700',
                'response_time_limit' => 30,
                'resolution_time_limit' => 480,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );
        DB::table('ticket_priorities')->updateOrInsert(
            ['priority_ID' => 4],
            [
                'priority_name' => 'Critical',
                'color_code' => 'bg-red-100 text-red-700',
                'response_time_limit' => 15,
                'resolution_time_limit' => 240,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );

        $this->superAdmin = Employee::where('role', 'superadmin')->first()
            ?? Employee::create([
                'emp_id' => 99971,
                'first_name' => 'Super',
                'last_name' => 'Admin',
                'email' => 'superadmin_psla@example.com',
                'role' => 'superadmin',
                'department' => 'Executive',
                'is_active' => true,
                'password_hash' => 'secret',
            ]);

        $this->regularEmployee = Employee::where('role', '!=', 'superadmin')->first()
            ?? Employee::create([
                'emp_id' => 99972,
                'first_name' => 'Regular',
                'last_name' => 'Staff',
                'email' => 'staff_psla@example.com',
                'role' => 'service',
                'department' => 'Service',
                'is_active' => true,
                'password_hash' => 'secret',
            ]);

        DB::table('branch_priority_overrides')->delete();
        DB::table('branch_sla_policies')->delete();
    }

    public function test_non_superadmin_is_forbidden_from_priority_slas(): void
    {
        $this->actingAs($this->regularEmployee, 'api')
            ->getJson('/api/superadmin/priority-slas')
            ->assertStatus(403);

        $this->actingAs($this->regularEmployee, 'api')
            ->putJson('/api/superadmin/priority-slas/3', [
                'response_time_limit' => 20,
                'resolution_time_limit' => 300,
            ])
            ->assertStatus(403);
    }

    public function test_updating_priority_sla_reflects_in_branch_priorities_branch_categories_and_tickets(): void
    {
        // Create an override for High in luzon, while main remains inherited.
        $this->actingAs($this->superAdmin, 'api')
            ->postJson('/api/superadmin/branches/luzon/priorities', [
                'base_priority_id' => 3,
                'name' => 'High',
                'color' => 'bg-orange-100 text-orange-700',
                'response_time_limit' => 10,
                'resolution_time_limit' => 120,
            ])
            ->assertStatus(201);

        // Priority SLAs listing reports the active branch override on High.
        $initial = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/superadmin/priority-slas')
            ->assertOk()
            ->json('priorities');
        $highRow = collect($initial)->firstWhere('id', 3);
        $this->assertSame(1, $highRow['branchOverrideCount']);
        $this->assertSame('luzon', $highRow['overriddenBranches'][0]['id']);

        // Update system-wide Priority SLA for High: 30/480 -> 45/360.
        Event::fake([BranchPriorityChanged::class, BranchSlaPolicyChanged::class]);
        $this->actingAs($this->superAdmin, 'api')
            ->putJson('/api/superadmin/priority-slas', [
                'priorities' => [
                    ['id' => 3, 'response_time_limit' => 45, 'resolution_time_limit' => 360],
                ],
            ])
            ->assertOk();
        Event::assertDispatched(BranchPriorityChanged::class);
        Event::assertDispatched(BranchSlaPolicyChanged::class);

        // 1. Inherited branch (main) reflects the new 45/360 limits and systemDefault.
        $mainBranch = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/superadmin/branches/main/priorities')
            ->assertOk()
            ->json('priorities');
        $mainHigh = collect($mainBranch)->firstWhere('basePriorityId', 3);
        $this->assertTrue($mainHigh['isInherited']);
        $this->assertSame(45, $mainHigh['responseTimeLimit']);
        $this->assertSame(360, $mainHigh['resolutionTimeLimit']);
        $this->assertSame(45, $mainHigh['systemDefault']['responseTimeLimit']);
        $this->assertSame(360, $mainHigh['systemDefault']['resolutionTimeLimit']);

        // 2. Overridden branch (luzon) keeps its 10/120 override, but updates systemDefault reference.
        $luzonBranch = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/superadmin/branches/luzon/priorities')
            ->assertOk()
            ->json('priorities');
        $luzonHigh = collect($luzonBranch)->firstWhere('basePriorityId', 3);
        $this->assertFalse($luzonHigh['isInherited']);
        $this->assertSame(10, $luzonHigh['responseTimeLimit']);
        $this->assertSame(45, $luzonHigh['systemDefault']['responseTimeLimit']);
        $this->assertSame(360, $luzonHigh['systemDefault']['resolutionTimeLimit']);

        // 3. Branch Category x Priority matrix inherits the new 45/360 system default.
        DB::table('problem_categories')->updateOrInsert(
            ['problem_category_ID' => 1],
            ['category_name' => 'Hardware Issue', 'is_active' => true, 'is_system_default' => true, 'created_at' => now(), 'updated_at' => now()]
        );
        $catPolicies = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/superadmin/branches/main/categories')
            ->assertOk()
            ->json('slaPolicies');
        $catHigh = collect($catPolicies)->first(fn ($p) => $p['categoryName'] === 'Hardware Issue' && $p['priority'] === 'High');
        $this->assertNotNull($catHigh);
        $this->assertFalse($catHigh['isOverride']);
        $this->assertSame(45, $catHigh['responseTimeLimit']);
        $this->assertSame(360, $catHigh['resolutionTimeLimit']);

        // 4. SuperAdmin config priorities reflects the new limits too.
        $configPriorities = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/superadmin/config')
            ->assertOk()
            ->json('priorities');
        $cfgHigh = collect($configPriorities)->firstWhere('id', 3);
        $this->assertSame(45, $cfgHigh['response_time_limit']);
        $this->assertSame(360, $cfgHigh['resolution_time_limit']);

        // 5. Dynamic fallback SLA assignment uses the updated system-wide Priority SLA when no rule overrides it.
        DB::table('sla_rules')->whereRaw('LOWER(priority) = ?', ['high'])->delete();
        DB::table('slas')->updateOrInsert(
            ['sla_ID' => 1],
            ['sla_name' => 'Standard SLA', 'response_time_minutes' => 240, 'resolution_time_minutes' => 1440, 'is_active' => true, 'created_at' => now(), 'updated_at' => now()]
        );
        $clientId = DB::table('clients')->insertGetId([
            'client_name' => 'Sync Test Client',
            'email' => 'sync_' . uniqid() . '@example.com',
            'contact_number' => '1',
            'address' => 'x',
            'status' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 1], ['status_name' => 'Open', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'External', 'created_at' => now(), 'updated_at' => now()]);
        $machineId = $this->seedMachine(1, ['machine_name' => 'Sync Scanner', 'serial_number' => 'SN-SYNC']);
        $ticketId = DB::table('tickets')->insertGetId([
            'machine_ID' => $machineId,
            'problem_category_ID' => 1,
            'created_by' => $clientId,
            'ticket_type_ID' => 1,
            'priority_ID' => 3,
            'ticket_status_ID' => 1,
            'branch_id' => 'main',
            'title' => 'Priority SLA sync ticket',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $assigned = app(SLAService::class)->assignSlaToTicket($ticketId, 99, 1, 'High', now(), 'dynamic', 'main');
        $this->assertSame(45, $assigned['response_time_limit']);
        $this->assertSame(360, $assigned['resolution_time_limit']);
    }

    public function test_renaming_priority_level_syncs_sla_rules_branch_policies_and_priority_slas(): void
    {
        DB::table('departments')->updateOrInsert(
            ['id' => 2],
            ['name' => 'IT Support', 'created_at' => now(), 'updated_at' => now()]
        );
        DB::table('sla_rules')->insert([
            'department_id' => 2,
            'category_id' => null,
            'priority' => 'High',
            'response_time_limit' => 30,
            'resolution_time_limit' => 480,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        DB::table('branch_sla_policies')->insert([
            'branch_id' => 'main',
            'category_id' => null,
            'category_name' => 'IT',
            'priority' => 'High',
            'response_time_limit' => 25,
            'resolution_time_limit' => 300,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->actingAs($this->superAdmin, 'api')
            ->putJson('/api/superadmin/priority/3', [
                'name' => 'Urgent',
                'color' => 'bg-orange-100 text-orange-700',
            ])
            ->assertOk();

        $this->assertDatabaseHas('sla_rules', ['department_id' => 2, 'priority' => 'Urgent']);
        $this->assertDatabaseHas('branch_sla_policies', ['branch_id' => 'main', 'category_name' => 'IT', 'priority' => 'Urgent']);

        $prioritySlas = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/superadmin/priority-slas')
            ->assertOk()
            ->json('priorities');
        $this->assertNotNull(collect($prioritySlas)->firstWhere('name', 'Urgent'));
    }

    public function test_validation_rejects_resolution_shorter_than_response(): void
    {
        $this->actingAs($this->superAdmin, 'api')
            ->putJson('/api/superadmin/priority-slas/3', [
                'response_time_limit' => 500,
                'resolution_time_limit' => 100,
            ])
            ->assertStatus(422);
    }
}
