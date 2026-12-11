<?php

namespace Tests\Feature;

use App\Models\Employee;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * The ticket details list who the customer rates on a Resolved or Closed ticket: only people who
 * worked it (accepted, or logged work), or the Customer Service agent who resolved it alone.
 */
class FeedbackPersonnelTest extends TestCase
{
    use DatabaseTransactions;

    protected Employee $cs;
    protected Employee $engineer;
    protected Employee $pending;
    protected Employee $released;

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'mysql']);
        config(['database.connections.mysql.database' => 'ticketing_system_test']);
        DB::purge('mysql');
        DB::reconnect('mysql');
        Cache::flush();

        // The reconnect above leaves the rollback transaction on the old connection, so rows these
        // tests write are committed to ticketing_system_test. Clear this file's own fixtures first.
        $this->assertSame('ticketing_system_test', DB::connection('mysql')->getDatabaseName());
        $ticketIds = DB::table('tickets')->where('ticket_number', 'like', 'TCK-FBPERS-%')->pluck('ticket_ID');
        DB::table('work_logs')->whereIn('ticket_id', $ticketIds)->delete();
        DB::table('ticket_audit_logs')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('ticket_assignments')->whereIn('ticket_ID', $ticketIds)->delete();
        DB::table('tickets')->whereIn('ticket_ID', $ticketIds)->delete();
        $empIds = DB::table('employees')->where('email', 'like', '%.fbpers@example.com')->pluck('emp_id');
        DB::table('work_logs')->whereIn('employee_id', $empIds)->delete();
        DB::table('ticket_audit_logs')->whereIn('action_by_ID', $empIds)->delete();
        DB::table('ticket_assignments')->whereIn('employee_ID', $empIds)->delete();
        DB::table('employees')->whereIn('emp_id', $empIds)->delete();

        DB::table('ticket_types')->updateOrInsert(['ticket_type_ID' => 1], ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('ticket_priorities')->updateOrInsert(['priority_ID' => 1], ['priority_name' => 'Low', 'color_code' => 'green', 'created_at' => now(), 'updated_at' => now()]);
        foreach ([2 => 'In Progress', 3 => 'Resolved', 4 => 'Closed'] as $id => $name) {
            DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => $id], ['status_name' => $name, 'created_at' => now(), 'updated_at' => now()]);
        }
        DB::table('clients')->updateOrInsert(['id' => 9601], [
            'client_name' => 'Feedback Customer', 'email' => 'cust.fbpers@example.com', 'contact_number' => '5559601',
            'address' => '9601 Road', 'status' => 1, 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->cs = $this->employee(89601, 'Cara', 'Santos', 'cs', 'customer service', 'Customer Service');
        $this->engineer = $this->employee(89602, 'Ana', 'Cruz', 'engineer', 'Service Engineer', 'Service');
        $this->pending = $this->employee(89603, 'Ben', 'Reyes', 'pending', 'Service Engineer', 'Service');
        $this->released = $this->employee(89604, 'Dan', 'Lim', 'released', 'Service Engineer', 'Service');
    }

    public function test_only_assignees_who_accepted_and_people_who_logged_work_are_rated(): void
    {
        $ticketId = $this->ticket('001', 3);
        $this->assign($ticketId, $this->engineer->emp_id, 'accepted');
        $this->assign($ticketId, $this->pending->emp_id, 'assigned');
        // Released by a take-over: no assignment row any more, but they logged work.
        DB::table('work_logs')->insert([
            'ticket_id' => $ticketId, 'employee_id' => $this->released->emp_id, 'task_description' => 'Initial diagnosis',
            'hours_spent' => 1, 'log_date' => now()->toDateString(), 'status' => 'approved',
            'created_at' => now(), 'updated_at' => now(),
        ]);

        $response = $this->actingAs($this->cs, 'api')->getJson("/api/tickets/{$ticketId}")->assertOk();

        $ids = collect($response->json('feedback_personnel'))->pluck('id')->sort()->values()->all();
        $this->assertSame([(int) $this->engineer->emp_id, (int) $this->released->emp_id], $ids);
        $this->assertFalse($response->json('feedback_resolved_by_cs_only'));
    }

    public function test_customer_service_resolving_alone_is_the_one_rated(): void
    {
        $ticketId = $this->ticket('002', 4);
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => $ticketId, 'action_type' => 'close', 'event_type' => 'close',
            'action_by_ID' => $this->cs->emp_id, 'actor_type' => 'cs',
            'before_state' => json_encode(['state' => 'Open']), 'after_state' => json_encode(['state' => 'Closed']),
            'details' => json_encode(['remarks' => 'Answered over the phone']), 'created_at' => now(),
        ]);

        $response = $this->actingAs($this->cs, 'api')->getJson("/api/tickets/{$ticketId}")->assertOk();

        $response->assertJsonPath('feedback_resolved_by_cs_only', true)
            ->assertJsonPath('feedback_personnel', [[
                'id' => (int) $this->cs->emp_id, 'name' => 'Cara Santos',
                'department' => 'Customer Service', 'jobTitle' => 'Customer Service',
            ]]);
    }

    public function test_an_open_ticket_has_nobody_to_rate_yet(): void
    {
        $ticketId = $this->ticket('003', 2);
        $this->assign($ticketId, $this->engineer->emp_id, 'accepted');

        $this->actingAs($this->cs, 'api')->getJson("/api/tickets/{$ticketId}")
            ->assertOk()
            ->assertJsonPath('feedback_personnel', [])
            ->assertJsonPath('feedback_resolved_by_cs_only', false);
    }

    private function employee(int $id, string $first, string $last, string $key, string $role, string $department): Employee
    {
        return Employee::create([
            'emp_id' => $id, 'first_name' => $first, 'last_name' => $last, 'email' => "{$key}.fbpers@example.com",
            'role' => $role, 'department' => $department, 'is_active' => 1, 'password_hash' => bcrypt('password'),
        ]);
    }

    private function ticket(string $suffix, int $statusId): int
    {
        return DB::table('tickets')->insertGetId([
            'ticket_number' => "TCK-FBPERS-{$suffix}", 'title' => 'Feedback ticket', 'description' => 'Test', 'created_by' => 9601,
            'ticket_type_ID' => 1, 'ticket_status_ID' => $statusId, 'priority_ID' => 1,
            'created_at' => now()->subDay(), 'updated_at' => now(),
        ]);
    }

    private function assign(int $ticketId, int $empId, string $status): void
    {
        DB::table('ticket_assignments')->insert([
            'ticket_ID' => $ticketId, 'employee_ID' => $empId, 'assigned_by' => $this->cs->emp_id, 'assignment_status' => $status,
            'assigned_at' => now()->subHours(3), 'accepted_at' => $status === 'accepted' ? now()->subHours(2) : null,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }
}
