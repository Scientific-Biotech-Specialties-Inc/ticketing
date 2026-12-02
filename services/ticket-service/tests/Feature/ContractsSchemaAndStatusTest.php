<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Support\ContractStatus;
use Carbon\CarbonImmutable;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Contracts table: the derived status rule (PHP and SQL forms agree), the legacy column backfill
 * with its guarded drop, and contracts:link-organizations.
 */
class ContractsSchemaAndStatusTest extends TestCase
{
    use DatabaseTransactions;

    private string $uid;

    protected function setUp(): void
    {
        parent::setUp();
        $this->uid = substr(uniqid(), -8);
    }

    public static function statusCases(): array
    {
        // today = 2026-06-15
        return [
            'no contract' => [null, 'none'],
            'cms stopped listing it' => [['cms_active' => false, 'start_date' => null, 'end_date' => '2027-01-01'], 'expired'],
            'end date passed' => [['cms_active' => true, 'start_date' => null, 'end_date' => '2026-06-14'], 'expired'],
            'starts later' => [['cms_active' => null, 'start_date' => '2026-07-01', 'end_date' => '2027-07-01'], 'upcoming'],
            'ends in 10 days' => [['cms_active' => true, 'start_date' => null, 'end_date' => '2026-06-25'], 'expiring'],
            'ends today' => [['cms_active' => true, 'start_date' => null, 'end_date' => '2026-06-15'], 'expiring'],
            'ends in exactly 30 days' => [['cms_active' => true, 'start_date' => null, 'end_date' => '2026-07-15'], 'expiring'],
            'ends in 31 days' => [['cms_active' => true, 'start_date' => null, 'end_date' => '2026-07-16'], 'active'],
            'no end date' => [['cms_active' => null, 'start_date' => '2026-01-01', 'end_date' => null], 'active'],
        ];
    }

