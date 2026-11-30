<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Tests\Concerns\CreatesCustomerTables;
use Tests\TestCase;

/**
 * Hospital deactivation (soft delete) and permanent delete through the internal endpoints.
 */
class HospitalSoftDeleteTest extends TestCase
{
    use CreatesCustomerTables;

    private const SECRET = 'test-internal-secret-softdelete';

    private int $orgId;
    private int $otherOrgId;
    private int $memberId;

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
        Mail::fake();
        $this->createCustomerTables();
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
        config(['services.internal.secret' => self::SECRET]);

        $this->orgId = $this->org('Typo Hospital', 'typo hospital');
        $this->otherOrgId = $this->org('Makati Med', 'makati med');
        $this->memberId = (int) DB::table('clients')->insertGetId([
            'client_name' => 'Typo Hospital', 'email' => 'admin@typo.test', 'address' => '', 'contact_number' => '',
            'status' => true, 'organization_id' => $this->orgId, 'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('clients_credentials')->insert(['client_id' => $this->memberId, 'password_hash' => 'x', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('refresh_tokens')->insert(['client_id' => $this->memberId, 'token_hash' => str_repeat('a', 64), 'created_at' => now(), 'updated_at' => now()]);
    }

    private function org(string $name, string $key): int
    {
        return (int) DB::table('customer_organizations')->insertGetId([
            'name' => $name, 'normalized_name' => $key, 'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function headers(): array
    {
        return ['X-Internal-Secret' => self::SECRET];
    }

    private function deactivate(int $orgId): void
    {
        $this->withHeaders($this->headers())
            ->patchJson("/api/internal/organizations/{$orgId}/status", ['active' => false])
            ->assertOk()
            ->assertJsonPath('is_active', false);
    }

    public function test_deactivate_and_reactivate_a_hospital_without_touching_its_accounts(): void
    {
        $this->deactivate($this->orgId);
        $this->assertNotNull(DB::table('customer_organizations')->where('id', $this->orgId)->value('deactivated_at'));
        $this->assertTrue((bool) DB::table('clients')->where('id', $this->memberId)->value('status'));

        $this->withHeaders($this->headers())
            ->patchJson("/api/internal/organizations/{$this->orgId}/status", ['active' => true])
            ->assertOk()
            ->assertJsonPath('is_active', true)
            ->assertJsonPath('deactivated_at', null);

        $this->withHeaders($this->headers())
            ->patchJson('/api/internal/organizations/999999/status', ['active' => false])
            ->assertNotFound();
    }

    public function test_deactivated_hospitals_leave_the_picker_and_default_listing_but_stay_findable_by_id(): void
    {
        $this->deactivate($this->orgId);

        $this->withHeaders($this->headers())->getJson('/api/internal/organizations?search=typo')
            ->assertOk()->assertJsonCount(0, 'data');

        $listed = $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', [])
            ->assertOk()->json('data');
        $this->assertSame([$this->otherOrgId], array_column($listed, 'id'));

        $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', ['status' => 'inactive'])
            ->assertOk()
            ->assertJsonPath('data.0.id', $this->orgId)
            ->assertJsonPath('data.0.is_active', false);

        $this->withHeaders($this->headers())->postJson('/api/internal/organizations/directory', ['ids' => [$this->orgId]])
            ->assertOk()
            ->assertJsonPath('data.0.id', $this->orgId);

        $this->withHeaders($this->headers())
            ->getJson('/api/internal/customers/lookup?email=admin@typo.test&organization_id=' . $this->orgId)
            ->assertOk()
            ->assertJsonPath('organization.is_active', false)
            ->assertJsonPath('email_match.organization_active', false);
    }

    public function test_provisioning_into_a_deactivated_hospital_by_id_is_refused(): void
    {
        $this->deactivate($this->orgId);

        $this->withHeaders($this->headers())
            ->postJson('/api/customers/provision', ['client_name' => 'Typo Hospital', 'email' => 'new@typo.test', 'organization_id' => $this->orgId])
            ->assertStatus(409)
            ->assertJsonPath('code', 'hospital_inactive');

        $this->assertDatabaseMissing('clients', ['email' => 'new@typo.test']);
    }

    public function test_an_active_hospital_cannot_be_deleted(): void
    {
        $this->withHeaders($this->headers())
            ->deleteJson("/api/internal/organizations/{$this->orgId}")
            ->assertStatus(409)
            ->assertJsonPath('code', 'hospital_active');

        $this->assertDatabaseHas('customer_organizations', ['id' => $this->orgId]);
        $this->assertDatabaseHas('clients', ['id' => $this->memberId]);
    }

    public function test_a_deactivated_hospital_is_deleted_with_its_accounts(): void
    {
        $this->deactivate($this->orgId);

        $this->withHeaders($this->headers())
            ->deleteJson("/api/internal/organizations/{$this->orgId}")
            ->assertOk()
            ->assertJsonPath('deleted_accounts', 1);

        $this->assertDatabaseMissing('customer_organizations', ['id' => $this->orgId]);
        $this->assertDatabaseMissing('clients', ['id' => $this->memberId]);
        $this->assertDatabaseMissing('clients_credentials', ['client_id' => $this->memberId]);
        $this->assertDatabaseMissing('refresh_tokens', ['client_id' => $this->memberId]);
        $this->assertDatabaseHas('customer_organizations', ['id' => $this->otherOrgId]);

        $this->withHeaders($this->headers())->deleteJson("/api/internal/organizations/{$this->orgId}")->assertNotFound();
    }

    public function test_endpoints_need_the_internal_secret(): void
    {
        $this->patchJson("/api/internal/organizations/{$this->orgId}/status", ['active' => false])->assertStatus(401);
        $this->deleteJson("/api/internal/organizations/{$this->orgId}")->assertStatus(401);
    }
}
