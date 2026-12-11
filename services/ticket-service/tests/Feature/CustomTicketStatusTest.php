<?php

namespace Tests\Feature;

use App\Exceptions\CustomStatusRuleException;
use App\Exceptions\CustomStatusRulesUnavailableException;
use App\Exceptions\CustomStatusUnavailableException;
use App\Exceptions\InvalidTicketTransitionException;
use App\Models\Employee;
use App\Services\CustomStatusLabel;
use App\Services\CustomTicketStatusService;
use App\Services\TicketConfigurationService;
use App\Services\TicketService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Custom ticket statuses: labels on top of On Hold or In Progress, ruled by the Transition Matrix
 * through "custom:<id>" keys.
 */
class CustomTicketStatusTest extends TestCase
{
    use DatabaseTransactions;

    /** The transition rules configuration-service holds, faked in memory. */
    private array $rules;
    private bool $configDown = false;

    protected function setUp(): void
    {
        parent::setUp();
        $this->rules = TicketConfigurationService::DEFAULT_TRANSITIONS;
        $this->configDown = false;

        // Start each test with no active custom statuses (the test DB keeps committed rows).
        DB::table('tickets')->whereNotNull('custom_status_id')->update(['custom_status_id' => null]);
        DB::table('hold_requests')->whereNotNull('custom_status_id')->update(['custom_status_id' => null]);
        DB::table('custom_ticket_statuses')->whereNull('archived_at')->update(['archived_at' => now()]);
        $this->forgetCaches();

        Http::fake(function ($request) {
            if (str_contains($request->url(), '/ticket-configurations/transitions')) {
                if ($this->configDown) {
                    return Http::response(['message' => 'down'], 503);
                }
                if ($request->method() === 'PUT') {
                    $this->rules = $request->data()['transitions'];
                }
                if ($request->method() === 'POST') {
                    $this->rules = TicketConfigurationService::DEFAULT_TRANSITIONS;
                }
                return Http::response(['value' => $this->rules], 200);
            }
            return Http::response(['status' => 'success'], 200);
        });
    }

    protected function tearDown(): void
    {
        $this->forgetCaches();
        parent::tearDown();
    }

    private function forgetCaches(): void
    {
        Cache::forget('ticket:config:transitions');
        Cache::forget('ticket:config:transitions:live');
        Cache::forget(CustomTicketStatusService::CACHE_KEY);
    }

    private function user(string $role): Employee
    {
        $user = new Employee();
        $user->emp_id = (int) (DB::table('employees')->value('emp_id') ?? 1);
        $user->role = $role;
        $user->department = $role;
        return $user;
    }

