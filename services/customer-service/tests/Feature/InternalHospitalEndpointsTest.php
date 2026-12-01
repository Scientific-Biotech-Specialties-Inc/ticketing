<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Models\ClientCredential;
use App\Models\RefreshToken;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Laravel\Passport\Client as PassportClient;
use Tests\Concerns\CreatesCustomerTables;
use Tests\TestCase;

/**
 * Internal hospital endpoints (scope lookup, directory, account status) and the lockout of
 * deactivated accounts at every sign in path.
 */
class InternalHospitalEndpointsTest extends TestCase
{
    use CreatesCustomerTables;

    private const SECRET = 'test-internal-secret-0053';

    private int $orgId;
    private Client $one;
    private Client $two;
    private Client $gone;
    private Client $loner;

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
        Mail::fake();
        $this->createCustomerTables();
        $this->createTokenTables();
        config(['services.internal.secret' => self::SECRET]);

        $this->orgId = (int) DB::table('customer_organizations')->insertGetId([
            'name' => "St. Luke's", 'normalized_name' => 'st luke s', 'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('customer_organizations')->insert([
            'name' => 'Makati Med', 'normalized_name' => 'makati med', 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->gone = $this->client('gone@stlukes.test', $this->orgId, false, '2026-01-01');
        $this->one = $this->client('one@stlukes.test', $this->orgId, true, '2026-02-01');
        $this->two = $this->client('two@stlukes.test', $this->orgId, true, '2026-03-01');
        $this->loner = $this->client('loner@clinic.test', null, true, '2026-01-01');
    }

    private function headers(): array
    {
        return ['X-Internal-Secret' => self::SECRET];
    }

    private function client(string $email, ?int $orgId, bool $active, string $created): Client
    {
        $id = DB::table('clients')->insertGetId([
            'client_name' => $orgId ? "St. Luke's" : 'Loner Clinic', 'email' => $email, 'address' => '', 'contact_number' => '',
            'status' => $active, 'organization_id' => $orgId, 'created_at' => $created, 'updated_at' => $created,
        ]);

        return Client::findOrFail($id);
    }

    private function createTokenTables(): void
    {
        if (!Schema::hasTable('password_reset_otps')) {
            (require base_path('database/migrations/2026_05_18_000001_create_password_reset_otps_table.php'))->up();
        }
        if (!Schema::hasTable('refresh_tokens')) {
            Schema::create('refresh_tokens', function ($table) {
                $table->id();
                $table->unsignedBigInteger('client_id')->nullable();
                $table->unsignedBigInteger('employee_id')->nullable();
                $table->string('token_hash', 64)->unique();
                $table->boolean('is_revoked')->default(false);
                $table->timestamp('expires_at')->nullable();
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('oauth_access_tokens')) {
            Schema::create('oauth_access_tokens', function ($table) {
                $table->string('id', 100)->primary();
                $table->unsignedBigInteger('user_id')->nullable()->index();
                $table->unsignedBigInteger('client_id');
                $table->string('name')->nullable();
                $table->text('scopes')->nullable();
                $table->boolean('revoked');
                $table->timestamps();
                $table->dateTime('expires_at')->nullable();
            });
        }
        if (!Schema::hasTable('oauth_clients')) {
            Schema::create('oauth_clients', function ($table) {
                $table->id();
                $table->unsignedBigInteger('user_id')->nullable()->index();
                $table->string('name');
                $table->string('secret', 100)->nullable();
                $table->string('provider')->nullable();
                $table->text('redirect');
                $table->boolean('personal_access_client');
                $table->boolean('password_client');
                $table->boolean('revoked');
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('oauth_personal_access_clients')) {
            Schema::create('oauth_personal_access_clients', function ($table) {
                $table->id();
                $table->unsignedBigInteger('client_id');
                $table->timestamps();
            });
        }
        if (DB::table('oauth_personal_access_clients')->count() === 0) {
            $passportClient = PassportClient::create([
                'name' => 'Test Personal Access Client', 'secret' => Str::random(40), 'redirect' => 'http://localhost',
                'personal_access_client' => true, 'password_client' => false, 'revoked' => false,
            ]);
            DB::table('oauth_personal_access_clients')->insert(['client_id' => $passportClient->id, 'created_at' => now(), 'updated_at' => now()]);
        }
    }

    public function test_every_internal_route_needs_the_secret(): void
    {
        $this->getJson("/api/internal/customers/{$this->one->id}/hospital")->assertStatus(401);
        $this->postJson('/api/internal/organizations/for-clients', ['client_ids' => [1]])->assertStatus(401);
        $this->postJson('/api/internal/organizations/directory', [])->assertStatus(401);
        $this->patchJson("/api/internal/customers/{$this->one->id}/status", ['active' => false])->assertStatus(401);
    }

    public function test_hospital_lookup_lists_every_member_and_unlinked_accounts_have_none(): void
    {
        $res = $this->withHeaders($this->headers())->getJson("/api/internal/customers/{$this->two->id}/hospital")->assertOk();
        $res->assertJsonPath('organization_id', $this->orgId)->assertJsonPath('organization_name', "St. Luke's");
        $this->assertSame([$this->gone->id, $this->one->id, $this->two->id], array_column($res->json('members'), 'client_id'));
        $this->assertFalse($res->json('members.0.status'));

        $this->withHeaders($this->headers())->getJson("/api/internal/customers/{$this->loner->id}/hospital")
            ->assertOk()->assertJsonPath('organization_id', null)->assertJsonPath('members', []);
        $this->withHeaders($this->headers())->getJson('/api/internal/customers/999999/hospital')->assertNotFound();
    }

    public function test_for_clients_maps_accounts_to_hospitals(): void
    {
        $rows = collect($this->withHeaders($this->headers())
            ->postJson('/api/internal/organizations/for-clients', ['client_ids' => [$this->one->id, $this->loner->id]])
            ->assertOk()->json('data'))->pluck('organization_id', 'client_id');

        $this->assertSame($this->orgId, $rows[$this->one->id]);
        $this->assertNull($rows[$this->loner->id]);
        $this->withHeaders($this->headers())->postJson('/api/internal/organizations/for-clients', ['client_ids' => 'x'])->assertStatus(422);
    }

    public function test_directory_pages_hospitals_with_the_primary_email_and_finds_secondary_emails(): void
    {
        $res = $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', ['page' => 1, 'per_page' => 10])->assertOk();
        $this->assertSame(['Makati Med', "St. Luke's"], array_column($res->json('data'), 'name'));
        $stLukes = $res->json('data.1');
        $this->assertSame('one@stlukes.test', $stLukes['primary_email'], 'oldest active, not the older inactive one');
        $this->assertSame(3, $stLukes['user_count']);

        $found = $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', ['search' => 'two@stlukes'])->assertOk();
        $this->assertSame([$this->orgId], array_column($found->json('data'), 'id'));

        $scoped = $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', ['ids' => []])->assertOk();
        $this->assertSame([], $scoped->json('data'));
    }

    public function test_directory_sorts_by_recently_added_and_by_name_both_ways(): void
    {
        DB::table('customer_organizations')->insert([
            'name' => 'Asian Hospital', 'normalized_name' => 'asian hospital',
            'created_at' => now()->addMinute(), 'updated_at' => now()->addMinute(),
        ]);

        $names = fn (array $body) => array_column(
            $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', $body)->assertOk()->json('data'),
            'name'
        );

        $this->assertSame(['Asian Hospital', 'Makati Med', "St. Luke's"], $names([]), 'default stays A to Z');
        $this->assertSame(['Asian Hospital', 'Makati Med', "St. Luke's"], $names(['sort' => 'name_asc']));
        $this->assertSame(["St. Luke's", 'Makati Med', 'Asian Hospital'], $names(['sort' => 'name_desc']));
        // Newest first; St. Luke's and Makati Med share a timestamp, so the later id comes first.
        $this->assertSame(['Asian Hospital', 'Makati Med', "St. Luke's"], $names(['sort' => 'recent']));

        $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', ['sort' => 'oldest'])->assertStatus(422);
    }

    public function test_deactivating_revokes_tokens_and_locks_every_sign_in_path_until_reactivated(): void
    {
        $password = 'ValidPassword123!';
        ClientCredential::create(['client_id' => $this->two->id, 'password_hash' => Hash::make($password), 'password_change_at' => Carbon::now()]);
        $this->two->createToken('test');
        $rawRefresh = Str::random(80);
        RefreshToken::create(['client_id' => $this->two->id, 'token_hash' => hash('sha256', $rawRefresh), 'is_revoked' => false, 'expires_at' => now()->addDays(7)]);

        $this->withHeaders($this->headers())->patchJson("/api/internal/customers/{$this->two->id}/status", ['active' => false])
            ->assertOk()->assertJsonPath('status', false)->assertJsonPath('is_last_active', false)->assertJsonPath('organization_id', $this->orgId);

        $this->assertSame(0, DB::table('oauth_access_tokens')->where('user_id', $this->two->id)->count());
        $this->assertSame(0, RefreshToken::where('client_id', $this->two->id)->count());

        $login = $this->postJson('/api/login', ['email' => $this->two->email, 'password' => $password]);
        $this->assertNotSame(200, $login->status());
        $this->assertSame('Wrong username or password', $login->json('message'));

        $forgot = $this->postJson('/api/forgot-password', ['email' => $this->two->email]);
        $neutral = $this->postJson('/api/forgot-password', ['email' => 'nobody@nowhere.test']);
        $this->assertSame($neutral->status(), $forgot->status(), 'same reply as an unknown email');
        $this->assertSame($neutral->json('message'), $forgot->json('message'));
        $this->assertSame(0, DB::table('password_reset_otps')->where('email', $this->two->email)->count());

        $this->withHeaders($this->headers())->patchJson("/api/internal/customers/{$this->two->id}/status", ['active' => true])->assertOk();
        $this->postJson('/api/login', ['email' => $this->two->email, 'password' => $password])->assertOk();
    }

    public function test_refresh_is_refused_for_a_deactivated_account(): void
    {
        $raw = Str::random(80);
        RefreshToken::create(['client_id' => $this->gone->id, 'token_hash' => hash('sha256', $raw), 'is_revoked' => false, 'expires_at' => now()->addDays(7)]);

        $this->call('POST', '/api/auth/refresh', [], ['refresh_token' => $raw], [], ['HTTP_ACCEPT' => 'application/json'])->assertStatus(401);
    }

    public function test_deactivating_the_last_active_account_says_so(): void
    {
        $this->withHeaders($this->headers())->patchJson("/api/internal/customers/{$this->one->id}/status", ['active' => false])
            ->assertOk()->assertJsonPath('is_last_active', false);
        $this->withHeaders($this->headers())->patchJson("/api/internal/customers/{$this->two->id}/status", ['active' => false])
            ->assertOk()->assertJsonPath('is_last_active', true);
    }
}