    /** @dataProvider statusCases */
    public function test_php_and_sql_status_agree(?array $contract, string $expected): void
    {
        $today = CarbonImmutable::parse('2026-06-15');

        $this->assertSame($expected, ContractStatus::for($contract, $today));

        $id = null;
        if ($contract !== null) {
            $id = DB::table('contracts')->insertGetId($contract + [
                'contract_code' => "ST-{$this->uid}-" . md5(json_encode($contract)),
                'source' => 'manual',
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        [$sql, $bindings] = ContractStatus::sql('c', $today);
        $row = DB::query()->fromSub(DB::query()->selectRaw('? as cid', [$id ?? 0]), 'x')
            ->leftJoin('contracts as c', 'c.id', '=', 'x.cid')
            ->selectRaw("({$sql}) as status", $bindings)
            ->first();

        $this->assertSame($expected, $row->status);
    }

    public function test_worst_follows_the_urgency_order(): void
    {
        $this->assertSame('expired', ContractStatus::worst(['active' => 9, 'expired' => 1, 'none' => 1]));
        $this->assertSame('none', ContractStatus::worst(['active' => 3, 'none' => 1, 'upcoming' => 2]));
        $this->assertSame('none', ContractStatus::worst([]));
    }

    public function test_link_organizations_uses_the_hospital_owning_most_machines_and_is_idempotent(): void
    {
        $a = $this->client('a');
        $b = $this->client('b');
        $c = $this->client('c');
        config(['services.customer.url' => 'http://customer-service.test', 'services.internal.secret' => 's']);
        Http::fake(['customer-service.test/api/internal/organizations/for-clients' => Http::response(['data' => [
            ['client_id' => $a->id, 'organization_id' => 41],
            ['client_id' => $b->id, 'organization_id' => 41],
            ['client_id' => $c->id, 'organization_id' => 42],
        ]], 200)]);

        $contractId = DB::table('contracts')->insertGetId([
            'contract_code' => "LINK-{$this->uid}", 'source' => 'cms', 'created_at' => now(), 'updated_at' => now(),
        ]);
        foreach ([$a, $b, $c] as $i => $client) {
            $this->machine($client->id, "LK{$i}-{$this->uid}", $contractId);
        }

        $this->artisan('contracts:link-organizations')->assertSuccessful();
        $this->assertSame(41, (int) DB::table('contracts')->where('id', $contractId)->value('organization_id'));

        DB::table('contracts')->where('id', $contractId)->update(['organization_id' => 99]);
        $this->artisan('contracts:link-organizations')->assertSuccessful();
        $this->assertSame(99, (int) DB::table('contracts')->where('id', $contractId)->value('organization_id'), 'a set hospital is never overwritten');
    }

    /**
     * Schema changes commit immediately in MySQL, so this test restores the final schema and
     * removes its own rows itself instead of relying on the transaction.
     */
    public function test_backfill_links_legacy_rows_and_the_drop_refuses_while_any_is_unlinked(): void
    {
        $drop = require database_path('migrations/2026_11_29_000003_drop_legacy_contract_columns_from_machines.php');
        $create = require database_path('migrations/2026_11_29_000002_create_contracts_table_and_backfill.php');
        $client = $this->client('bf');
        $serials = [];

        DB::commit();
        try {
            $drop->down();
            $this->assertTrue(Schema::hasColumn('machines', 'contract_code'));

            $shared = "BF-{$this->uid}";
            $m1 = $this->legacyMachine($client->id, "BF1-{$this->uid}", ['contract_code' => $shared, 'contract_end_date' => '2026-12-31', 'cms_contract_active' => 1], $serials);
            $m2 = $this->legacyMachine($client->id, "BF2-{$this->uid}", ['contract_code' => $shared, 'contract_end_date' => '2027-03-31', 'cms_contract_active' => 1], $serials);
            $m3 = $this->legacyMachine($client->id, "BF3-{$this->uid}", ['contract_code' => null, 'contract_end_date' => '2026-08-01', 'cms_contract_active' => null], $serials);

            $create->up();

            $sharedContract = DB::table('contracts')->where('contract_code', $shared)->first();
            $this->assertSame('2027-03-31', $sharedContract->end_date);
            $this->assertSame('cms', $sharedContract->source);
            $this->assertEquals(1, $sharedContract->cms_active);
            $this->assertSame((int) $sharedContract->id, (int) DB::table('machines')->where('machine_ID', $m1)->value('contract_id'));
            $this->assertSame((int) $sharedContract->id, (int) DB::table('machines')->where('machine_ID', $m2)->value('contract_id'));
            $own = DB::table('contracts')->where('contract_code', "CMS-M{$m3}")->first();
            $this->assertNotNull($own);
            $this->assertSame((int) $own->id, (int) DB::table('machines')->where('machine_ID', $m3)->value('contract_id'));

            // An unlinked machine with legacy data blocks the drop.
            DB::table('machines')->where('machine_ID', $m3)->update(['contract_id' => null]);
            try {
                $drop->up();
                $this->fail('The drop should refuse while a machine with legacy data is unlinked.');
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString('Refusing to drop legacy contract columns', $e->getMessage());
            }
            $this->assertTrue(Schema::hasColumn('machines', 'contract_code'));

            DB::table('machines')->where('machine_ID', $m3)->update(['contract_id' => $own->id]);
            $drop->up();
            $this->assertFalse(Schema::hasColumn('machines', 'contract_code'));
        } finally {
            if (Schema::hasColumn('machines', 'contract_code')) {
                DB::table('machines')->whereIn('serial_number', $serials)->update(['contract_code' => null, 'contract_end_date' => null, 'cms_contract_active' => null]);
                DB::table('machines')->whereNotNull('contract_code')->whereNull('contract_id')->update(['contract_code' => null, 'contract_end_date' => null, 'cms_contract_active' => null]);
                DB::table('machines')->whereNotNull('contract_end_date')->whereNull('contract_id')->update(['contract_end_date' => null]);
                DB::table('machines')->whereNotNull('cms_contract_active')->whereNull('contract_id')->update(['cms_contract_active' => null]);
                $drop->up();
            }
            $contractIds = DB::table('machines')->whereIn('serial_number', $serials)->pluck('contract_id')->filter()->all();
            DB::table('machines')->whereIn('serial_number', $serials)->delete();
            DB::table('contracts')->whereIn('id', $contractIds)->delete();
            DB::table('clients')->where('id', $client->id)->delete();
            DB::beginTransaction();
        }
    }

    private function client(string $tag): Client
    {
        return Client::create([
            'client_name' => "Contract Test {$tag} {$this->uid}",
            'email' => "ct.{$tag}.{$this->uid}@example.test",
            'contact_number' => '',
            'address' => '',
        ]);
    }

    private function machine(int $clientId, string $serial, ?int $contractId): int
    {
        return (int) DB::table('machines')->insertGetId([
            'client_ID' => $clientId,
            'category_ID' => app(\App\Services\CrmsMachineSyncService::class)->defaultCategoryId(),
            'machine_name' => "Machine {$serial}",
            'serial_number' => $serial,
            'branch_id' => $this->anyBranch(),
            'contract_id' => $contractId,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function legacyMachine(int $clientId, string $serial, array $legacy, array &$serials): int
    {
        $serials[] = $serial;

        return (int) DB::table('machines')->insertGetId($legacy + [
            'client_ID' => $clientId,
            'category_ID' => app(\App\Services\CrmsMachineSyncService::class)->defaultCategoryId(),
            'machine_name' => "Machine {$serial}",
            'serial_number' => $serial,
            'branch_id' => $this->anyBranch(),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function anyBranch(): string
    {
        $slug = DB::table('branches')->value('slug');
        if ($slug) {
            return (string) $slug;
        }
        DB::table('branches')->insert(['slug' => 'ct-branch', 'name' => 'CT Branch', 'code' => 'CT', 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]);

        return 'ct-branch';
    }
}
