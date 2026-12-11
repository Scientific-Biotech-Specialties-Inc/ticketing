<?php

namespace Tests\Feature;

use App\Models\Employee;
use App\Services\SLAService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * The department manager picked in the ticket configuration only counts as a team lead while the
 * directory still treats them as one: active, in that department, and a manager. Otherwise a
 * demoted, moved or deactivated employee keeps appearing as an escalation recipient.
 */
class ConfiguredDepartmentManagerTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH = 983;

    protected Employee $engineer;
    protected Employee $teamLead;
    protected Employee $configured;

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'mysql']);
        config(['database.connections.mysql.database' => 'ticketing_system_test']);
        DB::purge('mysql');
        DB::reconnect('mysql');
        Cache::flush();

        // The reconnect leaves the rollback transaction on the old connection, so rows these tests
        // write are committed to ticketing_system_test. Clear this file's own fixtures first.
        $this->assertSame('ticketing_system_test', DB::connection('mysql')->getDatabaseName());
        DB::table('employees')->where('email', 'like', '%.cfgmgr@example.com')->delete();
        DB::table('branches')->where('id', self::BRANCH)->delete();
        DB::table('branches')->insert([
            'id' => self::BRANCH, 'slug' => 'branch-' . self::BRANCH, 'name' => 'Branch ' . self::BRANCH,
            'code' => 'C' . self::BRANCH, 'is_active' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->engineer = $this->employee(89831, 'eng', ['role' => 'Engineer', 'department' => 'Service']);
        $this->teamLead = $this->employee(89832, 'lead', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
        $this->configured = $this->employee(89833, 'configured', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
    }

    private function employee(int $id, string $slug, array $attrs): Employee
    {
        return Employee::create(array_merge([
            'emp_id' => $id, 'first_name' => ucfirst($slug), 'last_name' => 'Test', 'email' => "{$slug}.cfgmgr@example.com",
            'is_active' => 1, 'is_ticketing_employee' => 1, 'branch_id' => self::BRANCH, 'password_hash' => bcrypt('password'),
        ], $attrs));
    }

    /** Points the Service department manager setting at the given employee. */
    private function configureServiceManager(int $empId): void
    {
        Http::fake([
            '*/api/ticket-configurations/department_managers' => Http::response(['value' => ['service' => ['id' => $empId]]], 200),
            '*' => Http::response([], 404),
        ]);
    }

    /** @return int[] */
    private function managerIds(): array
    {
        $ids = array_map(
            fn ($m) => (int) $m->emp_id,
            app(SLAService::class)->resolveManagersForEmployees([$this->engineer->emp_id], self::BRANCH)
        );
        sort($ids);

        return $ids;
    }

    public function test_an_active_configured_manager_is_a_team_lead(): void
    {
        $this->configureServiceManager($this->configured->emp_id);

        $this->assertSame([$this->teamLead->emp_id, $this->configured->emp_id], $this->managerIds());
    }

    public function test_a_demoted_configured_manager_is_left_out(): void
    {
        $this->configured->update(['role' => 'Engineer', 'position_level' => 'Staff']);
        $this->configureServiceManager($this->configured->emp_id);

        $this->assertSame([$this->teamLead->emp_id], $this->managerIds());
    }

    public function test_a_deactivated_configured_manager_is_left_out(): void
    {
        $this->configured->update(['is_active' => 0]);
        $this->configureServiceManager($this->configured->emp_id);

        $this->assertSame([$this->teamLead->emp_id], $this->managerIds());
    }

    public function test_a_configured_manager_moved_to_another_department_is_left_out(): void
    {
        $this->configured->update(['department' => 'IT']);
        $this->configureServiceManager($this->configured->emp_id);

        $this->assertSame([$this->teamLead->emp_id], $this->managerIds());
    }
}
