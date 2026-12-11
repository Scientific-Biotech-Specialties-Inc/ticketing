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
 * The superadmin Transition Matrix is the source of truth: transitions that used
 * to be forced through in code (e.g. Open -> Assigned) now obey the matrix, and
 * Customer Service can close an Open ticket without assigning it when the matrix
 * allows Open -> Closed.
 */
class TransitionMatrixEnforcementTest extends TestCase
{
    use DatabaseTransactions;

    private const CACHE_KEY = 'ticket:config:transitions';

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
    }

    protected function tearDown(): void
    {
        Cache::forget(self::CACHE_KEY);
        parent::tearDown();
    }

    private function useMatrix(array $overrides): void
    {
        Cache::put(self::CACHE_KEY, array_merge(TicketConfigurationService::DEFAULT_TRANSITIONS, $overrides), 300);
    }

    private function createOpenTicket(): int
    {
        $openStatusId = (int) (DB::table('ticket_statuses')->whereRaw('LOWER(status_name) = ?', ['open'])->value('ticket_status_ID') ?? 1);

        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'MATRIX-' . uniqid(),
            'title' => 'Matrix enforcement',
            'description' => 'Matrix enforcement',
            'problem_category_ID' => (int) DB::table('problem_categories')->value('problem_category_ID'),
            'created_by' => (int) (DB::table('clients')->value('id') ?? 1),
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => $openStatusId,
            'is_internal' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function createInProgressTicket(string $owner): int
    {
        $ticketId = $this->createOpenTicket();
        DB::table('tickets')->where('ticket_ID', $ticketId)->update([
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_IN_PROGRESS,
            'in_progress_owner' => $owner,
        ]);

        return $ticketId;
    }

    private function csUser(): Employee
    {
        $user = new Employee();
        $user->emp_id = (int) (DB::table('employees')->value('emp_id') ?? 1);
        $user->role = 'Customer Service';
        $user->department = 'Customer Service';

        return $user;
    }

    public function test_unchecked_transition_is_blocked_even_if_it_used_to_be_forced(): void
    {
        $machine = app(TicketStateMachine::class);

        $this->useMatrix(['Open' => ['allowed' => ['In Progress (CS-owned)', 'Cancelled'], 'type' => 'editable']]);
        $this->assertFalse($machine->canTransition('Open', 'Assigned'));

        $this->useMatrix(['Open' => ['allowed' => ['Assigned'], 'type' => 'editable']]);
        $this->assertTrue($machine->canTransition('Open', 'Assigned'));
    }

    public function test_system_rules_still_apply_regardless_of_matrix(): void
    {
        $machine = app(TicketStateMachine::class);
        $this->useMatrix(['Cancelled' => ['allowed' => ['Open'], 'type' => 'terminal']]);

        $this->assertFalse($machine->canTransition('Cancelled', 'Open'));
        $this->assertTrue($machine->canTransition('Reopened', 'In Progress (CS-owned)'));
    }

    public function test_cs_can_close_open_ticket_without_assigning_when_matrix_allows_it(): void
    {
        $this->useMatrix(['Open' => ['allowed' => ['Assigned', 'Closed'], 'type' => 'editable']]);
        $ticketId = $this->createOpenTicket();

        $result = app(TicketService::class)->closeTicket($ticketId, $this->csUser());

        $this->assertSame(200, $result['status'], json_encode($result['data']));
        $closedId = (int) DB::table('ticket_statuses')->whereRaw('LOWER(status_name) = ?', ['closed'])->value('ticket_status_ID');
        $this->assertSame($closedId, (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID'));
        $this->assertNull(DB::table('tickets')->where('ticket_ID', $ticketId)->value('assigned_to'));
    }

    public function test_closing_open_ticket_is_rejected_when_matrix_disallows_it(): void
    {
        $this->useMatrix(['Open' => ['allowed' => ['Assigned'], 'type' => 'editable']]);
        $ticketId = $this->createOpenTicket();

        $result = app(TicketService::class)->closeTicket($ticketId, $this->csUser());

        $this->assertSame(422, $result['status']);
        $this->assertSame('INVALID_TICKET_TRANSITION', $result['data']['code']);
    }

    public function test_default_matrix_allows_cancelling_a_cs_owned_in_progress_ticket(): void
    {
        $this->assertContains('Cancelled', TicketConfigurationService::DEFAULT_TRANSITIONS['In Progress (CS-owned)']['allowed']);
        $this->assertNotContains('Cancelled', TicketConfigurationService::DEFAULT_TRANSITIONS['In Progress (Employee-owned)']['allowed']);
    }

    public function test_cs_cancel_requires_a_reason(): void
    {
        $this->useMatrix([]);
        $ticketId = $this->createInProgressTicket(TicketStateMachine::OWNER_CS);

        $result = app(TicketService::class)->cancelTicket($ticketId, $this->csUser(), '  ');

        $this->assertSame(422, $result['status']);
        $this->assertArrayHasKey('reason', $result['data']['errors']);
        $this->assertSame(
            TicketStateMachine::STATUS_ID_IN_PROGRESS,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );
    }

    public function test_cs_can_cancel_cs_owned_in_progress_ticket_and_the_reason_is_audited(): void
    {
        $this->useMatrix([]);
        $ticketId = $this->createInProgressTicket(TicketStateMachine::OWNER_CS);

        $result = app(TicketService::class)->cancelTicket($ticketId, $this->csUser(), 'Duplicate ticket');

        $this->assertSame(200, $result['status'], json_encode($result['data']));
        $this->assertSame(
            TicketStateMachine::STATUS_ID_CANCELLED,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );
        $details = DB::table('ticket_audit_logs')->where('ticket_ID', $ticketId)->where('action_type', 'cancel')->value('details');
        $this->assertSame('Duplicate ticket', json_decode((string) $details, true)['reason'] ?? null);
    }

    public function test_employee_owned_in_progress_ticket_cannot_be_cancelled(): void
    {
        $this->useMatrix([]);
        $ticketId = $this->createInProgressTicket(TicketStateMachine::OWNER_EMPLOYEE);

        $result = app(TicketService::class)->cancelTicket($ticketId, $this->csUser(), 'Raised in error');

        $this->assertSame(422, $result['status']);
        $this->assertSame('INVALID_TICKET_TRANSITION', $result['data']['code']);
    }

    public function test_cancelling_cs_owned_in_progress_is_rejected_when_matrix_disallows_it(): void
    {
        $this->useMatrix(['In Progress (CS-owned)' => ['allowed' => ['Closed'], 'type' => 'editable']]);
        $ticketId = $this->createInProgressTicket(TicketStateMachine::OWNER_CS);

        $result = app(TicketService::class)->cancelTicket($ticketId, $this->csUser(), 'Raised in error');

        $this->assertSame(422, $result['status']);
        $this->assertSame('INVALID_TICKET_TRANSITION', $result['data']['code']);
    }

    public function test_default_matrix_allows_holding_open_ticket_and_resuming_to_open(): void
    {
        $this->assertContains('On Hold/Pending', TicketConfigurationService::DEFAULT_TRANSITIONS['Open']['allowed']);

        $this->useMatrix([]);
        $ticketId = $this->createOpenTicket();

        $holdResult = app(TicketService::class)->holdTicket($ticketId, $this->csUser(), 'Awaiting customer confirmation');
        $this->assertSame(200, $holdResult['status'], json_encode($holdResult['data']));
        $this->assertSame(
            TicketStateMachine::STATUS_ID_ON_HOLD,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );
        $this->assertSame(
            TicketStateMachine::STATUS_ID_OPEN,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('held_from_status_ID')
        );

        $resumeResult = app(TicketService::class)->resumeTicket($ticketId, $this->csUser());
        $this->assertSame(200, $resumeResult['status'], json_encode($resumeResult['data']));
        $this->assertSame(
            TicketStateMachine::STATUS_ID_OPEN,
            (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID')
        );
        $this->assertNull(DB::table('tickets')->where('ticket_ID', $ticketId)->value('in_progress_owner'));
    }

    public function test_holding_open_ticket_is_rejected_when_matrix_disallows_it(): void
    {
        $this->useMatrix(['Open' => ['allowed' => ['Assigned'], 'type' => 'editable']]);
        $ticketId = $this->createOpenTicket();

        $result = app(TicketService::class)->holdTicket($ticketId, $this->csUser(), 'Awaiting customer confirmation');

        $this->assertSame(422, $result['status']);
        $this->assertSame('INVALID_TICKET_TRANSITION', $result['data']['code']);
    }
}
