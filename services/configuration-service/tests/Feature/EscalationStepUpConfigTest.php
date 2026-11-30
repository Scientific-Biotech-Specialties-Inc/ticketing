<?php

namespace Tests\Feature;

use Illuminate\Database\Schema\Blueprint;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;
use Ticketing\Auth\Dto\AuthenticatedUserDto;

/**
 * The escalation_step_up section: defaults keyed by priority id on first use, superadmin only
 * writes, and validation of minutes, clock, reminder percent, branches and priorities.
 */
class EscalationStepUpConfigTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        // Shared tables owned by ticket-service; the in memory test database needs its own copy.
        Schema::create('ticket_priorities', function (Blueprint $table) {
            $table->integer('priority_ID')->primary();
            $table->string('priority_name');
        });
        Schema::create('branches', function (Blueprint $table) {
            $table->integer('id')->primary();
            $table->string('name');
        });
        DB::table('ticket_priorities')->insert([
            ['priority_ID' => 1, 'priority_name' => 'Low'],
            ['priority_ID' => 2, 'priority_name' => 'Medium'],
            ['priority_ID' => 3, 'priority_name' => 'High'],
            ['priority_ID' => 4, 'priority_name' => 'Critical'],
        ]);
        DB::table('branches')->insert([['id' => 1, 'name' => 'Main'], ['id' => 2, 'name' => 'North']]);
    }

    private function superadmin(): AuthenticatedUserDto
    {
        return new AuthenticatedUserDto(['emp_id' => 5, 'role' => 'superadmin']);
    }

    private function valid(array $over = []): array
    {
        return array_replace_recursive([
            'enabled' => true,
            'reminder_percent' => 75,
            'priorities' => ['3' => ['minutes' => 240, 'clock' => 'wall']],
            'fallback' => ['minutes' => 480, 'clock' => 'business'],
            'branches' => ['2' => ['enabled' => true, 'priorities' => ['3' => ['minutes' => 120, 'clock' => 'wall']]]],
        ], $over);
    }

    // AC-2
    public function test_defaults_are_resolved_to_priority_ids_and_persisted_once(): void
    {
        $value = $this->getJson('/api/ticket-configurations/escalation_step_up')->assertOk()->json('value');

        $this->assertTrue($value['enabled']);
        $this->assertSame(75, $value['reminder_percent']);
        $this->assertSame(['minutes' => 60, 'clock' => 'wall'], $value['priorities']['4']);
        $this->assertSame(['minutes' => 240, 'clock' => 'wall'], $value['priorities']['3']);
        $this->assertSame(['minutes' => 480, 'clock' => 'business'], $value['priorities']['2']);
        $this->assertSame(['minutes' => 1440, 'clock' => 'business'], $value['priorities']['1']);
        $this->assertSame(['minutes' => 480, 'clock' => 'business'], $value['fallback']);
        $this->assertTrue(DB::table('ticket_configurations')->where('key', 'escalation_step_up')->exists());

        // Renaming a priority later never recomputes the stored ids.
        DB::table('ticket_priorities')->where('priority_ID', 4)->update(['priority_name' => 'Urgent']);
        $again = $this->getJson('/api/ticket-configurations/escalation_step_up')->json('value');
        $this->assertSame(['minutes' => 60, 'clock' => 'wall'], $again['priorities']['4']);
    }

    // AC-3, AC-4
    public function test_superadmin_saves_system_values_and_branch_overrides(): void
    {
        $this->actingAs($this->superadmin())
            ->putJson('/api/ticket-configurations/escalation_step_up', $this->valid())
            ->assertOk();

        $value = $this->getJson('/api/ticket-configurations/escalation_step_up')->json('value');
        $this->assertSame(['minutes' => 240, 'clock' => 'wall'], $value['priorities']['3']);
        $this->assertSame(['minutes' => 120, 'clock' => 'wall'], $value['branches']['2']['priorities']['3']);
        $this->assertTrue($value['branches']['2']['enabled']);
    }

    // AC-3
    public function test_validation_rejects_bad_minutes_clock_percent_branch_and_priority(): void
    {
        $cases = [
            'priorities.3.minutes' => $this->valid(['priorities' => ['3' => ['minutes' => 0]]]),
            'priorities.3.clock' => $this->valid(['priorities' => ['3' => ['clock' => 'lunar']]]),
            'fallback.minutes' => $this->valid(['fallback' => ['minutes' => 20000]]),
            'reminder_percent' => $this->valid(['reminder_percent' => 30]),
            'branches.99' => $this->valid(['branches' => ['99' => ['enabled' => true, 'priorities' => []]]]),
            'priorities.77' => $this->valid(['priorities' => ['77' => ['minutes' => 60, 'clock' => 'wall']]]),
        ];

        foreach ($cases as $field => $payload) {
            $response = $this->actingAs($this->superadmin())
                ->putJson('/api/ticket-configurations/escalation_step_up', $payload)
                ->assertStatus(422);
            $this->assertArrayHasKey($field, $response->json('errors'), $field);
        }
    }

    // AC-3
    public function test_only_admins_write_and_reset_returns_the_defaults(): void
    {
        $this->putJson('/api/ticket-configurations/escalation_step_up', $this->valid())->assertStatus(401);
        $this->actingAs(new AuthenticatedUserDto(['client_id' => 9001, 'id' => 9001, 'role' => 'customer']))
            ->putJson('/api/ticket-configurations/escalation_step_up', $this->valid())
            ->assertStatus(403);

        $this->actingAs($this->superadmin())->putJson('/api/ticket-configurations/escalation_step_up', $this->valid(['enabled' => false]))->assertOk();
        $value = $this->actingAs($this->superadmin())
            ->postJson('/api/ticket-configurations/escalation_step_up/reset')
            ->assertOk()
            ->json('value');

        $this->assertTrue($value['enabled']);
        $this->assertSame(['minutes' => 60, 'clock' => 'wall'], $value['priorities']['4']);
    }
}
