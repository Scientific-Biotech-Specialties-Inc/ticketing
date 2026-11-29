<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Models\Employee;
use App\Services\HospitalScope;
use App\Services\TicketNotificationService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * One hospital, many logins: shared tickets (scope, timeline label, notifications, cache), the
 * Super Admin directory and drawer, manual contracts, and account activation.
 * customer-service is faked from the in memory $hospitals map below.
 */
class HospitalSharedAccountsTest extends TestCase
{
    use DatabaseTransactions;

    private const CUSTOMER = 'http://customer-service.test';

    private string $uid;
    private string $branchA;
    private string $branchB;
    private Employee $superAdmin;
    private Employee $admin;
    private Client $one;
    private Client $two;
    private Client $three;
    private Client $gone;
    private Client $other;
    private Client $loner;
    private int $orgId = 0;
    private int $otherOrgId = 0;
    private bool $customerDown = false;
    /** @var array<int, array{client_id:int, active:bool}> status PATCH calls received */
    private array $statusCalls = [];

    protected function setUp(): void
    {
        parent::setUp();
        config(['services.customer.url' => self::CUSTOMER, 'services.internal.secret' => 'test-secret-0053', 'cache.default' => 'array']);
        Cache::flush();

        $this->uid = substr(uniqid(), -8);
        $this->orgId = random_int(700000, 799999);
        $this->otherOrgId = $this->orgId + 1;
        $this->branchA = "hsa-a-{$this->uid}";
        $this->branchB = "hsa-b-{$this->uid}";
        foreach ([$this->branchA => 'Alpha', $this->branchB => 'Beta'] as $slug => $name) {
            DB::table('branches')->insert([
                'slug' => $slug, 'name' => "{$name} Branch {$this->uid}", 'code' => substr($name, 0, 1) . substr($this->uid, -4),
                'is_active' => 1, 'created_at' => now(), 'updated_at' => now(),
            ]);
        }

        DB::table('employees')->whereIn('emp_id', [89531, 89532])->delete();
        $this->superAdmin = Employee::create([
            'emp_id' => 89531, 'first_name' => 'Sue', 'last_name' => 'Per', 'email' => "hsa.sa.{$this->uid}@example.test",
            'role' => 'superadmin', 'department' => 'Executive', 'is_active' => 1, 'password_hash' => bcrypt('x'),
        ]);
        $this->admin = Employee::create([
            'emp_id' => 89532, 'first_name' => 'Ad', 'last_name' => 'Min', 'email' => "hsa.ad.{$this->uid}@example.test",
            'role' => 'admin', 'department' => 'Ops', 'is_active' => 1, 'password_hash' => bcrypt('x'),
        ]);

        $make = fn (string $tag, string $name) => Client::create([
            'client_name' => $name, 'email' => "{$tag}.{$this->uid}@stlukes.test", 'contact_number' => '', 'address' => '',
        ]);
        $this->one = $make('one', "St. Luke's {$this->uid}");
        $this->two = $make('two', "St. Luke's {$this->uid}");
        $this->three = $make('three', "St. Luke's {$this->uid}");
        $this->gone = $make('gone', "St. Luke's {$this->uid}");
        $this->other = $make('other', "Makati Med {$this->uid}");
        $this->loner = $make('loner', "Loner Clinic {$this->uid}");

        $this->seedLookups();
        $this->fakeCustomerService();
    }

    // ── fake customer-service ────────────────────────────────────────────────

    private function hospitals(): array
    {
        $member = fn (Client $c, bool $active, string $created) => [
            'client_id' => $c->id, 'email' => $c->email, 'status' => $active, 'created_at' => $created,
        ];

        return [
            $this->orgId => ['name' => "St. Luke's {$this->uid}", 'members' => [
                $member($this->gone, false, '2026-01-01T00:00:00+00:00'),
                $member($this->one, true, '2026-02-01T00:00:00+00:00'),
                $member($this->two, true, '2026-03-01T00:00:00+00:00'),
                $member($this->three, true, '2026-04-01T00:00:00+00:00'),
            ]],
            $this->otherOrgId => ['name' => "Makati Med {$this->uid}", 'members' => [
                $member($this->other, true, '2026-01-15T00:00:00+00:00'),
            ]],
        ];
    }

