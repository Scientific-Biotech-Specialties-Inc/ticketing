<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Models\Employee;
use App\Services\EscalationChain;
use App\Services\EscalationParticipants;
use App\Services\EscalationStepUpService;
use App\Services\SLAService;
use App\Services\TicketConfigurationService;
use App\Services\TicketService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * A team lead escalation starts a countdown; when the team lead does nothing within the window the
 * scheduler moves the ticket to the branch admin on its own, once.
 */
class EscalationStepUpTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH = 973;
    private const OTHER_BRANCH = 974;
    private const PRIORITY_LOW = 1;
    private const PRIORITY_HIGH = 3;
    private const CONFIG_CACHE_KEY = 'ticket:config:escalation_step_up';

    protected Employee $teamLead;
    protected Employee $engineer;
    protected Employee $branchAdmin;
    protected Employee $cs;
    protected int $ticketId;

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'mysql']);
        config(['database.connections.mysql.database' => 'ticketing_system_test']);
        DB::purge('mysql');
        DB::reconnect('mysql');
        Cache::flush();
        // configuration-service is unreachable: code defaults for step up, business hours and transitions.
        Http::fake(['*' => Http::response([], 404)]);

        // The reconnect leaves the rollback transaction on the old connection, so rows these tests
        // write are committed to ticketing_system_test. Clear this file's own fixtures first.
        $this->assertSame('ticketing_system_test', DB::connection('mysql')->getDatabaseName());
        $ticketIds = DB::table('tickets')->where('ticket_number', 'like', 'TCK-ESCSTEP-%')->pluck('ticket_ID');
        DB::table(EscalationStepUpService::TABLE)->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_assignments')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('notifications')->whereIn('ticket_id', $ticketIds)->delete();
        DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->delete();
        $empIds = DB::table('employees')->where('email', 'like', '%.escstep@example.com')->pluck('emp_id');
        DB::table('ticket_assignments')->whereIn('employee_ID', $empIds)->delete();
        DB::table('employees')->whereIn('emp_id', $empIds)->delete();
        DB::table('branches')->whereIn('id', [self::BRANCH, self::OTHER_BRANCH])->delete();

        foreach ([self::BRANCH, self::OTHER_BRANCH] as $id) {
            DB::table('branches')->insert(['id' => $id, 'slug' => "branch-{$id}", 'name' => "Branch {$id}", 'code' => "S{$id}", 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]);
        foreach ([1 => 'Low', 2 => 'Medium', 3 => 'High', 4 => 'Critical'] as $id => $name) {
            DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => $id], ['priority_name' => $name, 'color_code' => 'gray', 'created_at' => now(), 'updated_at' => now()]);
        }
        foreach ([2 => 'In Progress', 3 => 'Resolved', 5 => 'Escalated', 11 => 'On Hold'] as $id => $name) {
            DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => $id], ['status_name' => $name, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('clients')->updateOrInsert(['id' => 9701], [
            'client_name' => 'Step Customer', 'email' => 'cust.escstep@example.com', 'contact_number' => '5559701',
            'address' => '9701 Road', 'status' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->teamLead = $this->employee(89701, 'Lea', 'Lead', 'lead', ['role' => 'Service Manager', 'department' => 'Service', 'position_level' => 'Manager']);
        $this->engineer = $this->employee(89702, 'Eli', 'Eng', 'eng', ['role' => 'Engineer', 'department' => 'Service']);
        $this->branchAdmin = $this->employee(89703, 'Bea', 'Admin', 'admin', ['role' => 'admin', 'department' => 'IT', 'position_level' => 'Admin']);
        $this->cs = $this->employee(89704, 'Cas', 'Service', 'cs', ['role' => 'cs', 'department' => 'Customer Service']);

        $this->ticketId = $this->makeTicket('TCK-ESCSTEP-001', self::PRIORITY_HIGH);
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function employee(int $id, string $first, string $last, string $slug, array $attrs, int $branchId = self::BRANCH): Employee
    {
        return Employee::create(array_merge([
            'emp_id' => $id, 'first_name' => $first, 'last_name' => $last, 'email' => "{$slug}.escstep@example.com",
            'is_active' => 1, 'is_ticketing_employee' => 1, 'branch_id' => $branchId, 'password_hash' => bcrypt('password'),
        ], $attrs));
    }

    private function makeTicket(string $number, int $priorityId, int $branchId = self::BRANCH): int
    {
        $id = DB::table('tickets')->insertGetId([
            'ticket_number' => $number, 'title' => 'Printer down', 'description' => 'Test', 'created_by' => 9701,
            'ticket_type_ID' => 1, 'ticket_status_ID' => 2, 'in_progress_owner' => 'employee', 'priority_ID' => $priorityId,
            'branch_id' => (string) $branchId, 'assigned_to' => $this->engineer->emp_id,
            'created_at' => now()->subHour(), 'updated_at' => now(),
        ]);
        DB::table('ticket_assignments')->insert([
            'ticket_ID' => $id, 'employee_ID' => $this->engineer->emp_id, 'assigned_by' => $this->cs->emp_id,
            'assignment_status' => 'accepted', 'assigned_at' => now(), 'created_at' => now(), 'updated_at' => now(),
        ]);

        return $id;
    }

    private function escalate(?int $ticketId = null): void
    {
        $result = app(TicketService::class)->updateTicket($ticketId ?? $this->ticketId, [
            'ticket_status_ID' => 5,
            'escalation_reason' => 'Customer has waited too long for this repair.',
        ], $this->cs);
        $this->assertSame(200, $result['status'], json_encode($result['data']));
    }

    private function timer(?int $ticketId = null): ?object
    {
        return DB::table(EscalationStepUpService::TABLE)->where('ticket_ID', $ticketId ?? $this->ticketId)->orderByDesc('id')->first();
    }

    private function stepUp(): EscalationStepUpService
    {
        return app(EscalationStepUpService::class);
    }

    private function useConfig(array $value): void
    {
        Cache::forever(self::CONFIG_CACHE_KEY, TicketConfigurationService::normalizeEscalationStepUp($value));
    }

    private function notified(int $empId, string $type): bool
    {
        return DB::table('notifications')
            ->where('ticket_id', $this->ticketId)
            ->where('recipient_id', $empId)
            ->whereRaw("JSON_UNQUOTE(JSON_EXTRACT(data, '$.type')) = ?", [$type])
            ->exists();
    }

    // AC-1, AC-6, AC-7, AC-8, AC-16
    public function test_high_ticket_reminds_once_then_steps_up_once_to_the_branch_admin(): void
    {
        $start = Carbon::parse('2026-12-01 02:00:00');
        Carbon::setTestNow($start);
        $this->escalate();

        $timer = $this->timer();
        $this->assertSame('running', $timer->state);
        $this->assertSame(240, (int) $timer->window_minutes);
        $this->assertSame('wall', $timer->clock);
        $this->assertSame([(int) $this->teamLead->emp_id], json_decode($timer->team_lead_ids, true));
        $this->assertEquals($start->copy()->addMinutes(240), Carbon::parse($timer->due_at));
        $this->assertEquals($start->copy()->addMinutes(180), Carbon::parse($timer->reminder_at));
        $this->assertNotNull($timer->audit_log_id);

        Carbon::setTestNow($start->copy()->addMinutes(181));
        $this->assertSame(1, $this->stepUp()->processDue()['reminded']);
        $this->assertSame(0, $this->stepUp()->processDue()['reminded']);
        $this->assertTrue($this->notified($this->teamLead->emp_id, EscalationStepUpService::NOTIFY_REMINDER));
        $this->assertSame(1, DB::table('notifications')->where('ticket_id', $this->ticketId)->whereRaw("JSON_UNQUOTE(JSON_EXTRACT(data, '$.type')) = ?", [EscalationStepUpService::NOTIFY_REMINDER])->count());

        Carbon::setTestNow($start->copy()->addMinutes(241));
        $this->assertSame(1, $this->stepUp()->processDue()['stepped_up']);
        $this->assertSame(0, $this->stepUp()->processDue()['stepped_up']);

        $timer = $this->timer();
        $this->assertSame('stepped_up', $timer->state);
        $this->assertSame(EscalationStepUpService::STEP_UP_WINDOW_ELAPSED, $timer->step_up_reason);
        $this->assertNull($timer->open_ticket_id);
        $this->assertSame([$this->ticketId], app(EscalationParticipants::class)->ticketIdsAtLevel([$this->ticketId], EscalationChain::LEVEL_BRANCH_ADMIN));
        $this->assertTrue($this->notified($this->branchAdmin->emp_id, EscalationStepUpService::NOTIFY_STEPPED_UP));
        $this->assertTrue($this->notified($this->teamLead->emp_id, EscalationStepUpService::NOTIFY_STEPPED_UP));
        $this->assertTrue($this->notified($this->cs->emp_id, EscalationStepUpService::NOTIFY_STEPPED_UP));
        $this->assertTrue($this->notified($this->engineer->emp_id, EscalationStepUpService::NOTIFY_STEPPED_UP));

        $entry = DB::table('ticket_audit_logs')->where('ticket_ID', $this->ticketId)->where('action_type', EscalationStepUpService::AUDIT_STEPPED_UP)->first();
        $this->assertNotNull($entry);
        $this->assertSame('system', $entry->actor_type);
        $this->assertStringContainsString('4 hours', json_decode($entry->details, true)['message']);

        $record = DB::table('ticket_audit_logs')->where('ticket_ID', $this->ticketId)->where('action_type', EscalationParticipants::EVENT)->orderByDesc('log_ID')->first();
        $this->assertSame('system', $record->actor_type);
    }

    // AC-1
    public function test_no_timer_when_the_first_step_is_already_the_branch_admin(): void
    {
        DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->update(['is_active' => 0]);

        $this->escalate();

        $this->assertNull($this->timer());
    }

    // AC-9
    public function test_a_team_lead_acknowledges_and_nobody_else_can(): void
    {
        $this->escalate();
        $other = $this->employee(89705, 'Ira', 'Other', 'other', ['role' => 'IT Manager', 'department' => 'IT', 'position_level' => 'Manager']);

        $this->actingAs($other, 'api')->postJson("/api/tickets/{$this->ticketId}/escalation/acknowledge")->assertForbidden();

        $this->actingAs($this->teamLead, 'api')->getJson("/api/tickets/{$this->ticketId}/escalation-timer")
            ->assertOk()->assertJson(['state' => 'running', 'can_acknowledge' => true]);

        $this->actingAs($this->teamLead, 'api')->postJson("/api/tickets/{$this->ticketId}/escalation/acknowledge")
            ->assertOk()->assertJson(['state' => 'stopped', 'stop_reason' => 'acknowledged']);
        $this->actingAs($this->teamLead, 'api')->postJson("/api/tickets/{$this->ticketId}/escalation/acknowledge")->assertStatus(409);

        $this->assertTrue(DB::table('ticket_audit_logs')->where('ticket_ID', $this->ticketId)->where('action_type', EscalationStepUpService::AUDIT_ACKNOWLEDGED)->exists());

        Carbon::setTestNow(now()->addDays(2));
        $this->assertSame(0, $this->stepUp()->processDue()['stepped_up']);
        $this->assertSame('stopped', $this->timer()->state);
    }

    // AC-10
    public function test_a_team_lead_changing_the_status_stops_the_timer(): void
    {
        $this->escalate();

        $result = app(TicketService::class)->updateTicket($this->ticketId, ['ticket_status_ID' => 3], $this->teamLead);
        $this->assertSame(200, $result['status'], json_encode($result['data']));

        $timer = $this->timer();
        $this->assertSame('stopped', $timer->state);
        $this->assertSame(EscalationStepUpService::STOP_STATUS_CHANGE, $timer->stop_reason);
        $this->assertSame((int) $this->teamLead->emp_id, (int) $timer->stopped_by);
    }

    // AC-10
    public function test_a_team_lead_reassigning_stops_the_timer_but_others_do_not(): void
    {
        $this->escalate();

        $this->stepUp()->onAssigneesChanged($this->ticketId, (int) $this->cs->emp_id);
        $this->assertSame('running', $this->timer()->state);

        $this->stepUp()->onAssigneesChanged($this->ticketId, (int) $this->teamLead->emp_id);
        $this->assertSame(EscalationStepUpService::STOP_REASSIGNED, $this->timer()->stop_reason);
    }

    // AC-10
    public function test_manual_escalation_to_the_branch_admin_stops_the_timer(): void
    {
        $this->escalate();

        $this->actingAs($this->teamLead, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/escalate-to-branch-admin", ['reason' => 'Key account, needs branch approval now.'])
            ->assertOk();

        $this->assertSame(EscalationStepUpService::STOP_MANUAL_ESCALATION, $this->timer()->stop_reason);
    }

    // AC-11
    public function test_on_hold_pauses_and_back_to_escalated_resumes_on_the_business_clock(): void
    {
        $this->useConfig(['priorities' => ['High' => ['minutes' => 240, 'clock' => 'business']]]);
        // Friday 15:00 Manila (07:00 UTC): 2 business hours left on Friday, so due Monday 10:00.
        Carbon::setTestNow(Carbon::parse('2026-12-04 07:00:00', 'UTC'));
        $this->escalate();
        $this->assertEquals(Carbon::parse('2026-12-07 10:00:00', 'Asia/Manila'), Carbon::parse($this->timer()->due_at));

        // Friday 16:00 Manila: 180 business minutes left.
        Carbon::setTestNow(Carbon::parse('2026-12-04 16:00:00', 'Asia/Manila')->utc());
        DB::table('tickets')->where('ticket_ID', $this->ticketId)->update(['ticket_status_ID' => TicketStateMachine::STATUS_ID_ON_HOLD, 'held_from_status_ID' => 5]);
        $this->stepUp()->onStatusChanged($this->ticketId, 5, TicketStateMachine::STATUS_ID_ON_HOLD, (int) $this->cs->emp_id);
        $timer = $this->timer();
        $this->assertSame('paused', $timer->state);
        $this->assertSame(180, (int) $timer->remaining_minutes);
        $this->assertNull($timer->due_at);

        Carbon::setTestNow(Carbon::parse('2026-12-08 07:00:00', 'Asia/Manila')->utc());
        $this->assertSame(0, $this->stepUp()->processDue()['stepped_up']);

        // Resumed Tuesday 09:00: the three hours left land at 12:00 the same day.
        Carbon::setTestNow(Carbon::parse('2026-12-08 09:00:00', 'Asia/Manila')->utc());
        DB::table('tickets')->where('ticket_ID', $this->ticketId)->update(['ticket_status_ID' => 5, 'held_from_status_ID' => null]);
        $this->stepUp()->onStatusChanged($this->ticketId, TicketStateMachine::STATUS_ID_ON_HOLD, 5, (int) $this->cs->emp_id);
        $timer = $this->timer();
        $this->assertSame('running', $timer->state);
        $this->assertEquals(Carbon::parse('2026-12-08 12:00:00', 'Asia/Manila'), Carbon::parse($timer->due_at));
        // The reminder point (75 percent, 60 minutes left) is still ahead: 11:00.
        $this->assertEquals(Carbon::parse('2026-12-08 11:00:00', 'Asia/Manila'), Carbon::parse($timer->reminder_at));
    }

    // AC-11
    public function test_a_team_lead_putting_it_on_hold_stops_and_a_resume_elsewhere_stops(): void
    {
        $this->escalate();
        $this->stepUp()->onStatusChanged($this->ticketId, 5, TicketStateMachine::STATUS_ID_ON_HOLD, (int) $this->teamLead->emp_id);
        $this->assertSame('stopped', $this->timer()->state);

        $second = $this->makeTicket('TCK-ESCSTEP-002', self::PRIORITY_HIGH);
        $this->escalate($second);
        $this->stepUp()->onStatusChanged($second, 5, TicketStateMachine::STATUS_ID_ON_HOLD, null);
        $this->assertSame('paused', $this->timer($second)->state);
        $this->stepUp()->onStatusChanged($second, TicketStateMachine::STATUS_ID_ON_HOLD, 2, null);
        $this->assertSame(EscalationStepUpService::STOP_STATUS_CHANGE, $this->timer($second)->stop_reason);
    }

    // AC-11 (round trip)
    public function test_business_minutes_between_is_the_inverse_of_add_business_hours(): void
    {
        $sla = app(SLAService::class);
        $cases = [
            ['2026-12-04 16:30:00', 120],  // Friday afternoon across the weekend
            ['2026-12-03 18:00:00', 600],  // Thursday evening, outside hours
            ['2026-12-05 10:00:00', 45],   // Saturday
            ['2026-12-01 08:00:00', 1440], // several business days
        ];
        foreach ($cases as [$local, $minutes]) {
            $from = Carbon::parse($local, 'Asia/Manila')->utc();
            $due = $sla->addBusinessHours($from, $minutes);
            $this->assertSame($minutes, $sla->businessMinutesBetween($from, $due), $local);
            $this->assertEquals($due, $sla->addBusinessHours($from, $sla->businessMinutesBetween($from, $due)), $local);
        }

        // DST: a zone that springs forward still counts real business minutes.
        $dst = ['enabled' => true, 'timezone' => 'America/New_York', 'startTime' => '00:00', 'endTime' => '23:59', 'workingDays' => [1, 2, 3, 4, 5, 6, 7]];
        $from = Carbon::parse('2026-03-08 00:30:00', 'America/New_York')->utc();
        $due = $sla->addBusinessHours($from, 180, $dst);
        $this->assertSame(180, $sla->businessMinutesBetween($from, $due, $dst));
    }

    // AC-12, AC-18
    public function test_leaving_escalated_stops_and_a_skipped_hook_is_caught_by_the_scheduler(): void
    {
        $this->escalate();
        $this->stepUp()->onStatusChanged($this->ticketId, 5, 3, null);
        $this->assertSame(EscalationStepUpService::STOP_STATUS_CHANGE, $this->timer()->stop_reason);

        $second = $this->makeTicket('TCK-ESCSTEP-003', self::PRIORITY_HIGH);
        $this->escalate($second);
        // A status path that never calls the hook.
        DB::table('tickets')->where('ticket_ID', $second)->update(['ticket_status_ID' => 3]);
        Carbon::setTestNow(now()->addDay());
        $counts = $this->stepUp()->processDue();
        $this->assertSame(0, $counts['stepped_up']);
        $this->assertSame(EscalationStepUpService::STOP_STATUS_CHANGE, $this->timer($second)->stop_reason);
    }

    // AC-13
    public function test_all_team_leads_inactive_steps_up_right_away(): void
    {
        $this->escalate();
        DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->update(['is_active' => 0]);

        $this->assertSame(1, $this->stepUp()->processDue()['stepped_up']);
        $this->assertSame(EscalationStepUpService::STEP_UP_TEAM_LEAD_INACTIVE, $this->timer()->step_up_reason);
    }

    // AC-4, AC-5
    public function test_branch_override_wins_missing_priority_falls_back_and_running_timers_keep_their_window(): void
    {
        $this->useConfig([
            'priorities' => ['High' => ['minutes' => 240, 'clock' => 'wall']],
            'fallback' => ['minutes' => 500, 'clock' => 'wall'],
            'branches' => [self::BRANCH => ['enabled' => true, 'priorities' => [self::PRIORITY_HIGH => ['minutes' => 30, 'clock' => 'wall']]]],
        ]);
        $this->escalate();
        $this->assertSame(30, (int) $this->timer()->window_minutes);

        $low = $this->makeTicket('TCK-ESCSTEP-004', self::PRIORITY_LOW);
        $this->escalate($low);
        $this->assertSame(500, (int) $this->timer($low)->window_minutes);

        $this->useConfig(['priorities' => ['High' => ['minutes' => 600, 'clock' => 'wall']]]);
        $this->assertSame(30, (int) $this->timer()->window_minutes);
    }

    // AC-15, AC-16
    public function test_one_open_timer_per_ticket_and_a_new_one_after_it_ended(): void
    {
        $this->escalate();
        $ticket = DB::table('tickets')->where('ticket_ID', $this->ticketId)->first();
        $again = $this->stepUp()->start($ticket, [(int) $this->teamLead->emp_id]);
        $this->assertSame((int) $this->timer()->id, (int) $again->id);
        $this->assertSame(1, DB::table(EscalationStepUpService::TABLE)->where('ticket_ID', $this->ticketId)->count());

        $this->stepUp()->stop($this->ticketId, EscalationStepUpService::STOP_STATUS_CHANGE);
        $this->stepUp()->start($ticket, [(int) $this->teamLead->emp_id]);
        $this->assertSame(2, DB::table(EscalationStepUpService::TABLE)->where('ticket_ID', $this->ticketId)->count());
    }

    // AC-17
    public function test_switching_off_stops_open_timers_and_starts_none(): void
    {
        $this->escalate();
        $this->useConfig(['enabled' => false]);

        $this->assertSame(1, $this->stepUp()->processDue()['disabled']);
        $this->assertSame(EscalationStepUpService::STOP_DISABLED, $this->timer()->stop_reason);

        $second = $this->makeTicket('TCK-ESCSTEP-005', self::PRIORITY_HIGH);
        $this->escalate($second);
        $this->assertNull($this->timer($second));
    }

    // AC-19
    public function test_customers_never_get_the_timer(): void
    {
        $this->escalate();
        $client = Client::find(9701);

        $this->actingAs($client, 'api')->getJson("/api/tickets/{$this->ticketId}/escalation-timer")->assertForbidden();
        $this->actingAs($client, 'api')->postJson("/api/tickets/{$this->ticketId}/escalation/acknowledge")->assertForbidden();
    }

    // AC-14
    public function test_manager_list_carries_the_latest_timer(): void
    {
        $this->escalate();

        $payload = app(\App\Services\ManagerDashboardService::class)
            ->ticketsForManager(DB::table('employees')->where('emp_id', $this->teamLead->emp_id)->first());
        $row = collect($payload['tickets'])->firstWhere('ticket_ID', $this->ticketId);

        $this->assertSame('running', $row['escalation_timer']['state']);
        $this->assertNotNull($row['escalation_timer']['due_at']);
        $this->assertArrayHasKey('server_time', $payload);
    }

    public function test_without_a_branch_admin_the_escalation_stays_with_the_team_lead_and_no_timer_starts(): void
    {
        DB::table('employees')->where('emp_id', $this->branchAdmin->emp_id)->update(['is_active' => 0]);

        $this->escalate();

        $this->assertSame(5, (int) DB::table('tickets')->where('ticket_ID', $this->ticketId)->value('ticket_status_ID'));
        $this->assertTrue($this->notified((int) $this->teamLead->emp_id, 'ticket_escalated'));
        $this->assertNull($this->timer());
    }

    public function test_without_a_team_lead_or_a_branch_admin_the_escalation_is_refused(): void
    {
        DB::table('employees')->whereIn('emp_id', [$this->teamLead->emp_id, $this->branchAdmin->emp_id])->update(['is_active' => 0]);
        $this->employee(89705, 'Sue', 'Super', 'super', ['role' => 'superadmin']);

        $result = app(TicketService::class)->updateTicket($this->ticketId, [
            'ticket_status_ID' => 5,
            'escalation_reason' => 'Customer has waited too long for this repair.',
        ], $this->cs);

        $this->assertSame(422, $result['status']);
        $this->assertSame('NO_ESCALATION_RECIPIENT', $result['data']['code']);
        $this->assertSame(2, (int) DB::table('tickets')->where('ticket_ID', $this->ticketId)->value('ticket_status_ID'));
        $this->assertNull($this->timer());
    }

    public function test_a_running_timer_ends_when_the_branch_loses_its_branch_admin(): void
    {
        $start = Carbon::parse('2026-12-01 02:00:00');
        Carbon::setTestNow($start);
        $this->escalate();
        $this->assertSame('running', $this->timer()->state);

        DB::table('employees')->where('emp_id', $this->branchAdmin->emp_id)->update(['is_active' => 0]);
        Carbon::setTestNow($start->copy()->addDays(30));

        $this->assertSame(0, $this->stepUp()->processDue()['stepped_up']);
        $timer = $this->timer();
        $this->assertSame('stopped', $timer->state);
        $this->assertSame(EscalationStepUpService::STOP_NO_BRANCH_ADMIN, $timer->stop_reason);
        $this->assertSame([], app(EscalationParticipants::class)->ticketIdsAtLevel([$this->ticketId], EscalationChain::LEVEL_BRANCH_ADMIN));

        // The next run finds nothing left to do.
        $this->assertSame(0, array_sum($this->stepUp()->processDue()));
    }
}
