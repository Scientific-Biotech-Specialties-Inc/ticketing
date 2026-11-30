<?php

namespace Tests\Feature;

use App\Models\Employee;
use App\Services\TicketConfigurationService;
use App\Services\TicketService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Cancelling a ticket: Customer Service must give a reason, the reason is stored on the audit
 * entry so the timeline shows it, and the Transition Matrix still decides where cancel is allowed.
 */
class CancelTicketReasonTest extends TestCase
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

    private function createTicket(int $statusId = TicketStateMachine::STATUS_ID_OPEN): int
    {
        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'CANCEL-' . uniqid(),
            'title' => 'Cancel reason',
            'description' => 'Cancel reason',
            'problem_category_ID' => (int) DB::table('problem_categories')->value('problem_category_ID'),
            'created_by' => (int) (DB::table('clients')->value('id') ?? 1),
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => $statusId,
            'is_internal' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function csUser(): Employee
    {
        $user = new Employee();
        $user->emp_id = (int) (DB::table('employees')->value('emp_id') ?? 1);
        $user->role = 'Customer Service';
        $user->department = 'Customer Service';

        return $user;
    }

    public function test_cs_cannot_cancel_without_a_reason(): void
    {
        $ticketId = $this->createTicket();

        $result = app(TicketService::class)->destroyTicket($ticketId, $this->csUser(), '  ');

        $this->assertSame(422, $result['status']);
        $this->assertArrayHasKey('reason', $result['data']['errors']);
        $this->assertSame(
            TicketStateMachine::STATUS_ID_OPEN,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );
    }

    public function test_cs_cancel_stores_the_reason_on_the_audit_entry(): void
    {
        $ticketId = $this->createTicket();

        $result = app(TicketService::class)->destroyTicket($ticketId, $this->csUser(), 'Duplicate ticket: same as TKT-1');

        $this->assertSame(200, $result['status']);
        $this->assertSame(
            TicketStateMachine::STATUS_ID_CANCELLED,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );

        $log = DB::table('ticket_audit_logs')
            ->where('ticket_ID', $ticketId)
            ->where('action_type', 'cancel')
            ->first();
        $this->assertNotNull($log);
        $details = json_decode((string) ($log->details ?? '{}'), true) ?: [];
        $this->assertSame('Duplicate ticket: same as TKT-1', $details['reason'] ?? null);
    }

    public function test_matrix_still_blocks_cancel_outside_open(): void
    {
        $ticketId = $this->createTicket(TicketStateMachine::STATUS_ID_CLOSED);

        $result = app(TicketService::class)->destroyTicket($ticketId, $this->csUser(), 'Raised in error');

        $this->assertSame(422, $result['status']);
        $this->assertSame('INVALID_TICKET_TRANSITION', $result['data']['code']);
    }
}