    private function orgOf(int $clientId): ?int
    {
        foreach ($this->hospitals() as $orgId => $h) {
            foreach ($h['members'] as $m) {
                if ($m['client_id'] === $clientId) {
                    return $orgId;
                }
            }
        }

        return null;
    }

    private function fakeCustomerService(): void
    {
        Http::fake(function (HttpRequest $request) {
            if (!str_starts_with($request->url(), self::CUSTOMER)) {
                return Http::response(['status' => 'success'], 200);
            }
            if ($this->customerDown) {
                return Http::response(['message' => 'down'], 500);
            }

            $path = (string) parse_url($request->url(), PHP_URL_PATH);
            parse_str((string) parse_url($request->url(), PHP_URL_QUERY), $query);
            $hospitals = $this->hospitals();

            if (preg_match('#^/api/internal/customers/(\d+)/hospital$#', $path, $m)) {
                $orgId = $this->orgOf((int) $m[1]);

                return Http::response($orgId === null
                    ? ['organization_id' => null, 'organization_name' => null, 'members' => []]
                    : ['organization_id' => $orgId, 'organization_name' => $hospitals[$orgId]['name'], 'members' => $hospitals[$orgId]['members']]);
            }
            if (preg_match('#^/api/internal/customers/(\d+)/status$#', $path, $m)) {
                $this->statusCalls[] = ['client_id' => (int) $m[1], 'active' => (bool) $request['active']];

                return Http::response(['client_id' => (int) $m[1], 'status' => (bool) $request['active'], 'organization_id' => $this->orgOf((int) $m[1]), 'is_last_active' => false]);
            }
            if ($path === '/api/internal/organizations/for-clients') {
                return Http::response(['data' => array_map(fn ($id) => ['client_id' => (int) $id, 'organization_id' => $this->orgOf((int) $id)], (array) $request['client_ids'])]);
            }
            if ($path === '/api/internal/organizations/directory') {
                $rows = [];
                foreach ($hospitals as $orgId => $h) {
                    if (isset($request['ids']) && !in_array($orgId, (array) $request['ids'], true)) {
                        continue;
                    }
                    $search = strtolower((string) ($request['search'] ?? ''));
                    $emails = array_map(fn ($mm) => $mm['email'], $h['members']);
                    if ($search !== '' && !str_contains(strtolower($h['name']), $search) && !array_filter($emails, fn ($e) => str_contains($e, $search))) {
                        continue;
                    }
                    $active = array_values(array_filter($h['members'], fn ($mm) => $mm['status']));
                    $rows[] = [
                        'id' => $orgId, 'name' => $h['name'],
                        'primary_email' => ($active[0] ?? $h['members'][0])['email'],
                        'user_count' => count($h['members']),
                        'client_ids' => array_map(fn ($mm) => $mm['client_id'], $h['members']),
                    ];
                }

                return Http::response(['data' => $rows, 'meta' => ['total' => count($rows), 'page' => 1, 'per_page' => 10, 'last_page' => 1]]);
            }
            if ($path === '/api/internal/customers/by-ids') {
                $ids = array_map('intval', explode(',', (string) ($query['ids'] ?? '')));

                return Http::response(['data' => array_values(array_map(
                    fn ($c) => ['client_id' => $c->id, 'email' => $c->email, 'client_name' => $c->client_name, 'organization_id' => $this->orgOf($c->id), 'organization_name' => null],
                    array_filter([$this->one, $this->two, $this->three, $this->gone, $this->other, $this->loner], fn ($c) => in_array($c->id, $ids, true))
                ))]);
            }

            return Http::response([], 404);
        });
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private function seedLookups(): void
    {
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 1], ['status_name' => 'Open', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'External', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'created_at' => now(), 'updated_at' => now()]);
    }

    private function machine(Client $owner, string $serial, string $branch, ?int $contractId = null, string $type = 'equipment', string $source = 'crms'): int
    {
        return (int) DB::table('machines')->insertGetId([
            'client_ID' => $owner->id,
            'source' => $source,
            'category_ID' => app(\App\Services\CrmsMachineSyncService::class)->defaultCategoryId(),
            'machine_name' => "Item {$serial}",
            'serial_number' => $serial,
            'asset_type' => $type,
            'status' => 'active',
            'branch_id' => $branch,
            'contract_id' => $contractId,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function contract(string $code, array $over = []): int
    {
        return (int) DB::table('contracts')->insertGetId($over + [
            'contract_code' => $code, 'source' => 'manual', 'organization_id' => $this->orgId,
            'start_date' => now()->subMonth()->toDateString(), 'end_date' => now()->addYear()->toDateString(),
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function ticket(Client $creator, ?int $machineId = null): int
    {
        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => "HSA-{$this->uid}-" . random_int(1000, 9999),
            'title' => 'Shared ticket', 'description' => 'Test', 'created_by' => $creator->id,
            'machine_ID' => $machineId, 'is_internal' => 0, 'ticket_type_ID' => 1, 'ticket_status_ID' => 1, 'priority_ID' => 1,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function asSuper()
    {
        return $this->actingAs($this->superAdmin, 'api');
    }

    // ── hospital scope ───────────────────────────────────────────────────────

    public function test_a_colleague_sees_the_ticket_and_another_hospital_does_not(): void
    {
        $ticketId = $this->ticket($this->one);

        $this->actingAs($this->two, 'api')->getJson("/api/tickets/{$ticketId}")->assertOk();
        $this->actingAs($this->other, 'api')->getJson("/api/tickets/{$ticketId}")->assertNotFound();

        $this->actingAs($this->two, 'api')->getJson("/api/tickets/{$ticketId}/ownership")
            ->assertOk()->assertJsonPath('client_ID', $this->one->id)->assertJsonPath('caller_shares_hospital', true);
        $this->actingAs($this->other, 'api')->getJson("/api/tickets/{$ticketId}/ownership")->assertNotFound();

        $this->assertTrue(app(\App\Services\TicketAccessService::class)->canView($this->two, $ticketId));
        $this->assertFalse(app(\App\Services\TicketAccessService::class)->canView($this->other, $ticketId));
    }

    public function test_an_unlinked_customer_sees_only_their_own_tickets(): void
    {
        $own = $this->ticket($this->loner);
        $foreign = $this->ticket($this->one);

        $this->actingAs($this->loner, 'api')->getJson("/api/tickets/{$own}")->assertOk();
        $this->actingAs($this->loner, 'api')->getJson("/api/tickets/{$foreign}")->assertNotFound();
    }

    public function test_the_picker_lists_items_registered_by_any_colleague(): void
    {
        $this->machine($this->one, "PK1-{$this->uid}", $this->branchA);

        $serials = collect($this->actingAs($this->two, 'api')->getJson('/api/ticket-form-options')->json('assets'))->pluck('serial_number')->all();

        $this->assertContains("PK1-{$this->uid}", $serials);
    }

    public function test_the_timeline_names_the_acting_email_even_for_old_events(): void
    {
        $ticketId = $this->ticket($this->one);
        DB::table('ticket_audit_logs')->insert([
            ['ticket_ID' => $ticketId, 'action_type' => 'create', 'event_type' => 'ticket_created', 'action_by_ID' => $this->one->id, 'actor_type' => 'customer', 'created_at' => now()->subMinutes(5)],
            ['ticket_ID' => $ticketId, 'action_type' => 'reply', 'event_type' => 'customer_reply', 'action_by_ID' => $this->two->id, 'actor_type' => 'customer', 'created_at' => now()],
        ]);

        $entries = $this->actingAs($this->two, 'api')->getJson("/api/tickets/{$ticketId}/timeline?order=asc")->assertOk()->json('data');

        $this->assertSame("St. Luke's {$this->uid} ({$this->one->email})", $entries[0]['actor']['name']);
        $this->assertSame($this->one->email, $entries[0]['actor']['email']);
        $this->assertSame("St. Luke's {$this->uid} ({$this->two->email})", $entries[1]['actor']['name']);
    }

    public function test_notifications_go_to_the_creator_and_colleagues_who_acted_but_not_inactive_ones(): void
    {
        $ticketId = $this->ticket($this->one);
        DB::table('ticket_audit_logs')->insert([
            ['ticket_ID' => $ticketId, 'action_type' => 'reply', 'action_by_ID' => $this->two->id, 'actor_type' => 'customer', 'created_at' => now()],
            ['ticket_ID' => $ticketId, 'action_type' => 'reply', 'action_by_ID' => $this->gone->id, 'actor_type' => 'customer', 'created_at' => now()],
        ]);

        $ids = app(TicketNotificationService::class)->customerRecipientIds($ticketId, $this->one->id);

        $this->assertEqualsCanonicalizing([$this->one->id, $this->two->id], $ids);
        $this->assertNotContains($this->three->id, $ids, 'never acted');
        $this->assertNotContains($this->gone->id, $ids, 'inactive');
        $this->assertSame([$this->one->id], app(TicketNotificationService::class)->customerRecipientIds($ticketId, $this->one->id, $this->two->id), 'the actor is skipped');
    }

    public function test_the_scope_is_cached_and_an_outage_falls_back_to_the_own_account_uncached(): void
    {
        app(HospitalScope::class)->memberIds($this->two->id);
        $this->assertNotNull(Cache::get(HospitalScope::CACHE_PREFIX . $this->two->id));

        Cache::flush();
        $this->customerDown = true;
        $this->assertSame([$this->two->id], (new HospitalScope(app(\App\Services\CustomerDirectoryClient::class)))->memberIds($this->two->id));
        $this->assertNull(Cache::get(HospitalScope::CACHE_PREFIX . $this->two->id));
    }

    // ── ticket contract block ────────────────────────────────────────────────

    public function test_staff_and_customers_get_their_contract_shape(): void
    {
        $machineId = $this->machine($this->one, "CT-{$this->uid}", $this->branchA, $this->contract("CT-{$this->uid}", ['end_date' => now()->addDays(10)->toDateString(), 'branch_id' => $this->branchA]));
        $ticketId = $this->ticket($this->one, $machineId);
        DB::table('tickets')->where('ticket_ID', $ticketId)->update(['contract_status_at_open' => 'active']);

        $staff = $this->asSuper()->getJson("/api/tickets/{$ticketId}")->assertOk()->json('contract');
        $this->assertSame('expiring', $staff['status']);
        $this->assertSame("CT-{$this->uid}", $staff['code']);
        $this->assertSame(10, $staff['days_left']);
        $this->assertSame("Alpha Branch {$this->uid}", $staff['branch_name']);
        $this->assertSame('active', $staff['status_at_open']);

        $customer = $this->actingAs($this->one, 'api')->getJson("/api/tickets/{$ticketId}")->assertOk()->json('contract');
        $this->assertSame(['status', 'end_date'], array_keys($customer));
    }

    // ── directory and drawer ─────────────────────────────────────────────────

    public function test_the_directory_has_one_row_per_hospital_with_branch_and_health(): void
    {
        $expired = $this->contract("EX-{$this->uid}", ['end_date' => now()->subDay()->toDateString()]);
        $active = $this->contract("AC-{$this->uid}");
        $this->machine($this->one, "D1-{$this->uid}", $this->branchA, $expired);
        $this->machine($this->two, "D2-{$this->uid}", $this->branchA, $active);
        $this->machine($this->three, "D3-{$this->uid}", $this->branchB, null);
        // Seeded starter software never counts.
        $this->machine($this->one, "SW-{$this->one->id}-LIS", $this->branchB, null, 'software', 'seed');

        $rows = collect($this->asSuper()->getJson('/api/superadmin/customers/directory?search=' . urlencode($this->uid))->assertOk()->json('data'))->keyBy('organization_id');

        $row = $rows[$this->orgId];
        $this->assertSame($this->one->email, $row['primary_email'], 'oldest active account');
        $this->assertSame(4, $row['user_count']);
        $this->assertSame(3, $row['equipment_count']);
        $this->assertSame($this->branchA, $row['branch']['slug']);
        $this->assertSame([$this->branchB], array_column($row['other_branches'], 'slug'));
        $this->assertSame('expired', $row['health']['worst']);
        $this->assertSame(1, $row['health']['counts']['expired']);
        $this->assertSame(1, $row['health']['counts']['active']);
        $this->assertSame(1, $row['health']['counts']['none']);

        $this->assertSame('none', $rows[$this->otherOrgId]['health']['worst'], 'no items reads as No Contract');
    }

    public function test_a_branch_scope_hides_hospitals_without_items_there_and_search_finds_secondary_emails(): void
    {
        $this->machine($this->one, "BS-{$this->uid}", $this->branchA);

        $ids = collect($this->asSuper()->getJson("/api/superadmin/customers/directory?branch_id={$this->branchA}")->assertOk()->json('data'))->pluck('organization_id')->all();
        $this->assertContains($this->orgId, $ids);
        $this->assertNotContains($this->otherOrgId, $ids);

        $found = collect($this->asSuper()->getJson('/api/superadmin/customers/directory?search=' . urlencode($this->three->email))->assertOk()->json('data'))->pluck('organization_id')->all();
        $this->assertSame([$this->orgId], $found);
    }

    public function test_drawer_tabs_list_equipment_contracts_and_users(): void
    {
        $own = $this->contract("OWN-{$this->uid}");
        $shared = $this->contract("SHR-{$this->uid}", ['organization_id' => $this->otherOrgId]);
        $this->machine($this->one, "E1-{$this->uid}", $this->branchA, $own);
        $this->machine($this->two, "E2-{$this->uid}", $this->branchA, $shared);
        $this->machine($this->other, "E3-{$this->uid}", $this->branchA, $shared);
        $this->ticket($this->two);

        $equipment = collect($this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}/equipment")->assertOk()->json('data'))->keyBy('serial_number');
        $this->assertSame($this->two->email, $equipment["E2-{$this->uid}"]['registered_by_email']);
        $this->assertCount(2, $equipment);

        $contracts = collect($this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}/contracts")->assertOk()->json('data'))->keyBy('contract_code');
        $this->assertFalse($contracts["OWN-{$this->uid}"]['shared_with_other_hospital']);
        $this->assertTrue($contracts["SHR-{$this->uid}"]['shared_with_other_hospital']);
        $this->assertCount(2, $contracts["SHR-{$this->uid}"]['items']);

        $sharedForOther = collect($this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->otherOrgId}/contracts")->assertOk()->json('data'))->keyBy('contract_code');
        $this->assertFalse($sharedForOther["SHR-{$this->uid}"]['shared_with_other_hospital'], 'the owning hospital sees it as its own');

        $users = collect($this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}/users")->assertOk()->json('data'))->keyBy('client_id');
        $this->assertSame('inactive', $users[$this->gone->id]['status']);
        $this->assertSame(1, $users[$this->two->id]['ticket_count']);
    }

    public function test_item_tabs_still_load_with_unavailable_emails_when_customer_service_goes_down(): void
    {
        $this->machine($this->one, "DN-{$this->uid}", $this->branchA);
        $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}")->assertOk();

        $this->customerDown = true;
        $res = $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}/equipment")->assertOk();
        $res->assertJsonPath('directory_available', false)->assertJsonPath('data.0.registered_by_email', null);
        $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}/contracts")->assertOk();
        $this->asSuper()->getJson("/api/superadmin/customers/organizations/{$this->orgId}/users")->assertStatus(502);
        $this->asSuper()->getJson('/api/superadmin/customers/directory')->assertStatus(502);
    }

    public function test_status_change_goes_through_customer_service_and_clears_the_scope_cache(): void
    {
        app(HospitalScope::class)->memberIds($this->one->id);
        $this->assertNotNull(Cache::get(HospitalScope::CACHE_PREFIX . $this->one->id));

        $this->asSuper()->patchJson("/api/superadmin/customers/accounts/{$this->two->id}/status", ['active' => false])
            ->assertOk()->assertJsonPath('status', 'inactive');

        $this->assertSame([['client_id' => $this->two->id, 'active' => false]], $this->statusCalls);
        $this->assertNull(Cache::get(HospitalScope::CACHE_PREFIX . $this->one->id), 'colleagues are cleared too');
    }

    // ── manual contracts ─────────────────────────────────────────────────────

    public function test_manual_contract_create_edit_items_and_delete(): void
    {
        $m1 = $this->machine($this->one, "MC1-{$this->uid}", $this->branchA);
        $m2 = $this->machine($this->two, "MC2-{$this->uid}", $this->branchA);

        $created = $this->asSuper()->postJson('/api/superadmin/contracts', [
            'organization_id' => $this->orgId, 'contract_code' => "MAN-{$this->uid}", 'branch_id' => $this->branchA,
            'start_date' => '2026-01-01', 'end_date' => '2027-12-31', 'machine_ids' => [$m1],
        ])->assertCreated()->assertJsonPath('source', 'manual')->json();
        $this->assertSame($created['id'], (int) DB::table('machines')->where('machine_ID', $m1)->value('contract_id'));

        $this->asSuper()->patchJson("/api/superadmin/contracts/{$created['id']}", ['end_date' => '2028-06-30'])
            ->assertOk()->assertJsonPath('end_date', '2028-06-30');

        $this->asSuper()->putJson("/api/superadmin/contracts/{$created['id']}/items", ['machine_ids' => [$m2]])
            ->assertOk()->assertJsonCount(1, 'items')->assertJsonPath('items.0.machine_id', $m2);
        $this->assertNull(DB::table('machines')->where('machine_ID', $m1)->value('contract_id'));

        $this->asSuper()->deleteJson("/api/superadmin/contracts/{$created['id']}")->assertNoContent();
        $this->assertNull(DB::table('machines')->where('machine_ID', $m2)->value('contract_id'));
        $this->assertDatabaseMissing('contracts', ['id' => $created['id']]);
    }

    public function test_contract_rules(): void
    {
        $mine = $this->machine($this->one, "R1-{$this->uid}", $this->branchA);
        $foreign = $this->machine($this->other, "R2-{$this->uid}", $this->branchA);
        $cms = $this->contract("CMS-R-{$this->uid}", ['source' => 'cms', 'cms_active' => 1]);
        $onCms = $this->machine($this->two, "R3-{$this->uid}", $this->branchA, $cms);
        $manual = $this->contract("MR-{$this->uid}");
        $body = ['organization_id' => $this->orgId, 'start_date' => '2026-01-01', 'end_date' => '2026-12-31'];

        $this->asSuper()->postJson('/api/superadmin/contracts', $body + ['contract_code' => "CMS-X-{$this->uid}"])->assertStatus(422);
        $this->asSuper()->postJson('/api/superadmin/contracts', $body + ['contract_code' => "MR-{$this->uid}"])->assertStatus(409)->assertJsonPath('code', 'code_taken');
        $this->asSuper()->postJson('/api/superadmin/contracts', ['start_date' => '2026-12-31', 'end_date' => '2026-01-01'] + $body + ['contract_code' => "BAD-{$this->uid}"])->assertStatus(422);

        $this->asSuper()->patchJson("/api/superadmin/contracts/{$cms}", ['end_date' => '2030-01-01'])->assertStatus(409)->assertJsonPath('code', 'cms_contract_read_only');
        $this->asSuper()->deleteJson("/api/superadmin/contracts/{$cms}")->assertStatus(409)->assertJsonPath('code', 'cms_contract_read_only');
        $this->asSuper()->putJson("/api/superadmin/contracts/{$cms}/items", ['machine_ids' => [$mine]])->assertStatus(409);

        $this->asSuper()->putJson("/api/superadmin/contracts/{$manual}/items", ['machine_ids' => [$foreign]])->assertStatus(422)->assertJsonPath('code', 'item_not_in_hospital');
        $this->asSuper()->putJson("/api/superadmin/contracts/{$manual}/items", ['machine_ids' => [$onCms]])->assertStatus(409)->assertJsonPath('code', 'item_on_cms_contract');
        $this->assertSame($cms, (int) DB::table('machines')->where('machine_ID', $onCms)->value('contract_id'));
    }

    public function test_every_new_route_requires_a_superadmin(): void
    {
        $routes = [
            ['getJson', '/api/superadmin/customers/directory'],
            ['getJson', "/api/superadmin/customers/organizations/{$this->orgId}"],
            ['getJson', "/api/superadmin/customers/organizations/{$this->orgId}/equipment"],
            ['getJson', "/api/superadmin/customers/organizations/{$this->orgId}/contracts"],
            ['getJson', "/api/superadmin/customers/organizations/{$this->orgId}/users"],
            ['patchJson', "/api/superadmin/customers/accounts/{$this->one->id}/status"],
            ['postJson', '/api/superadmin/contracts'],
            ['patchJson', '/api/superadmin/contracts/1'],
            ['deleteJson', '/api/superadmin/contracts/1'],
            ['putJson', '/api/superadmin/contracts/1/items'],
        ];

        foreach ($routes as [$method, $url]) {
            $this->actingAs($this->admin, 'api')->{$method}($url, [])->assertStatus(403);
            $this->actingAs($this->one, 'api')->{$method}($url, [])->assertStatus(403);
        }
    }
}