    private function ticket(int $statusId, ?string $owner = null): int
    {
        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'CUST-' . uniqid(),
            'title' => 'Custom status',
            'description' => 'Custom status',
            'problem_category_ID' => (int) DB::table('problem_categories')->value('problem_category_ID'),
            'created_by' => (int) (DB::table('clients')->value('id') ?? 1),
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => $statusId,
            'in_progress_owner' => $owner,
            'is_internal' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function create(string $name, string $base): array
    {
        $result = app(CustomTicketStatusService::class)->create([
            'name' => $name,
            'color_code' => '#aa5500',
            'base_state' => $base,
        ], $this->user('Super Admin'));
        Cache::forget('ticket:config:transitions:live');
        return $result['status'];
    }

    public function test_create_copies_the_base_column_and_the_base_row(): void
    {
        $status = $this->create('Pending Parts', 'on_hold');
        $key = 'custom:' . $status['id'];

        $this->assertSame('#AA5500', $status['color_code']);
        // Every row that allows On Hold now allows the custom key, plus the On Hold row itself.
        $this->assertContains($key, $this->rules['Open']['allowed']);
        $this->assertContains($key, $this->rules['In Progress (CS-owned)']['allowed']);
        $this->assertContains($key, $this->rules['Assigned']['allowed']);
        $this->assertContains($key, $this->rules['On Hold/Pending']['allowed']);
        $this->assertNotContains($key, $this->rules['Closed']['allowed']);
    }

    public function test_duplicate_names_are_refused_ignoring_case_and_system_names(): void
    {
        $this->create('Pending Parts', 'on_hold');

        foreach (['pending  parts', 'on hold/pending', 'Resolved'] as $name) {
            try {
                $this->create($name, 'on_hold');
                $this->fail("'{$name}' should be refused");
            } catch (CustomStatusRuleException $e) {
                $this->assertSame('A status with this name already exists.', $e->getMessage());
            }
        }
    }

    public function test_at_most_twenty_active_statuses(): void
    {
        for ($i = 1; $i <= 20; $i++) {
            $this->create("Status {$i}", $i % 2 ? 'on_hold' : 'in_progress');
        }

        $this->expectException(CustomStatusRuleException::class);
        $this->expectExceptionMessage('You can have up to 20 custom statuses.');
        $this->create('Status 21', 'on_hold');
    }

    public function test_hold_with_a_custom_status_sets_the_label_and_resume_hides_it(): void
    {
        $status = $this->create('Pending Parts', 'on_hold');
        $ticketId = $this->ticket(TicketStateMachine::STATUS_ID_IN_PROGRESS, 'cs');

        $result = app(TicketService::class)->holdTicket($ticketId, $this->user('Customer Service'), 'Waiting on a part', [
            'custom_status_id' => $status['id'],
        ]);

        $this->assertSame(200, $result['status']);
        $this->assertSame('Pending Parts', $result['data']['custom_status']['name']);
        $row = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $this->assertSame(TicketStateMachine::STATUS_ID_ON_HOLD, (int) $row->ticket_status_ID);

        app(TicketStateMachine::class)->applyTransition($ticketId, 'resume', [], $this->user('Customer Service'));
        $row = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $this->assertNull($row->custom_status_id);
        $this->assertNull(CustomStatusLabel::forTicket($row));
    }

    public function test_a_stale_label_is_never_shown_after_a_direct_status_write(): void
    {
        $status = $this->create('Diagnosing', 'in_progress');
        $ticketId = $this->ticket(TicketStateMachine::STATUS_ID_IN_PROGRESS, 'employee');
        DB::table('tickets')->where('ticket_ID', $ticketId)->update(['custom_status_id' => $status['id']]);

        $this->assertSame('Diagnosing', CustomStatusLabel::forTicket(DB::table('tickets')->where('ticket_ID', $ticketId)->first())['name']);

        // Another service moves it to Pending Evaluation without touching the label column.
        DB::table('tickets')->where('ticket_ID', $ticketId)->update(['ticket_status_ID' => TicketStateMachine::STATUS_ID_PENDING_EVALUATION]);

        $this->assertNull(CustomStatusLabel::forTicket(DB::table('tickets')->where('ticket_ID', $ticketId)->first()));
        $details = app(TicketService::class)->getFullTicketDetails($ticketId);
        $this->assertNull($details['custom_status']);
    }

    public function test_same_base_switch_obeys_the_matrix_and_changes_only_the_label(): void
    {
        $status = $this->create('Diagnosing', 'in_progress');
        $ticketId = $this->ticket(TicketStateMachine::STATUS_ID_IN_PROGRESS, 'cs');
        $machine = app(TicketStateMachine::class);

        $result = $machine->changeLabel($ticketId, $status['id'], $this->user('Customer Service'));
        $this->assertSame(200, $result['status']);
        $row = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $this->assertSame(TicketStateMachine::STATUS_ID_IN_PROGRESS, (int) $row->ticket_status_ID);
        $this->assertSame('cs', $row->in_progress_owner);
        $this->assertTrue(DB::table('ticket_audit_logs')->where('ticket_ID', $ticketId)->where('action_type', 'custom_status_change')->exists());

        // Picking the same label again does nothing.
        $this->assertFalse($machine->changeLabel($ticketId, $status['id'], $this->user('Customer Service'))['data']['transitioned']);

        // Clearing to the plain base is always allowed.
        $machine->changeLabel($ticketId, null, $this->user('Customer Service'));

        // Block the cell: the switch is refused with the invalid transition error.
        $key = 'custom:' . $status['id'];
        $this->rules['In Progress (CS-owned)']['allowed'] = array_values(array_diff($this->rules['In Progress (CS-owned)']['allowed'], [$key]));
        Cache::forget('ticket:config:transitions:live');

        $this->expectException(InvalidTicketTransitionException::class);
        $machine->changeLabel($ticketId, $status['id'], $this->user('Customer Service'));
    }

    public function test_only_permitted_roles_may_change_a_label(): void
    {
        $status = $this->create('Pending Parts', 'on_hold');
        $ticketId = $this->ticket(TicketStateMachine::STATUS_ID_ON_HOLD);

        $result = app(TicketStateMachine::class)->changeLabel($ticketId, $status['id'], $this->user('Employee'));
        $this->assertSame(403, $result['status']);
    }

    public function test_archived_or_wrong_base_status_is_no_longer_available(): void
    {
        $hold = $this->create('Pending Parts', 'on_hold');
        $ticketId = $this->ticket(TicketStateMachine::STATUS_ID_IN_PROGRESS, 'cs');

        try {
            app(TicketStateMachine::class)->changeLabel($ticketId, $hold['id'], $this->user('Customer Service'));
            $this->fail('A wrong base status should be refused');
        } catch (CustomStatusUnavailableException $e) {
            $this->assertSame('That status is no longer available.', $e->getMessage());
        }

        $this->expectException(CustomStatusUnavailableException::class);
        app(TicketStateMachine::class)->resolveTargetState('custom:999999');
    }

    public function test_archive_returns_open_tickets_to_the_base_and_strips_the_key(): void
    {
        $status = $this->create('Pending Parts', 'on_hold');
        $ids = [];
        for ($i = 0; $i < 3; $i++) {
            $ids[] = $id = $this->ticket(TicketStateMachine::STATUS_ID_ON_HOLD);
            DB::table('tickets')->where('ticket_ID', $id)->update(['custom_status_id' => $status['id']]);
        }

        $result = app(CustomTicketStatusService::class)->archive($status['id'], $this->user('Super Admin'));

        $this->assertSame(['archived' => true, 'tickets_cleared' => 3], $result);
        $this->assertSame(0, DB::table('tickets')->whereIn('ticket_ID', $ids)->whereNotNull('custom_status_id')->count());
        $this->assertSame(3, DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ids)->where('action_type', 'custom_status_change')->count());
        foreach ($this->rules as $rule) {
            $this->assertNotContains('custom:' . $status['id'], $rule['allowed'] ?? []);
        }
        $this->assertTrue(DB::table('ticket_audit_logs')->whereNull('ticket_ID')->where('action_type', 'config_delete')->where('details', 'like', '%Pending Parts%')->exists());
    }

