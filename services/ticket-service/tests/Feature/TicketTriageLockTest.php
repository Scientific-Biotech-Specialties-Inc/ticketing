<?php

namespace Tests\Feature;

use App\Events\TicketChanged;
use App\Models\Employee;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Tests\TestCase;
use Ticketing\Auth\Triage\TicketTriageLockStore;

class TicketTriageLockTest extends TestCase
{
    use DatabaseTransactions;

    private Employee $csAva;
    private Employee $csShelley;
    private int $ticketId;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();

        DB::table('branches')->updateOrInsert(
            ['slug' => 'sbsi-makati-branch'],
            ['name' => 'SBSI Makati Branch', 'code' => 'MKT', 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]
        );
        $makatiId = (int) DB::table('branches')->where('slug', 'sbsi-makati-branch')->value('id');

        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 1], ['status_name' => 'Open']);
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 4], ['status_name' => 'Closed']);
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => 9], ['status_name' => 'Cancelled']);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 2], ['priority_name' => 'Medium', 'color_code' => '#f59e0b']);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 3], ['priority_name' => 'High', 'color_code' => '#ef4444']);
        DB::table('problem_categories')->updateOrInsert(['problem_category_ID' => 1], ['category_name' => 'Hardware Issue', 'is_active' => 1, 'updated_at' => now()]);
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 2], ['type_name' => 'External', 'created_at' => now(), 'updated_at' => now()]);

        $this->csAva = $this->createCsEmployee(99001, 'Ava', 'Santos', 'ava.locktest@example.com', $makatiId);
        $this->csShelley = $this->createCsEmployee(99002, 'Shelley', 'Sesante', 'shelley.locktest@example.com', $makatiId);

        $clientId = DB::table('clients')->insertGetId([
            'client_name' => 'Makati Med',
            'email' => 'makati.locktest.' . uniqid() . '@example.com',
            'contact_number' => '09170000001',
            'address' => 'Makati City',
            'status' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->ticketId = (int) DB::table('tickets')->insertGetId([
            'title' => 'Triage Lock Test Ticket',
            'description' => 'Concurrent CS triage lock test.',
            'created_by' => $clientId,
            'ticket_status_ID' => 1,
            'priority_ID' => 2,
            'problem_category_ID' => 1,
            'ticket_type_ID' => 2,
            'branch_id' => 'sbsi-makati-branch',
            'is_internal' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function createCsEmployee(int $empId, string $firstName, string $lastName, string $email, int $branchId): Employee
    {
        DB::table('employees')->updateOrInsert(
            ['emp_id' => $empId],
            [
                'first_name' => $firstName,
                'last_name' => $lastName,
                'email' => $email,
                'role' => 'customer service',
                'department' => 'Customer Service',
                'branch' => 'SBSI Makati Branch',
                'branch_id' => $branchId,
                'is_active' => 1,
                'is_ticketing_employee' => 1,
                'password_hash' => 'secret',
            ]
        );

        return Employee::findOrFail($empId);
    }

    public function test_acquire_conflict_refresh_release_and_cs_incoming_annotation(): void
    {
        // Ava acquires the triage lock.
        $res = $this->actingAs($this->csAva, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/triage-lock");

        $res->assertStatus(200)
            ->assertJsonPath('triage_lock.emp_id', 99001)
            ->assertJsonPath('triage_lock.name', 'Ava Santos');

        Event::assertDispatched(TicketChanged::class, function (TicketChanged $e) {
            return ($e->payload['action'] ?? null) === 'triage_lock_changed'
                && (int) ($e->payload['ticket_id'] ?? 0) === $this->ticketId
                && (int) ($e->payload['triage_lock']['emp_id'] ?? 0) === 99001;
        });

        // CS Incoming annotates the row with the active triage lock.
        $incoming = $this->actingAs($this->csShelley, 'api')
            ->getJson('/api/cs-incoming?scope=incoming&tab=open&forceRefresh=1');
        $incoming->assertStatus(200);
        $row = collect($incoming->json('data'))->firstWhere('ticket_ID', $this->ticketId);
        $this->assertNotNull($row);
        $this->assertSame(99001, $row['triage_lock']['emp_id'] ?? null);
        $this->assertSame('Ava Santos', $row['triage_lock']['name'] ?? null);

        // Shelley cannot acquire the lock while Ava holds it.
        $conflict = $this->actingAs($this->csShelley, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/triage-lock");
        $conflict->assertStatus(409)
            ->assertJsonPath('code', 'TICKET_TRIAGE_LOCKED')
            ->assertJsonPath('triage_lock.emp_id', 99001);

        // Ava can refresh her own lock.
        $refresh = $this->actingAs($this->csAva, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/triage-lock");
        $refresh->assertStatus(200)
            ->assertJsonPath('triage_lock.emp_id', 99001);

        // Shelley cannot release Ava's lock.
        $shelleyRelease = $this->actingAs($this->csShelley, 'api')
            ->deleteJson("/api/tickets/{$this->ticketId}/triage-lock");
        $shelleyRelease->assertStatus(200)->assertJsonPath('released', false);

        // Ava releases the lock, and Shelley can acquire it immediately.
        $avaRelease = $this->actingAs($this->csAva, 'api')
            ->deleteJson("/api/tickets/{$this->ticketId}/triage-lock");
        $avaRelease->assertStatus(200)->assertJsonPath('released', true);

        $shelleyAcquire = $this->actingAs($this->csShelley, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/triage-lock");
        $shelleyAcquire->assertStatus(200)
            ->assertJsonPath('triage_lock.emp_id', 99002);
    }

    public function test_expired_triage_lock_can_be_claimed_by_another_cs_agent(): void
    {
        DB::table('ticket_triage_locks')->insert([
            'ticket_id' => $this->ticketId,
            'locked_by' => 99001,
            'locked_by_name' => 'Ava Santos',
            'locked_at' => now()->subMinutes(10),
            'expires_at' => now()->subMinute(),
        ]);

        $res = $this->actingAs($this->csShelley, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/triage-lock");

        $res->assertStatus(200)
            ->assertJsonPath('triage_lock.emp_id', 99002)
            ->assertJsonPath('triage_lock.name', 'Shelley Sesante');
    }

    public function test_cs_mutations_fail_with_409_when_locked_by_other_agent_or_stale(): void
    {
        $this->actingAs($this->csAva, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/triage-lock")
            ->assertStatus(200);

        // Shelley tries to close, reclassify, and cancel while Ava holds the lock.
        $this->actingAs($this->csShelley, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/close", ['remarks' => 'Resolved directly'])
            ->assertStatus(409)
            ->assertJsonPath('code', 'TICKET_TRIAGE_LOCKED');

        $this->actingAs($this->csShelley, 'api')
            ->patchJson("/api/tickets/{$this->ticketId}/classification", ['priority_ID' => 3])
            ->assertStatus(409)
            ->assertJsonPath('code', 'TICKET_TRIAGE_LOCKED');

        $this->actingAs($this->csShelley, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/cancel", ['reason' => 'Duplicate ticket'])
            ->assertStatus(409)
            ->assertJsonPath('code', 'TICKET_TRIAGE_LOCKED');

        // Stale expected_updated_at check returns 409 TICKET_STALE.
        $this->actingAs($this->csAva, 'api')
            ->patchJson("/api/tickets/{$this->ticketId}/classification", [
                'priority_ID' => 3,
                'expected_updated_at' => now()->subHour()->toIso8601String(),
            ])
            ->assertStatus(409)
            ->assertJsonPath('code', 'TICKET_STALE');

        // Ava resolves the ticket cleanly and the lock clears.
        $ticketUpdatedAt = DB::table('tickets')->where('ticket_ID', $this->ticketId)->value('updated_at');
        $store = app(TicketTriageLockStore::class);
        $this->assertNotNull($store->activeLockFor($this->ticketId));

        $this->actingAs($this->csAva, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/cancel", [
                'reason' => 'Duplicate entry confirmed',
                'expected_updated_at' => \Carbon\Carbon::parse($ticketUpdatedAt)->toIso8601String(),
            ])
            ->assertSuccessful();

        $this->assertNull($store->activeLockFor($this->ticketId));
    }
}
