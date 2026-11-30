<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Models\Employee;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Super Admin hospital deactivation (soft delete) and permanent delete. customer-service is faked
 * from the in memory $hospitals map; ticket-service decides what may be deleted.
 */
class HospitalSoftDeleteTest extends TestCase
{
    use DatabaseTransactions;

    private const CUSTOMER = 'http://customer-service.test';

    private string $uid;
    private string $branch;
    private Employee $superAdmin;
    private Client $member;
    private int $orgId;
    /** @var array<int, array{name:string, active:bool, members:array<int, Client>}> */
    private array $hospitals = [];
    /** @var array<int, string> calls made to customer-service write endpoints */
    private array $writes = [];

    protected function setUp(): void
    {
        parent::setUp();
        config(['services.customer.url' => self::CUSTOMER, 'services.internal.secret' => 'test-secret-softdelete', 'cache.default' => 'array']);
        Cache::flush();

        $this->uid = substr(uniqid(), -8);
        $this->orgId = random_int(800000, 899999);
        $this->branch = "hsd-{$this->uid}";
        DB::table('branches')->insert([
            'slug' => $this->branch, 'name' => "Soft Delete Branch {$this->uid}", 'code' => 'S' . substr($this->uid, -4),
            'is_active' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        DB::table('employees')->where('emp_id', 89541)->delete();
        $this->superAdmin = Employee::create([
            'emp_id' => 89541, 'first_name' => 'Sue', 'last_name' => 'Per', 'email' => "hsd.sa.{$this->uid}@example.test",
            'role' => 'superadmin', 'department' => 'Executive', 'is_active' => 1, 'password_hash' => bcrypt('x'),
        ]);

        $this->member = Client::create([
            'client_name' => "Typo Hospital {$this->uid}", 'email' => "admin.{$this->uid}@typo.test", 'contact_number' => '', 'address' => '',
        ]);
        $this->hospitals = [$this->orgId => ['name' => "Typo Hospital {$this->uid}", 'active' => true, 'members' => [$this->member]]];

        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 1], ['status_name' => 'Open', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'External', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'created_at' => now(), 'updated_at' => now()]);

        $this->fakeCustomerService();
    }

    private function fakeCustomerService(): void
    {
        Http::fake(function (HttpRequest $request) {
            if (!str_starts_with($request->url(), self::CUSTOMER)) {
                return Http::response(['status' => 'success'], 200);
            }

            $path = (string) parse_url($request->url(), PHP_URL_PATH);

            if ($path === '/api/internal/organizations/directory') {
                $rows = [];
                foreach ($this->hospitals as $id => $h) {
                    if (isset($request['ids']) && !in_array($id, (array) $request['ids'], true)) {
                        continue;
                    }
                    $rows[] = [
                        'id' => $id, 'name' => $h['name'], 'primary_email' => $h['members'][0]->email ?? null,
                        'user_count' => count($h['members']),
                        'client_ids' => array_map(fn (Client $c) => $c->id, $h['members']),
                        'is_active' => $h['active'], 'deactivated_at' => $h['active'] ? null : '2026-11-30T00:00:00+00:00',
                    ];
                }

                return Http::response(['data' => $rows, 'meta' => ['total' => count($rows), 'page' => 1, 'per_page' => 10, 'last_page' => 1]]);
            }
            if (preg_match('#^/api/internal/organizations/(\d+)/status$#', $path, $m)) {
                $id = (int) $m[1];
                if (!isset($this->hospitals[$id])) {
                    return Http::response(['message' => 'Hospital not found.'], 404);
                }
                $this->writes[] = "status:{$id}:" . ($request['active'] ? 'on' : 'off');
                $this->hospitals[$id]['active'] = (bool) $request['active'];

                return Http::response(['id' => $id, 'is_active' => (bool) $request['active'], 'deactivated_at' => $request['active'] ? null : '2026-11-30T00:00:00+00:00']);
            }
            if (preg_match('#^/api/internal/organizations/(\d+)$#', $path, $m) && $request->method() === 'DELETE') {
                $id = (int) $m[1];
                $this->writes[] = "delete:{$id}";
                if (!isset($this->hospitals[$id])) {
                    return Http::response(['message' => 'Hospital not found.'], 404);
                }
                if ($this->hospitals[$id]['active']) {
                    return Http::response(['code' => 'hospital_active', 'message' => 'Deactivate first.'], 409);
                }
                $count = count($this->hospitals[$id]['members']);
                unset($this->hospitals[$id]);

                return Http::response(['status' => 'deleted', 'deleted_accounts' => $count]);
            }

            return Http::response([], 404);
        });
    }

