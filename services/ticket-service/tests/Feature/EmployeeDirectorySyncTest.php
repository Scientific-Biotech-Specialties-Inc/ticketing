<?php

namespace Tests\Feature;

use App\Services\EmployeeDirectorySyncService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class EmployeeDirectorySyncTest extends TestCase
{
    use DatabaseTransactions;

    private array $directory = [];

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();
        Http::fake(['*/api/internal/users-by-roles*' => fn () => Http::response(['data' => $this->directory])]);
    }

    private function person(string $email, string $role, array $extra = []): array
    {
        return array_merge(['email' => $email, 'first_name' => 'Sync', 'last_name' => 'Test', 'role' => $role, 'department' => 'Service'], $extra);
    }

    private function employee(string $email, array $extra = []): void
    {
        DB::table('employees')->insert(array_merge([
            'email' => $email, 'first_name' => 'Sync', 'last_name' => 'Test', 'role' => 'service',
            'department' => 'Service', 'password_hash' => '', 'is_active' => 1,
        ], $extra));
    }

    private function row(string $email): ?object
    {
        return DB::table('employees')->where('email', $email)->first();
    }

    private function sync(): void
    {
        $this->assertSame('ok', app(EmployeeDirectorySyncService::class)->sync(true)['status']);
    }

    public function test_marks_a_manager_without_a_new_login(): void
    {
        $this->employee('sync.lead@example.com');
        $this->directory = [$this->person('sync.lead@example.com', 'Manager')];

        $this->sync();

        $this->assertSame('Manager', $this->row('sync.lead@example.com')->position_level);
    }

    public function test_never_deactivates_staff_it_did_not_sync_before(): void
    {
        $this->employee('sync.unknown@example.com');
        $this->employee('sync.sales@example.com');
        $this->directory = [$this->person('sync.lead@example.com', 'Manager'), $this->person('sync.sales@example.com', 'Sales')];

        $this->sync();
        $this->sync();

        $this->assertEquals(1, $this->row('sync.unknown@example.com')->is_active);
        $this->assertEquals(1, $this->row('sync.sales@example.com')->is_active);
        $this->assertNull($this->row('sync.sales@example.com')->last_synced_at, 'other roles are not synced');
    }

    public function test_deactivates_a_leaver_but_not_someone_who_changed_role(): void
    {
        $lead = $this->person('sync.lead@example.com', 'Manager');
        $this->directory = [$lead, $this->person('sync.leaver@example.com', 'Engineer'), $this->person('sync.moved@example.com', 'Engineer')];
        $this->sync();

        $this->directory = [$lead, $this->person('sync.moved@example.com', 'Sales')];
        $this->sync();

        $this->assertEquals(0, $this->row('sync.leaver@example.com')->is_active);
        $this->assertEquals(1, $this->row('sync.moved@example.com')->is_active);
    }

    public function test_keeps_the_current_branch_when_the_auth_branch_is_unknown(): void
    {
        $branchId = DB::table('branches')->insertGetId([
            'slug' => 'sync-test', 'name' => 'Sync Test Branch', 'code' => 'SYNC_TEST', 'is_active' => 1,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        $this->employee('sync.lead@example.com', ['branch' => 'Sync Test Branch', 'branch_id' => $branchId]);
        $this->directory = [$this->person('sync.lead@example.com', 'Manager', ['branch' => 'No Such Branch'])];

        $this->sync();

        $this->assertEquals($branchId, $this->row('sync.lead@example.com')->branch_id);
    }

    public function test_moves_staff_off_the_placeholder_branch_to_the_ticket_default_branch(): void
    {
        DB::table('branches')->whereRaw('LOWER(name) = ?', ['main branch'])->update(['is_active' => 0]);
        $defaultId = DB::table('branches')->insertGetId([
            'slug' => 'sync-default', 'name' => 'Sync Default Branch', 'code' => 'SYNC_DEF', 'is_active' => 1,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        config(['services.tickets.default_branch' => 'sync-default']);
        $this->employee('sync.placeholder@example.com', ['branch' => 'Main Branch', 'branch_id' => 1]);
        $this->directory = [$this->person('sync.placeholder@example.com', 'Engineer'), $this->person('sync.new@example.com', 'Engineer')];

        $this->sync();

        foreach (['sync.placeholder@example.com', 'sync.new@example.com'] as $email) {
            $this->assertEquals($defaultId, $this->row($email)->branch_id, $email);
            $this->assertSame('Sync Default Branch', $this->row($email)->branch, $email);
        }
    }

    public function test_corrects_an_outdated_branch_id_from_the_saved_branch_name(): void
    {
        $branchId = DB::table('branches')->insertGetId([
            'slug' => 'sync-named', 'name' => 'Sync Named Branch', 'code' => 'SYNC_NAM', 'is_active' => 1,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        $this->employee('sync.stale@example.com', ['branch' => 'Sync Named Branch', 'branch_id' => 1]);
        $this->directory = [$this->person('sync.stale@example.com', 'Engineer')];

        $this->sync();

        $this->assertEquals($branchId, $this->row('sync.stale@example.com')->branch_id);
    }

    public function test_uses_the_login_address_when_no_internal_address_is_set(): void
    {
        $resolve = [EmployeeDirectorySyncService::class, 'resolveAuthEndpoint'];

        $this->assertSame(['https://auth.test', 's'], $resolve(null, null, 'https://auth.test/', 's'));
        $this->assertSame(['http://internal:8000', 'i'], $resolve('http://internal:8000', 'i', 'https://auth.test', 's'));
        $this->assertSame('http://auth-service:8000', $resolve(null, null, null, null)[0]);
        // Docker Compose points the login address at the same host, where the sync keeps its own secret.
        $this->assertSame(['http://auth-service:8000', 'i'], $resolve(null, 'i', 'http://auth-service:8000', 's'));
    }
}
