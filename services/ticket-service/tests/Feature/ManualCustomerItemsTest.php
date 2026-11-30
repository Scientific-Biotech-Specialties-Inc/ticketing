<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Models\Employee;
use App\Services\Cms\CmsEquipmentSyncService;
use App\Services\CrmsMachineSyncService;
use App\Services\CustomerAssetService;
use App\Support\MachineSource;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

/**
 * Hand made customer items: machines.source, contract dates on create, edit and delete of manual
 * items, read only synced and starter items, the sync takeover, and the starter software filter.
 * customer-service is faked; every test runs on the isolated test database inside a transaction.
 */
class ManualCustomerItemsTest extends TestCase
{
    use DatabaseTransactions;

    private const CUSTOMER = 'http://customer-service.test';
    private const HOSPITAL_ID = 7;

    private string $uid;
    private string $branch;
    private string $otherBranch;
    private Employee $superAdmin;
    private Employee $admin;
    private Client $account;
    private int $categoryId;

    private array $provision = [];

    protected function setUp(): void
    {
        parent::setUp();
        config(['services.customer.url' => self::CUSTOMER, 'services.internal.secret' => 'test-secret-0054']);

        $this->uid = substr(uniqid(), -8);
        $this->branch = "mci-a-{$this->uid}";
        $this->otherBranch = "mci-b-{$this->uid}";
        foreach ([$this->branch, $this->otherBranch] as $i => $slug) {
            DB::table('branches')->insert([
                'slug' => $slug, 'name' => "MCI Branch {$i} {$this->uid}", 'code' => "M{$i}" . substr($this->uid, -4),
                'is_active' => true, 'created_at' => now(), 'updated_at' => now(),
            ]);
        }

        DB::table('employees')->whereIn('emp_id', [89541, 89542])->delete();
        $this->superAdmin = Employee::create([
            'emp_id' => 89541, 'first_name' => 'Sue', 'last_name' => 'Per', 'email' => "sa.{$this->uid}@example.test",
            'role' => 'superadmin', 'department' => 'Executive', 'is_active' => 1, 'password_hash' => bcrypt('x'),
        ]);
        $this->admin = Employee::create([
            'emp_id' => 89542, 'first_name' => 'Ad', 'last_name' => 'Min', 'email' => "ad.{$this->uid}@example.test",
            'role' => 'admin', 'department' => 'Ops', 'is_active' => 1, 'password_hash' => bcrypt('x'),
        ]);

        $this->account = Client::create([
            'client_name' => "Manual Hospital {$this->uid}", 'email' => "acct.{$this->uid}@example.test",
            'contact_number' => '', 'address' => '',
        ]);
        $this->categoryId = app(CrmsMachineSyncService::class)->defaultCategoryId();

        $this->fakeCustomerService();
    }

    private function fakeCustomerService(): void
    {
        Http::fake(function (HttpRequest $request) {
            if (!str_starts_with($request->url(), self::CUSTOMER)) {
                return Http::response(['status' => 'success'], 200);
            }

            $path = parse_url($request->url(), PHP_URL_PATH);
            $account = [
                'client_id' => $this->account->id, 'email' => $this->account->email, 'client_name' => $this->account->client_name,
                'organization_id' => self::HOSPITAL_ID, 'organization_name' => $this->account->client_name,
            ];

            return match ($path) {
                '/api/internal/customers/lookup' => Http::response([
                    'email_match' => $account + ['status' => 'active'], 'organization' => null, 'organization_accounts' => [],
                ]),
                '/api/internal/customers/by-ids' => Http::response(['data' => [$account]]),
                '/api/customers/provision' => Http::response($this->provision ?: ['id' => $this->account->id, 'status' => 'exists', 'organization_id' => self::HOSPITAL_ID]),
                default => Http::response([], 404),
            };
        });
    }

    private function asSuper()
    {
        return $this->actingAs($this->superAdmin, 'api');
    }

    /** Create body that attaches the item to the existing account. */
    private function body(array $over = []): array
    {
        return array_merge([
            'asset_type' => 'equipment',
            'item_name' => 'Hematology Analyzer',
            'brand' => 'Sysmex XN-1000',
            'serial_number' => "MCI-SN-{$this->uid}",
            'branch_id' => $this->branch,
            'email' => $this->account->email,
            'mode' => 'attach',
            'attach_client_id' => $this->account->id,
        ], $over);
    }