    public function test_config_outage_refuses_custom_moves_but_plain_hold_works(): void
    {
        $status = $this->create('Pending Parts', 'on_hold');
        $this->forgetCaches();
        $this->configDown = true;

        $first = $this->ticket(TicketStateMachine::STATUS_ID_IN_PROGRESS, 'cs');
        try {
            app(TicketService::class)->holdTicket($first, $this->user('Customer Service'), 'Waiting on a part', [
                'custom_status_id' => $status['id'],
            ]);
            $this->fail('A custom hold should be refused while the rules are unavailable');
        } catch (CustomStatusRulesUnavailableException $e) {
            $this->assertSame('Custom statuses are unavailable right now. Try again later.', $e->getMessage());
        }
        $this->assertNull(Cache::get('ticket:config:transitions:live'));

        $second = $this->ticket(TicketStateMachine::STATUS_ID_IN_PROGRESS, 'cs');
        $plain = app(TicketService::class)->holdTicket($second, $this->user('Customer Service'), 'Waiting on a part');
        $this->assertSame(200, $plain['status']);
    }

    public function test_reset_copies_custom_columns_from_their_base_again(): void
    {
        $status = $this->create('Diagnosing', 'in_progress');

        $rules = TicketConfigurationService::resetTransitionsConfig($this->user('Super Admin'));

        $key = 'custom:' . $status['id'];
        $this->assertContains($key, $rules['In Progress (CS-owned)']['allowed']);
        $this->assertContains($key, $rules['In Progress (Employee-owned)']['allowed']);
        $this->assertContains($key, $rules['Open']['allowed']);
    }
}
