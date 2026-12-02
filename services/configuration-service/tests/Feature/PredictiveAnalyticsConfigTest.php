<?php

namespace Tests\Feature;

use App\Events\PredictiveAnalyticsConfigUpdated;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Tests\TestCase;
use Ticketing\Auth\Dto\AuthenticatedUserDto;

/**
 * Predictive analytics toggle in configuration-service: public read, admin/superadmin write & reset,
 * validation, audit logging, and real-time broadcast event.
 */
class PredictiveAnalyticsConfigTest extends TestCase
{
    use RefreshDatabase;

    private function staff(string $role, int $empId = 5): AuthenticatedUserDto
    {
        return new AuthenticatedUserDto(['emp_id' => $empId, 'role' => $role]);
    }

    private function customer(): AuthenticatedUserDto
    {
        return new AuthenticatedUserDto(['client_ID' => 9001, 'client_id' => 9001, 'id' => 9001, 'role' => 'customer']);
    }

    public function test_defaults_to_enabled_and_is_publicly_readable(): void
    {
        DB::table('ticket_configurations')->where('key', 'predictive_analytics')->delete();

        $this->getJson('/api/ticket-configurations/predictive-analytics')
            ->assertOk()
            ->assertJson([
                'key' => 'predictive_analytics',
                'enabled' => true,
                'value' => ['enabled' => true],
            ]);

        $this->getJson('/api/ticket-configurations/predictive_analytics')
            ->assertOk()
            ->assertJsonPath('value.enabled', true);
    }

    public function test_unauthenticated_and_non_admin_writes_are_rejected(): void
    {
        $this->putJson('/api/ticket-configurations/predictive-analytics', ['enabled' => false])
            ->assertStatus(401);

        $this->actingAs($this->customer())
            ->putJson('/api/ticket-configurations/predictive-analytics', ['enabled' => false])
            ->assertStatus(403);

        $this->actingAs($this->staff('cs'))
            ->putJson('/api/ticket-configurations/predictive-analytics', ['enabled' => false])
            ->assertStatus(403);
    }

    public function test_superadmin_and_admin_can_toggle_and_reset_predictive_analytics(): void
    {
        Event::fake([PredictiveAnalyticsConfigUpdated::class]);

        $this->actingAs($this->staff('superadmin'))
            ->putJson('/api/ticket-configurations/predictive-analytics', ['enabled' => false])
            ->assertOk()
            ->assertJson([
                'key' => 'predictive_analytics',
                'enabled' => false,
                'value' => ['enabled' => false],
            ]);

        Event::assertDispatched(PredictiveAnalyticsConfigUpdated::class, function ($event) {
            return ($event->config['enabled'] ?? null) === false;
        });

        $this->getJson('/api/ticket-configurations/predictive-analytics')
            ->assertOk()
            ->assertJsonPath('enabled', false);

        // Admin can also re-enable it.
        $this->actingAs($this->staff('admin'))
            ->putJson('/api/ticket-configurations/predictive_analytics', ['enabled' => true])
            ->assertOk()
            ->assertJsonPath('enabled', true);

        // Reset restores default (enabled: true).
        $this->actingAs($this->staff('superadmin'))
            ->putJson('/api/ticket-configurations/predictive-analytics', ['enabled' => false])
            ->assertOk();

        $this->actingAs($this->staff('superadmin'))
            ->postJson('/api/ticket-configurations/predictive-analytics/reset')
            ->assertOk()
            ->assertJsonPath('value.enabled', true);
    }

    public function test_validation_rejects_missing_or_non_boolean_enabled_flag(): void
    {
        $this->actingAs($this->staff('superadmin'))
            ->putJson('/api/ticket-configurations/predictive-analytics', [])
            ->assertStatus(422)
            ->assertJsonValidationErrors('enabled');

        $this->actingAs($this->staff('superadmin'))
            ->putJson('/api/ticket-configurations/predictive-analytics', ['enabled' => 'maybe'])
            ->assertStatus(422)
            ->assertJsonValidationErrors('enabled');
    }
}
