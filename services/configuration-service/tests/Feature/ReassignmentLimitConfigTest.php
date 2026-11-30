<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;
use Ticketing\Auth\Dto\AuthenticatedUserDto;

/**
 * The reassignment request limit is stored alongside the reopen and auto-close windows.
 */
class ReassignmentLimitConfigTest extends TestCase
{
    use RefreshDatabase;

    private function superAdmin(): AuthenticatedUserDto
    {
        return new AuthenticatedUserDto(['emp_id' => 5, 'role' => 'superadmin']);
    }

    public function test_limit_defaults_to_off_with_three_requests(): void
    {
        DB::table('ticket_configurations')->where('key', 'windows')->delete();

        $this->getJson('/api/ticket-configurations/windows')
            ->assertStatus(200)
            ->assertJsonPath('value.reassignmentLimitEnabled', false)
            ->assertJsonPath('value.maxReassignmentRequests', 3);
    }

    public function test_superadmin_can_save_the_limit_without_touching_other_windows(): void
    {
        $this->actingAs($this->superAdmin())
            ->putJson('/api/ticket-configurations/windows', ['reopenWindowDays' => 5])
            ->assertStatus(200);

        $this->actingAs($this->superAdmin())
            ->putJson('/api/ticket-configurations/windows', [
                'reassignmentLimitEnabled' => true,
                'maxReassignmentRequests' => 2,
            ])
            ->assertStatus(200)
            ->assertJsonPath('value.reassignmentLimitEnabled', true)
            ->assertJsonPath('value.maxReassignmentRequests', 2)
            ->assertJsonPath('value.reopenWindowDays', 5);

        $this->getJson('/api/ticket-configurations/windows')
            ->assertJsonPath('value.reassignmentLimitEnabled', true)
            ->assertJsonPath('value.maxReassignmentRequests', 2);
    }

    public function test_limit_must_be_a_whole_number_from_one_to_one_hundred(): void
    {
        foreach ([0, -1, 101, 1.5, 'abc'] as $bad) {
            $this->actingAs($this->superAdmin())
                ->putJson('/api/ticket-configurations/windows', ['maxReassignmentRequests' => $bad])
                ->assertStatus(422)
                ->assertJsonValidationErrors('maxReassignmentRequests');
        }
    }
}