    private function machine(string $source, ?int $contractId = null): int
    {
        return (int) DB::table('machines')->insertGetId([
            'client_ID' => $this->member->id,
            'source' => $source,
            'category_ID' => app(\App\Services\CrmsMachineSyncService::class)->defaultCategoryId(),
            'machine_name' => "Item {$source} {$this->uid}",
            'serial_number' => "HSD-{$source}-{$this->uid}-" . random_int(1000, 9999),
            'asset_type' => $source === 'seed' ? 'software' : 'equipment',
            'status' => 'active',
            'branch_id' => $this->branch,
            'contract_id' => $contractId,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function contract(string $source = 'manual'): int
    {
        return (int) DB::table('contracts')->insertGetId([
            'contract_code' => ($source === 'cms' ? 'CMS-' : 'HSD-') . $this->uid . '-' . random_int(100, 999),
            'source' => $source, 'organization_id' => $this->orgId,
            'start_date' => now()->subMonth()->toDateString(), 'end_date' => now()->addYear()->toDateString(),
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function asSuper()
    {
        return $this->actingAs($this->superAdmin, 'api');
    }

    private function deactivate()
    {
        return $this->asSuper()->patchJson("/api/superadmin/customers/organizations/{$this->orgId}/status", ['active' => false]);
    }

    public function test_superadmin_deactivates_and_reactivates_a_hospital_and_it_is_logged(): void
    {
        $this->deactivate()->assertOk()->assertJsonPath('is_active', false);
        $this->assertFalse($this->hospitals[$this->orgId]['active']);

        $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertOk()
            ->assertJsonPath('is_active', false)
            ->assertJsonPath('is_cms', false);

        $this->asSuper()->patchJson("/api/superadmin/customers/organizations/{$this->orgId}/status", ['active' => true])
            ->assertOk()->assertJsonPath('is_active', true);

        $this->assertSame(2, DB::table('ticket_audit_logs')
            ->where('action_by_ID', $this->superAdmin->emp_id)
            ->where('details', 'like', "%Typo Hospital {$this->uid}%")
            ->count());
    }

    public function test_a_cms_hospital_cannot_be_deactivated(): void
    {
        $this->machine('cms');

        $this->deactivate()->assertStatus(409)->assertJsonPath('code', 'cms_hospital');
        $this->assertSame([], $this->writes);
    }

    public function test_a_hospital_with_a_cms_contract_cannot_be_deactivated(): void
    {
        $this->contract('cms');

        $this->deactivate()->assertStatus(409)->assertJsonPath('code', 'cms_hospital');
    }

    public function test_an_active_hospital_cannot_be_deleted(): void
    {
        $this->asSuper()->deleteJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertStatus(409)
            ->assertJsonPath('code', 'hospital_active');

        $this->assertSame([], $this->writes);
    }

    public function test_items_contracts_and_tickets_each_block_delete(): void
    {
        $this->deactivate()->assertOk();

        $machineId = $this->machine('manual');
        $this->asSuper()->deleteJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertStatus(409)->assertJsonPath('code', 'hospital_has_items');
        DB::table('machines')->where('machine_ID', $machineId)->delete();

        $contractId = $this->contract();
        $this->asSuper()->deleteJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertStatus(409)->assertJsonPath('code', 'hospital_has_contracts');
        DB::table('contracts')->where('id', $contractId)->delete();

        $ticketId = (int) DB::table('tickets')->insertGetId([
            'ticket_number' => "HSD-{$this->uid}", 'title' => 'Old ticket', 'description' => 'Test', 'created_by' => $this->member->id,
            'is_internal' => 0, 'ticket_type_ID' => 1, 'ticket_status_ID' => 1, 'priority_ID' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);
        $this->asSuper()->deleteJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertStatus(409)->assertJsonPath('code', 'hospital_has_tickets');

        $this->assertNotContains("delete:{$this->orgId}", $this->writes);
        $this->assertDatabaseHas('tickets', ['ticket_ID' => $ticketId]);
    }

    public function test_drawer_lists_the_reasons_a_hospital_cannot_be_deleted(): void
    {
        $this->machine('manual');

        $codes = array_column(
            $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}")->assertOk()->json('delete_blockers'),
            'code'
        );

        $this->assertSame(['hospital_active', 'hospital_has_items'], $codes);
    }

    public function test_a_deactivated_empty_hospital_is_deleted_and_starter_software_does_not_block_it(): void
    {
        $this->machine('seed');
        DB::table('ticket_drafts')->insert(['client_id' => $this->member->id, 'created_at' => now(), 'updated_at' => now()]);
        $this->deactivate()->assertOk();

        $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertOk()->assertJsonPath('delete_blockers', []);

        $this->asSuper()->deleteJson("/api/superadmin/customers/organizations/{$this->orgId}")
            ->assertOk()
            ->assertJsonPath('deleted_accounts', 1);

        $this->assertContains("delete:{$this->orgId}", $this->writes);
        $this->assertArrayNotHasKey($this->orgId, $this->hospitals);
        $this->assertDatabaseMissing('ticket_drafts', ['client_id' => $this->member->id]);
        $this->assertDatabaseHas('ticket_audit_logs', ['action_type' => 'config_delete', 'action_by_ID' => $this->superAdmin->emp_id]);
    }

    public function test_a_deactivated_hospital_takes_no_new_contracts(): void
    {
        $this->deactivate()->assertOk();

        $this->asSuper()->postJson('/api/superadmin/contracts', [
            'organization_id' => $this->orgId,
            'contract_code' => "HSD-NEW-{$this->uid}",
            'start_date' => now()->toDateString(),
            'end_date' => now()->addYear()->toDateString(),
        ])->assertStatus(409)->assertJsonPath('code', 'hospital_inactive');
    }

    public function test_only_superadmin_may_change_or_delete_a_hospital(): void
    {
        $customer = $this->member;
        $this->actingAs($customer, 'api')->patchJson("/api/superadmin/customers/organizations/{$this->orgId}/status", ['active' => false])->assertStatus(403);
        $this->actingAs($customer, 'api')->deleteJson("/api/superadmin/customers/organizations/{$this->orgId}")->assertStatus(403);
        $this->assertSame([], $this->writes);
    }
}