    private function machine(string $source, array $over = []): int
    {
        return (int) DB::table('machines')->insertGetId(array_merge([
            'client_ID' => $this->account->id, 'category_ID' => $this->categoryId, 'asset_type' => 'equipment',
            'source' => $source, 'machine_name' => "Item {$source}", 'serial_number' => "MCI-{$source}-" . uniqid(),
            'branch_id' => $this->branch, 'status' => 'Active', 'created_at' => now(), 'updated_at' => now(),
        ], $over));
    }

    private function contract(string $code, array $over = []): int
    {
        return (int) DB::table('contracts')->insertGetId(array_merge([
            'contract_code' => $code, 'organization_id' => self::HOSPITAL_ID, 'branch_id' => $this->branch,
            'start_date' => now()->subMonth()->toDateString(), 'end_date' => now()->addYear()->toDateString(),
            'source' => 'manual', 'cms_active' => null, 'created_at' => now(), 'updated_at' => now(),
        ], $over));
    }

    private function ticket(int $machineId): int
    {
        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => "MCI-{$this->uid}-" . random_int(1000, 9999),
            'title' => 'Item ticket', 'description' => 'Test', 'created_by' => $this->account->id,
            'machine_ID' => $machineId, 'is_internal' => 0, 'ticket_type_ID' => 1, 'ticket_status_ID' => 1, 'priority_ID' => 1,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function itemUrl(int $machineId): string
    {
        return "/api/superadmin/customers/items/{$machineId}";
    }

    // ── source tracking ──────────────────────────────────────────────────────

    public function test_backfill_classifies_rows_by_origin(): void
    {
        $client = $this->account->id;
        $cms = $this->machine('crms', ['equipment_uid' => "EQP-{$this->uid}"]);
        $seed = $this->machine('crms', ['asset_type' => 'software', 'serial_number' => "SW-{$client}-LIS"]);
        $manual = $this->machine('crms', ['asset_type' => 'software', 'serial_number' => "SW-{$client}-OIMCCS7R"]);
        $crms = $this->machine('crms', ['serial_number' => "PLAIN-{$this->uid}"]);
        // Another account's SW- prefix is not this client's seed.
        $foreign = $this->machine('crms', ['asset_type' => 'software', 'serial_number' => 'SW-' . ($client + 1) . "-LIS{$this->uid}"]);

        $migration = require database_path('migrations/2026_11_30_000001_add_source_to_machines_table.php');
        $migration->backfill();

        $sources = DB::table('machines')->whereIn('machine_ID', [$cms, $seed, $manual, $crms, $foreign])->pluck('source', 'machine_ID');
        $this->assertSame('cms', $sources[$cms]);
        $this->assertSame('seed', $sources[$seed]);
        $this->assertSame('manual', $sources[$manual]);
        $this->assertSame('crms', $sources[$crms]);
        $this->assertSame('crms', $sources[$foreign]);
    }

    public function test_every_writer_sets_its_own_source(): void
    {
        // Super Admin create.
        $created = $this->asSuper()->postJson('/api/superadmin/customers', $this->body())->assertStatus(201);
        $this->assertSame('manual', DB::table('machines')->where('machine_ID', $created->json('item.machine_id'))->value('source'));

        // CRMS push.
        $this->withHeaders(['X-Internal-Secret' => 'test-secret-0054'])->postJson('/api/internal/crms/machines', ['machines' => [[
            'machine_name' => 'CRMS Unit', 'brand' => 'Acme', 'serial_number' => "CRMS-{$this->uid}",
            'customer_name' => $this->account->client_name, 'customer_email' => $this->account->email, 'branch' => $this->branch,
        ]]])->assertSuccessful();
        $this->assertSame('crms', DB::table('machines')->where('serial_number', "CRMS-{$this->uid}")->value('source'));

        // CMS pull (the service the CMS sync calls).
        $branch = DB::table('branches')->where('slug', $this->branch)->first();
        app(CrmsMachineSyncService::class)->sync([
            'machine_name' => 'CMS Unit', 'brand' => null, 'serial_number' => "CMS-{$this->uid}",
            'customer_name' => $this->account->client_name, 'customer_email' => $this->account->email,
        ], $branch, MachineSource::CMS, [], "EQP-W-{$this->uid}");
        $this->assertSame('cms', DB::table('machines')->where('serial_number', "CMS-{$this->uid}")->value('source'));

        // Starter software seeding (lazy rule and the command share seedMissing).
        $fresh = Client::create(['client_name' => "Seed {$this->uid}", 'email' => "seed.{$this->uid}@example.test", 'contact_number' => '', 'address' => '']);
        $added = app(CustomerAssetService::class)->seedMissing($fresh->id);
        if ($added !== []) {
            $this->assertSame(['seed'], DB::table('machines')->whereIn('serial_number', $added)->distinct()->pluck('source')->all());
        }
    }

    public function test_sync_refuses_an_unknown_source(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        app(CrmsMachineSyncService::class)->sync([
            'machine_name' => 'X', 'serial_number' => 'X', 'customer_name' => 'X', 'customer_email' => 'x@example.test',
        ], null, 'manual');
    }

    // ── contract dates on create ─────────────────────────────────────────────

    public function test_create_without_dates_has_no_contract(): void
    {
        $this->asSuper()->postJson('/api/superadmin/customers', $this->body())
            ->assertStatus(201)
            ->assertJsonPath('item.source', 'manual')
            ->assertJsonPath('item.contract_status', 'none')
            ->assertJsonPath('item.contract_id', null)
            ->assertJsonPath('item.ticket_count', 0);
    }

    public function test_create_needs_both_dates_and_start_before_end(): void
    {
        $this->asSuper()->postJson('/api/superadmin/customers', $this->body(['contract_start_date' => '2026-01-01']))
            ->assertStatus(422)->assertJsonValidationErrors('contract_end_date');
        $this->asSuper()->postJson('/api/superadmin/customers', $this->body(['contract_end_date' => '2026-01-01']))
            ->assertStatus(422)->assertJsonValidationErrors('contract_start_date');
        $this->asSuper()->postJson('/api/superadmin/customers', $this->body(['contract_start_date' => '2026-05-01', 'contract_end_date' => '2026-01-01']))
            ->assertStatus(422)->assertJsonValidationErrors('contract_end_date');
        $this->asSuper()->postJson('/api/superadmin/customers', $this->body([
            'contract_code' => 'cms-X', 'contract_start_date' => '2026-01-01', 'contract_end_date' => '2027-01-01',
        ]))->assertStatus(422)->assertJsonValidationErrors('contract_code');

        $this->assertDatabaseMissing('machines', ['serial_number' => "MCI-SN-{$this->uid}"]);
    }

    public function test_create_with_dates_links_a_manual_contract_with_a_default_code(): void
    {
        $start = now()->subMonth()->toDateString();
        $end = now()->subDay()->toDateString();

        $res = $this->asSuper()->postJson('/api/superadmin/customers', $this->body([
            'contract_start_date' => $start, 'contract_end_date' => $end,
        ]))->assertStatus(201);

        $machineId = $res->json('item.machine_id');
        $res->assertJsonPath('item.contract_code', "MAN-{$machineId}")
            ->assertJsonPath('item.contract_start_date', $start)
            ->assertJsonPath('item.contract_end_date', $end)
            ->assertJsonPath('item.contract_status', 'expired');

        $this->assertDatabaseHas('contracts', [
            'contract_code' => "MAN-{$machineId}", 'source' => 'manual', 'cms_active' => null,
            'branch_id' => $this->branch, 'organization_id' => self::HOSPITAL_ID,
        ]);
    }

    public function test_a_taken_code_is_409_and_leaves_no_machine(): void
    {
        $this->contract("TAKEN-{$this->uid}");

        $this->asSuper()->postJson('/api/superadmin/customers', $this->body([
            'contract_code' => "TAKEN-{$this->uid}", 'contract_start_date' => '2026-01-01', 'contract_end_date' => '2027-01-01',
        ]))->assertStatus(409)->assertJsonPath('code', 'code_taken');

        $this->assertDatabaseMissing('machines', ['serial_number' => "MCI-SN-{$this->uid}"]);
    }

    // ── lists ────────────────────────────────────────────────────────────────

    public function test_lists_carry_source_tickets_and_contract_dates(): void
    {
        $contractId = $this->contract("LIST-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $contractId, 'machine_name' => "Listed {$this->uid}"]);
        $this->machine('manual', ['contract_id' => $contractId]);
        $this->ticket($id);

        $row = collect($this->asSuper()->getJson('/api/superadmin/customers?search=' . urlencode("Listed {$this->uid}"))->assertOk()->json('data'))
            ->firstWhere('machine_id', $id);
        $this->assertSame('manual', $row['source']);
        $this->assertSame(1, $row['ticket_count']);
        $this->assertSame("LIST-{$this->uid}", $row['contract_code']);
        $this->assertNotNull($row['contract_start_date']);
        $this->assertSame(1, $row['contract_shared_count']);
    }

    // ── edit ─────────────────────────────────────────────────────────────────

    public function test_edit_changes_fields_and_a_single_item_contract_follows_the_branch(): void
    {
        $contractId = $this->contract("EDIT-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $contractId]);

        $this->asSuper()->patchJson($this->itemUrl($id), [
            'item_name' => 'Renamed', 'brand' => 'New Brand', 'branch_id' => $this->otherBranch,
            'contract_start_date' => '2026-02-01', 'contract_end_date' => '2028-02-01',
        ])->assertOk()->assertJsonPath('item_name', 'Renamed')->assertJsonPath('branch_id', $this->otherBranch)
            ->assertJsonPath('contract_end_date', '2028-02-01');

        $this->assertDatabaseHas('contracts', ['id' => $contractId, 'branch_id' => $this->otherBranch, 'end_date' => '2028-02-01']);
    }

    public function test_a_shared_contract_keeps_its_branch_and_reports_the_shared_count(): void
    {
        $contractId = $this->contract("SHARE-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $contractId]);
        $this->machine('manual', ['contract_id' => $contractId]);
        $this->machine('manual', ['contract_id' => $contractId]);

        $this->asSuper()->patchJson($this->itemUrl($id), ['branch_id' => $this->otherBranch])
            ->assertOk()->assertJsonPath('contract_shared_count', 2);

        $this->assertDatabaseHas('contracts', ['id' => $contractId, 'branch_id' => $this->branch]);
    }

    public function test_edit_adds_a_contract_to_an_item_without_one(): void
    {
        $id = $this->machine('manual');

        $this->asSuper()->patchJson($this->itemUrl($id), ['contract_start_date' => '2026-01-01', 'contract_end_date' => '2030-01-01'])
            ->assertOk()->assertJsonPath('contract_code', "MAN-{$id}");

        $this->assertDatabaseHas('contracts', ['contract_code' => "MAN-{$id}", 'organization_id' => self::HOSPITAL_ID, 'source' => 'manual']);
    }

    public function test_clearing_both_dates_unlinks_and_deletes_the_empty_contract(): void
    {
        $contractId = $this->contract("CLEAR-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $contractId]);

        $this->asSuper()->patchJson($this->itemUrl($id), ['contract_start_date' => null, 'contract_end_date' => null])
            ->assertOk()->assertJsonPath('contract_status', 'none');

        $this->assertDatabaseMissing('contracts', ['id' => $contractId]);
        $this->assertNull(DB::table('machines')->where('machine_ID', $id)->value('contract_id'));
    }

    public function test_serial_is_locked_by_tickets_and_must_be_unique(): void
    {
        $withTicket = $this->machine('manual');
        $this->ticket($withTicket);
        $free = $this->machine('manual');
        $taken = DB::table('machines')->where('machine_ID', $withTicket)->value('serial_number');

        $this->asSuper()->patchJson($this->itemUrl($withTicket), ['serial_number' => "NEW-{$this->uid}"])
            ->assertStatus(409)->assertJsonPath('code', 'serial_locked');
        $this->asSuper()->patchJson($this->itemUrl($free), ['serial_number' => $taken])
            ->assertStatus(409)->assertJsonPath('code', 'serial_taken');
        $this->asSuper()->patchJson($this->itemUrl($free), ['serial_number' => "NEW-{$this->uid}"])
            ->assertOk()->assertJsonPath('serial_number', "NEW-{$this->uid}");
    }

    public function test_edit_with_a_taken_code_is_409(): void
    {
        $this->contract("OTHER-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $this->contract("MINE-{$this->uid}")]);

        $this->asSuper()->patchJson($this->itemUrl($id), ['contract_code' => "OTHER-{$this->uid}"])
            ->assertStatus(409)->assertJsonPath('code', 'code_taken');
    }

    // ── delete ───────────────────────────────────────────────────────────────

    public function test_delete_removes_the_item_and_its_empty_manual_contract(): void
    {
        $contractId = $this->contract("DEL-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $contractId]);

        $this->asSuper()->deleteJson($this->itemUrl($id))->assertNoContent();

        $this->assertDatabaseMissing('machines', ['machine_ID' => $id]);
        $this->assertDatabaseMissing('contracts', ['id' => $contractId]);
    }

    public function test_delete_keeps_a_contract_that_still_covers_other_items(): void
    {
        $contractId = $this->contract("KEEP-{$this->uid}");
        $id = $this->machine('manual', ['contract_id' => $contractId]);
        $this->machine('manual', ['contract_id' => $contractId]);

        $this->asSuper()->deleteJson($this->itemUrl($id))->assertNoContent();
        $this->assertDatabaseHas('contracts', ['id' => $contractId]);
    }

    public function test_an_item_with_tickets_is_never_deleted(): void
    {
        $id = $this->machine('manual');
        $ticketId = $this->ticket($id);

        $this->asSuper()->deleteJson($this->itemUrl($id))
            ->assertStatus(409)->assertJsonPath('code', 'item_has_tickets')->assertJsonPath('ticket_count', 1);

        $this->assertDatabaseHas('machines', ['machine_ID' => $id]);
        $this->assertDatabaseHas('tickets', ['ticket_ID' => $ticketId]);
    }

    // ── read only items ──────────────────────────────────────────────────────

    public function test_synced_and_starter_items_are_read_only(): void
    {
        foreach (['cms', 'crms', 'seed'] as $source) {
            $id = $this->machine($source);
            $this->asSuper()->patchJson($this->itemUrl($id), ['item_name' => 'Nope'])
                ->assertStatus(409)->assertJsonPath('code', 'item_read_only');
            $this->asSuper()->deleteJson($this->itemUrl($id))
                ->assertStatus(409)->assertJsonPath('code', 'item_read_only');
            $this->assertDatabaseHas('machines', ['machine_ID' => $id, 'machine_name' => "Item {$source}"]);
        }
    }

    public function test_unknown_item_is_404(): void
    {
        $this->asSuper()->patchJson($this->itemUrl(999999999), ['item_name' => 'X'])->assertNotFound();
        $this->asSuper()->deleteJson($this->itemUrl(999999999))->assertNotFound();
    }

    // ── sync takeover ────────────────────────────────────────────────────────

    public function test_cms_sync_takes_over_a_manual_item_and_drops_its_empty_contract(): void
    {
        config([
            'services.cms_ts.base_url' => 'https://cms.test/api/contract/integrations/v1/ts',
            'services.cms_ts.key' => 'test-cms-key',
            'services.internal.secret' => 'test-internal',
        ]);
        Cache::forget(CmsEquipmentSyncService::STATUS_KEY);
        Cache::forget(CmsEquipmentSyncService::CURSOR_KEY);

        $manualContract = $this->contract("MAN-T-{$this->uid}");
        $id = $this->machine('manual', ['serial_number' => "TAKE-{$this->uid}", 'contract_id' => $manualContract]);

        Http::swap(new \Illuminate\Http\Client\Factory());
        Http::fake([
            'cms.test/*' => Http::response(['data' => [[
                'equipment_uid' => "EQP-T-{$this->uid}",
                'customer_uid' => "BP-{$this->uid}",
                'contract_code' => "CTR-T-{$this->uid}",
                'approval_status' => 'Approved',
                'lifecycle_status' => 'active',
                'end_date' => now()->addYear()->toDateString(),
                'sbsi_branch' => $this->branch,
                'updated_at' => '2026-11-30T12:00:00+00:00',
                'equipment' => ['equipment_uid' => "EQP-T-{$this->uid}", 'equipment_name' => 'Taken Over', 'serial_number' => "TAKE-{$this->uid}"],
                'customer' => ['customer_uid' => "BP-{$this->uid}", 'customer_name' => $this->account->client_name, 'customer_email' => $this->account->email],
            ]], 'meta' => ['current_page' => 1, 'last_page' => 1]]),
            'customer-service.test/*' => Http::response(['id' => $this->account->id, 'status' => 'exists'], 200),
            '*' => Http::response(['status' => 'success'], 200),
        ]);
        Log::spy();

        app(CmsEquipmentSyncService::class)->run();

        $machine = DB::table('machines')->where('machine_ID', $id)->first();
        $this->assertSame('cms', $machine->source);
        $cmsContract = DB::table('contracts')->where('contract_code', "CTR-T-{$this->uid}")->first();
        $this->assertNotNull($cmsContract);
        $this->assertSame((int) $cmsContract->id, (int) $machine->contract_id);
        $this->assertDatabaseMissing('contracts', ['id' => $manualContract]);

        Log::shouldHaveReceived('warning')->withArgs(fn ($message, $context = []) => $message === 'Machine sync took over a manually created machine'
            && $context['machine_ID'] === $id && $context['old_contract_id'] === $manualContract && $context['new_source'] === 'cms')->once();
    }

    // ── starter software filter ──────────────────────────────────────────────

    public function test_seed_filter_reads_only_the_source_column(): void
    {
        $client = $this->account->id;
        $adminSoftware = (object) ['source' => 'manual', 'asset_type' => 'software', 'serial_number' => "SW-{$client}-LIS", 'client_ID' => $client];
        $seeded = (object) ['source' => 'seed', 'asset_type' => 'software', 'serial_number' => "SW-{$client}-LIS", 'client_ID' => $client];

        $this->assertNull(CustomerAssetService::seedCode($adminSoftware));
        $this->assertSame('LIS', CustomerAssetService::seedCode($seeded));
        $this->assertSame("(m.source = 'seed')", CustomerAssetService::seededSoftwareSql('m'));

        $manual = $this->machine('manual', ['asset_type' => 'software', 'serial_number' => "SW-{$client}-ABCDEFGH"]);
        $seed = $this->machine('seed', ['asset_type' => 'software', 'serial_number' => "SW-{$client}-HIS"]);
        $counted = DB::table('machines as m')->whereIn('m.machine_ID', [$manual, $seed])
            ->whereRaw('NOT ' . CustomerAssetService::seededSoftwareSql('m'))->pluck('m.machine_ID')->all();
        $this->assertSame([$manual], array_map('intval', $counted));

        $listed = collect($this->asSuper()->getJson('/api/superadmin/customers?per_page=100')->assertOk()->json('data'))
            ->pluck('machine_id')
            ->map(fn ($id) => (int) $id)
            ->all();
        $this->assertContains($manual, $listed);
        $this->assertNotContains($seed, $listed);
    }

    // ── access ───────────────────────────────────────────────────────────────

    public function test_item_routes_need_a_super_admin(): void
    {
        $id = $this->machine('manual');

        $this->patchJson($this->itemUrl($id), ['item_name' => 'X'])->assertUnauthorized();
        $this->deleteJson($this->itemUrl($id))->assertUnauthorized();

        $this->actingAs($this->admin, 'api')->patchJson($this->itemUrl($id), ['item_name' => 'X'])->assertForbidden();
        $this->actingAs($this->admin, 'api')->deleteJson($this->itemUrl($id))->assertForbidden();

        $this->actingAs($this->account, 'api')->patchJson($this->itemUrl($id), ['item_name' => 'X'])->assertForbidden();
        $this->actingAs($this->account, 'api')->deleteJson($this->itemUrl($id))->assertForbidden();

        $this->assertDatabaseHas('machines', ['machine_ID' => $id, 'machine_name' => 'Item manual']);
    }
}
