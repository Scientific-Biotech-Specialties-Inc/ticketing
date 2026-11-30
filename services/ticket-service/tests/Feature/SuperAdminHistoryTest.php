<?php

namespace Tests\Feature;

use App\Models\Employee;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * The Super Admin History endpoint returns superadmin and configuration changes instead of failing.
 */
class SuperAdminHistoryTest extends TestCase
{
    protected Employee $superAdmin;
    protected Employee $regularAdmin;
    protected int $ticketId;

    private const MARKER = 'history-test';

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'mysql']);
        config(['database.connections.mysql.database' => 'ticketing_system_test']);
        DB::purge('mysql');
        DB::reconnect('mysql');
        Cache::flush();

        $this->cleanUp();

        DB::table('branches')->updateOrInsert(['id' => 931], [
            'slug' => 'branch-history-931', 'name' => 'Branch History', 'code' => 'HIS',
            'is_active' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('problem_categories')->updateOrInsert(['problem_category_ID' => 1], ['category_name' => 'Hardware', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'color_code' => 'green', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 1], ['status_name' => 'Open', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('clients')->updateOrInsert(['id' => 9301], [
            'client_name' => 'History Feed Customer', 'email' => 'history.feed@example.com', 'contact_number' => '5550000',
            'address' => 'x', 'status' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->superAdmin = Employee::create([
            'emp_id' => 89301, 'first_name' => 'History', 'last_name' => 'Super', 'email' => 'history.super@example.com',
            'role' => 'superadmin', 'department' => 'Executive', 'branch_id' => 931, 'branch' => 'branch-history-931',
            'is_active' => 1, 'password_hash' => bcrypt('password'),
        ]);
        $this->regularAdmin = Employee::create([
            'emp_id' => 89302, 'first_name' => 'History', 'last_name' => 'Admin', 'email' => 'history.admin@example.com',
            'role' => 'admin', 'department' => 'IT', 'branch_id' => 931, 'branch' => 'branch-history-931',
            'is_active' => 1, 'password_hash' => bcrypt('password'),
        ]);

        $this->ticketId = (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'TCK-HIS-1', 'title' => 'TCK-HIS-1', 'description' => 'x', 'created_by' => 9301,
            'branch_id' => 931, 'problem_category_ID' => 1, 'ticket_type_ID' => 1, 'ticket_status_ID' => 1,
            'priority_ID' => 1, 'created_at' => now(), 'updated_at' => now(),
        ], 'ticket_ID');
    }

    protected function tearDown(): void
    {
        $this->cleanUp();
        parent::tearDown();
    }

    /** The suite reconnects the database, so rows are removed by hand instead of relying on rollback. */
    private function cleanUp(): void
    {
        DB::table('ticket_audit_logs')->where('details', 'like', '%' . self::MARKER . '%')->delete();
        $ticketIds = DB::table('tickets')->where('ticket_number', 'TCK-HIS-1')->pluck('ticket_ID');
        DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('employees')->whereIn('email', ['history.super@example.com', 'history.admin@example.com'])->delete();
    }

    private function log(?int $ticketId, string $type, string $actorType, int $actorId, string $text, string $when): void
    {
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $ticketId, 'action_type' => $type, 'action_by_ID' => $actorId, 'actor_type' => $actorType,
            'details' => json_encode(['module' => 'Priorities', 'target' => 'High', 'text' => self::MARKER . " {$text}"]),
            'created_at' => $when,
        ]);
    }

    public function test_history_returns_superadmin_and_config_entries_newest_first(): void
    {
        $this->log(null, 'config_priority_create', 'system', 1, 'created priority', '2026-11-28 09:00:00');
        $this->log(null, 'priority_delete', 'superadmin', $this->superAdmin->emp_id, 'deleted priority', '2026-11-28 10:00:00');
        $this->log($this->ticketId, 'status_change', 'employee', $this->regularAdmin->emp_id, 'not history', '2026-11-28 11:00:00');

        $rows = $this->actingAs($this->superAdmin, 'api')->getJson('/api/superadmin/history')->assertOk()->json();
        $mine = array_values(array_filter($rows, fn ($r) => str_contains((string) $r['details'], self::MARKER)));

        $this->assertCount(2, $mine);
        $this->assertSame(['Deleted', 'Created'], array_column($mine, 'action'));
        $this->assertSame('History Super', $mine[0]['user']);
        $this->assertSame('Priorities', $mine[0]['module']);
        $this->assertSame('High', $mine[0]['target']);
    }

    public function test_history_is_superadmin_only(): void
    {
        $this->actingAs($this->regularAdmin, 'api')->getJson('/api/superadmin/history')->assertForbidden();
    }
}
