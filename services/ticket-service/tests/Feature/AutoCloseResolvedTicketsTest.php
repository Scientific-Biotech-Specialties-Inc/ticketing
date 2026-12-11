<?php

namespace Tests\Feature;

use App\Models\Employee;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class AutoCloseResolvedTicketsTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH_ID = 931;
    private const CLIENT_ID = 9301;

    private int $empId;

    protected function setUp(): void
    {
        parent::setUp();

        Cache::flush();

        DB::table('ticket_audit_logs')->whereIn('ticket_ID', function ($q) {
            $q->select('ticket_ID')->from('tickets')->where('branch_id', (string) self::BRANCH_ID);
        })->delete();
        DB::table('tickets')->where('branch_id', (string) self::BRANCH_ID)->delete();
        DB::table('employees')->where('email', 'emp.rita.autoclose@example.com')->delete();

        DB::table('branches')->updateOrInsert(
            ['id' => self::BRANCH_ID],
            ['slug' => 'branch-931', 'name' => 'Branch 931', 'code' => 'B931', 'is_active' => 1, 'created_at' => now(), 'updated_at' => now()]
        );
        DB::table('problem_categories')->updateOrInsert(
            ['problem_category_ID' => 1],
            ['category_name' => 'Hardware', 'created_at' => now(), 'updated_at' => now()]
        );
        DB::table('ticket_types')->updateOrInsert(
            ['ticket_type_ID' => 1],
            ['type_name' => 'Incident', 'created_at' => now(), 'updated_at' => now()]
        );
        DB::table('ticket_priorities')->updateOrInsert(
            ['priority_ID' => 1],
            ['priority_name' => 'Low', 'color_code' => 'green', 'created_at' => now(), 'updated_at' => now()]
        );
        foreach ([3 => 'Resolved', 4 => 'Closed', 5 => 'Reopened'] as $id => $name) {
            DB::table('ticket_statuses')->updateOrInsert(
                ['ticket_status_ID' => $id],
                ['status_name' => $name, 'created_at' => now(), 'updated_at' => now()]
            );
        }
        DB::table('clients')->updateOrInsert(
            ['id' => self::CLIENT_ID],
            [
                'client_name' => 'Client 9301',
                'email' => 'client9301@example.com',
                'contact_number' => '5559301',
                'address' => '9301 Client Way',
                'status' => 1,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );
        $employee = Employee::create([
            'first_name' => 'Rita',
            'last_name' => 'Requester',
            'email' => 'emp.rita.autoclose@example.com',
            'role' => 'technician',
            'department' => 'Field Services',
            'branch_id' => self::BRANCH_ID,
            'branch' => 'branch-931',
            'is_active' => 1,
            'is_ticketing_employee' => 1,
            'password_hash' => bcrypt('password'),
        ]);
        $this->empId = (int) $employee->emp_id;
    }

    public function test_customer_and_internal_tickets_past_the_window_are_closed(): void
    {
        $this->useWindowConfig(['autoCloseEnabled' => true, 'autoCloseWindowDays' => 2]);

        $customerOld = $this->insertResolvedTicket('TCK-AC-CUST-OLD', 72, false);
        $internalOld = $this->insertResolvedTicket('TCK-AC-INT-OLD', 72, true);
        $customerRecent = $this->insertResolvedTicket('TCK-AC-CUST-NEW', 4, false);

        $this->artisan('tickets:auto-close-internal')->assertExitCode(0);

        $this->assertSame(4, $this->statusOf($customerOld));
        $this->assertSame(4, $this->statusOf($internalOld));
        $this->assertSame(3, $this->statusOf($customerRecent));
        $this->assertNotNull(DB::table('tickets')->where('ticket_ID', $customerOld)->value('closed_at'));
        $this->assertSame(1, DB::table('ticket_audit_logs')->where('ticket_ID', $customerOld)->where('actor_type', 'system')->count());
    }

    public function test_nothing_is_closed_when_auto_close_is_disabled(): void
    {
        $this->useWindowConfig(['autoCloseEnabled' => false, 'autoCloseWindowDays' => 2]);

        $customerOld = $this->insertResolvedTicket('TCK-AC-CUST-OFF', 72, false);
        $internalOld = $this->insertResolvedTicket('TCK-AC-INT-OFF', 72, true);

        $this->artisan('tickets:auto-close-internal')->assertExitCode(0);

        $this->assertSame(3, $this->statusOf($customerOld));
        $this->assertSame(3, $this->statusOf($internalOld));
    }

    public function test_the_configured_number_of_days_is_used(): void
    {
        $this->useWindowConfig(['autoCloseEnabled' => true, 'autoCloseWindowDays' => 5]);

        $fourDaysAgo = $this->insertResolvedTicket('TCK-AC-4D', 96, false);
        $sixDaysAgo = $this->insertResolvedTicket('TCK-AC-6D', 144, false);

        $this->artisan('tickets:auto-close-internal')->assertExitCode(0);

        $this->assertSame(3, $this->statusOf($fourDaysAgo));
        $this->assertSame(4, $this->statusOf($sixDaysAgo));
    }

    private function useWindowConfig(array $overrides): void
    {
        Cache::put('ticket:config:windows', array_merge([
            'reopenEnabled' => true,
            'reopenWindowDays' => 2,
            'autoCloseEnabled' => true,
            'autoCloseWindowDays' => 2,
            'reassignmentLimitEnabled' => false,
            'maxReassignmentRequests' => 3,
        ], $overrides), 300);
    }

    private function insertResolvedTicket(string $number, int $resolvedHoursAgo, bool $internal): int
    {
        $now = Carbon::now();

        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => $number,
            'title' => 'Auto-close fixture ' . $number,
            'description' => 'Resolved and waiting',
            'created_by' => $internal ? 1 : self::CLIENT_ID,
            'requested_by' => $internal ? $this->empId : null,
            'is_internal' => $internal ? 1 : 0,
            'branch_id' => (string) self::BRANCH_ID,
            'problem_category_ID' => 1,
            'ticket_type_ID' => 1,
            'ticket_status_ID' => 3,
            'priority_ID' => 1,
            'resolved_at' => $now->copy()->subHours($resolvedHoursAgo),
            'created_at' => $now->copy()->subDays(10),
            'updated_at' => $now,
        ], 'ticket_ID');
    }

    private function statusOf(int $ticketId): int
    {
        return (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_status_ID');
    }
}
