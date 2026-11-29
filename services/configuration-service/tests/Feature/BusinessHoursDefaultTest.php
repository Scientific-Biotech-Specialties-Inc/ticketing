<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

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
    }
}
