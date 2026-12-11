<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Services\TicketConfigurationService;
use App\Services\TicketService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * A reopened ticket goes back to Customer Service as In Progress with no assignee. Until CS
 * assigns someone again the customer may cancel it, just like a new ticket nobody picked up.
 */
class CustomerCancelReopenedTicketTest extends TestCase
{
    use DatabaseTransactions;

    private const CACHE_KEY = 'ticket:config:transitions';

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
        Cache::put(self::CACHE_KEY, TicketConfigurationService::DEFAULT_TRANSITIONS, 300);
    }

    protected function tearDown(): void
    {
        Cache::forget(self::CACHE_KEY);
        parent::tearDown();
    }

    private function employeeId(): int
    {
        return (int) (DB::table('employees')->value('emp_id') ?? 1);
    }

    /** An In Progress (CS-owned) ticket with no current assignee. */
    private function createCsHeldTicket(): int
    {
        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'REOPEN-CANCEL-' . uniqid(),
            'title' => 'Reopened cancel',
            'description' => 'Reopened cancel',
            'problem_category_ID' => (int) DB::table('problem_categories')->value('problem_category_ID'),
            'created_by' => (int) (DB::table('clients')->value('id') ?? 1),
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_IN_PROGRESS,
            'in_progress_owner' => TicketStateMachine::OWNER_CS,
            'assigned_to' => null,
            'is_internal' => 0,
            'created_at' => now()->subDays(3),
            'updated_at' => now(),
        ]);
    }

    private function addAssignment(int $ticketId, string $status, \DateTimeInterface $at, ?\DateTimeInterface $completedAt = null): void
    {
        DB::table('ticket_assignments')->insert([
            'ticket_ID' => $ticketId,
            'employee_ID' => $this->employeeId(),
            'assigned_by' => $this->employeeId(),
            'assignment_status' => $status,
            'assigned_at' => $at,
            'completed_at' => $completedAt,
            'created_at' => $at,
            'updated_at' => $at,
        ]);
    }

    private function addReopen(int $ticketId, \DateTimeInterface $at): void
    {
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $ticketId,
            'action_type' => 'reopen',
            'event_type' => 'reopen',
            'action_by_ID' => (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('created_by'),
            'actor_type' => 'customer',
            'actor_role' => 'customer',
            'before_state' => json_encode(['state' => 'Resolved']),
            'after_state' => json_encode(['state' => 'In Progress (CS-owned)']),
            'details' => json_encode(['reason' => 'Still failing']),
            'is_system' => 0,
            'is_internal' => 0,
            'created_at' => $at,
        ]);
    }

    private function customerFor(int $ticketId): Client
    {
        $client = Client::find((int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('created_by'));
        $this->assertNotNull($client);

        return $client;
    }

    /** Worked by an employee, resolved, then reopened: the old assignment was ended by the reopen. */
    private function reopenedUnassignedTicket(): int
    {
        $ticketId = $this->createCsHeldTicket();
        $this->addAssignment($ticketId, 'reopened_unassigned', now()->subDays(2), now()->subHour());
        $this->addReopen($ticketId, now()->subHour());

        return $ticketId;
    }

    public function test_customer_can_cancel_a_reopened_ticket_nobody_has_been_assigned_to_since(): void
    {
        $ticketId = $this->reopenedUnassignedTicket();
        $service = app(TicketService::class);

        $this->assertSame([$ticketId], $service->customerCancellableTicketIds([
            DB::table('tickets')->where('ticket_ID', $ticketId)->first(),
        ]));

        $result = $service->destroyTicket($ticketId, $this->customerFor($ticketId));

        $this->assertSame(200, $result['status']);
        $this->assertSame(
            TicketStateMachine::STATUS_ID_DISCARDED,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );
    }

    public function test_customer_cannot_cancel_once_cs_assigns_the_reopened_ticket_again(): void
    {
        $ticketId = $this->reopenedUnassignedTicket();
        $this->addAssignment($ticketId, 'assigned', now());
        $service = app(TicketService::class);

        $this->assertSame([], $service->customerCancellableTicketIds([
            DB::table('tickets')->where('ticket_ID', $ticketId)->first(),
        ]));

        $result = $service->destroyTicket($ticketId, $this->customerFor($ticketId));

        $this->assertSame(422, $result['status']);
        $this->assertSame('TICKET_ALREADY_DELEGATED', $result['data']['code']);
    }

    public function test_a_ticket_returned_to_cs_without_a_reopen_still_cannot_be_cancelled(): void
    {
        $ticketId = $this->createCsHeldTicket();
        $this->addAssignment($ticketId, 'returned', now()->subDay(), now()->subHour());
        $service = app(TicketService::class);

        $this->assertSame([], $service->customerCancellableTicketIds([
            DB::table('tickets')->where('ticket_ID', $ticketId)->first(),
        ]));

        $result = $service->destroyTicket($ticketId, $this->customerFor($ticketId));

        $this->assertSame(422, $result['status']);
        $this->assertSame('TICKET_ALREADY_DELEGATED', $result['data']['code']);
    }

    public function test_ticket_detail_and_dashboard_rows_carry_can_cancel(): void
    {
        $ticketId = $this->reopenedUnassignedTicket();
        $client = $this->customerFor($ticketId);

        $this->actingAs($client, 'api')
            ->getJson("/api/tickets/{$ticketId}")
            ->assertOk()
            ->assertJsonPath('can_cancel', true)
            ->assertJsonPath('reopened_awaiting_cs', true)
            ->assertJsonPath('status', 'In Progress');

        $rows = $this->actingAs($client, 'api')
            ->getJson('/api/customer-dashboard?limit=200&forceRefresh=1')
            ->assertOk()
            ->json('recent_tickets');

        $row = collect($rows)->firstWhere('ticket_ID', $ticketId);
        $this->assertNotNull($row);
        $this->assertTrue($row['can_cancel']);
        $this->assertTrue($row['reopened_awaiting_cs']);
        $this->assertSame('In Progress', $row['status']);
    }

    public function test_reopened_label_clears_once_cs_assigns_again_and_never_applies_without_a_reopen(): void
    {
        $service = app(TicketService::class);

        $reassigned = $this->reopenedUnassignedTicket();
        $this->addAssignment($reassigned, 'assigned', now());

        $neverReopened = $this->createCsHeldTicket();

        $rows = DB::table('tickets')->whereIn('ticket_ID', [$reassigned, $neverReopened])->get();
        $this->assertSame([], $service->reopenedAwaitingCsTicketIds($rows));
    }
}
