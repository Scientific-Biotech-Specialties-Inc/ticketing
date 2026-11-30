<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;
use Ticketing\Auth\Dto\AuthenticatedUserDto;

class BusinessHoursDefaultTest extends TestCase
{
    use RefreshDatabase;

    public function test_business_hours_defaults_to_asia_manila_when_unset(): void
    {
        DB::table('ticket_configurations')->where('key', 'business_hours')->delete();

        $response = $this->getJson('/api/ticket-configurations/business_hours');

        $response->assertStatus(200)
            ->assertJsonPath('key', 'business_hours')
            ->assertJsonPath('value.timezone', 'Asia/Manila')
            ->assertJsonPath('value.enabled', true)
            ->assertJsonPath('value.startTime', '08:00')
            ->assertJsonPath('value.endTime', '17:00')
            ->assertJsonPath('value.workingDays', [1, 2, 3, 4, 5]);

        $holidays = $response->json('value.holidays');
        $this->assertIsArray($holidays);
        $this->assertNotEmpty($holidays);
        $this->assertContains('Christmas Day', array_column($holidays, 'name'));
    }

    public function test_business_hours_validates_and_persists_custom_holidays(): void
    {
        $admin = new AuthenticatedUserDto(['emp_id' => 5, 'role' => 'superadmin']);

        $bad = $this->actingAs($admin)->putJson('/api/ticket-configurations/business_hours', [
            'enabled' => true,
            'timezone' => 'Asia/Manila',
            'startTime' => '08:00',
            'endTime' => '17:00',
            'workingDays' => [1, 2, 3, 4, 5],
            'holidays' => [
                ['date' => '2026-02-30', 'name' => 'Impossible Date'],
            ],
        ]);
        $bad->assertStatus(422);

        $good = $this->actingAs($admin)->putJson('/api/ticket-configurations/business_hours', [
            'enabled' => true,
            'timezone' => 'Asia/Manila',
            'startTime' => '08:00',
            'endTime' => '17:00',
            'workingDays' => [1, 2, 3, 4, 5],
            'holidays' => [
                ['date' => '2026-12-25', 'name' => 'Christmas Day', 'recurring' => true, 'enabled' => true],
                ['date' => '2026-07-15', 'name' => 'Company Founding Day', 'recurring' => false, 'enabled' => true],
            ],
        ]);

        $good->assertStatus(200)
            ->assertJsonCount(2, 'value.holidays')
            ->assertJsonPath('value.holidays.0.name', 'Christmas Day')
            ->assertJsonPath('value.holidays.1.name', 'Company Founding Day');
    }
}
