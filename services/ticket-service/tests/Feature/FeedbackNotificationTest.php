<?php

namespace Tests\Feature;

use App\Models\Client;
use App\Services\FeedbackNotificationService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * When a customer leaves feedback, the staff who worked the ticket are notified: the assigned
 * employees, the team lead and branch admin of the ticket's branch, the branch's CS and Head of CS.
 * Nobody from another branch.
 */
class FeedbackNotificationTest extends TestCase
{
    use DatabaseTransactions;

    private const BRANCH = 981;
    private const OTHER_BRANCH = 982;

    private Client $customer;
    private int $ticketId;
    private array $emp = [];

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response([], 200)]);
        Cache::flush();

        foreach ([self::BRANCH, self::OTHER_BRANCH] as $id) {
            DB::table('branches')->updateOrInsert(['id' => $id], [
                'slug' => "fbn-{$id}", 'name' => "FBN Branch {$id}", 'code' => "F{$id}", 'is_active' => 1,
                'created_at' => now(), 'updated_at' => now(),
            ]);
        }

        $uid = uniqid();
        $this->customer = Client::create([
            'client_name' => "FBN Client {$uid}", 'email' => "fbn.{$uid}@example.test", 'contact_number' => '1', 'address' => 'x',
        ]);

        $this->emp['engineer'] = $this->employee('Engineer', 'Service', null, self::BRANCH);
        $this->emp['lead'] = $this->employee('Service Manager', 'Service', 'Manager', self::BRANCH);
        $this->emp['admin'] = $this->employee('admin', 'IT', 'Admin', self::BRANCH);
        $this->emp['cs'] = $this->employee('customer service', 'Customer Service', null, self::BRANCH);
        $this->emp['head_cs'] = $this->employee('head of cs', 'Customer Service', null, null);
        $this->emp['other_cs'] = $this->employee('customer service', 'Customer Service', null, self::OTHER_BRANCH);
        $this->emp['other_lead'] = $this->employee('Service Manager', 'Service', 'Manager', self::OTHER_BRANCH);
        $this->emp['other_admin'] = $this->employee('admin', 'IT', 'Admin', self::OTHER_BRANCH);

        $this->ticketId = $this->ticket(TicketStateMachine::STATUS_ID_CLOSED);
        DB::table('ticket_assignments')->insert([
            'ticket_ID' => $this->ticketId, 'employee_ID' => $this->emp['engineer'], 'assigned_by' => $this->emp['cs'],
            'assignment_status' => 'accepted', 'assigned_at' => now(), 'completed_at' => now(),
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function employee(string $role, string $department, ?string $position, ?int $branchId): int
    {
        $id = random_int(700000, 799999);
        while (DB::table('employees')->where('emp_id', $id)->exists()) {
            $id++;
        }
        DB::table('employees')->insert([
            'emp_id' => $id, 'first_name' => 'FBN', 'last_name' => $role, 'email' => "fbn.{$id}@example.test",
            'role' => $role, 'department' => $department, 'position_level' => $position,
            'branch_id' => $branchId, 'is_active' => 1, 'is_ticketing_employee' => 1, 'password_hash' => 'x',
        ]);

        return $id;
    }

    private function ticket(int $statusId): int
    {
        DB::table('ticket_statuses')->updateOrInsert(['ticket_status_ID' => $statusId], [
            'status_name' => $statusId === TicketStateMachine::STATUS_ID_CLOSED ? 'Closed' : 'Open',
            'created_at' => now(), 'updated_at' => now(),
        ]);

        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'FBN-' . uniqid(), 'title' => 'Feedback notify', 'description' => 'x',
            'created_by' => $this->customer->id, 'is_internal' => 0, 'branch_id' => 'fbn-' . self::BRANCH,
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => $statusId, 'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function notifiedIds(int $ticketId): array
    {
        return DB::table('notifications')->where('ticket_id', $ticketId)->where('recipient_type', 'employee')
            ->where('title', 'Customer Feedback Received')
            ->pluck('recipient_id')->map(fn ($id) => (int) $id)->sort()->values()->all();
    }

    public function test_the_ticket_staff_of_its_branch_are_notified(): void
    {
        $this->actingAs($this->customer, 'api')
            ->postJson("/api/tickets/{$this->ticketId}/feedback-received", ['rating' => 4.5])
            ->assertOk();

        $expected = [$this->emp['engineer'], $this->emp['lead'], $this->emp['admin'], $this->emp['cs'], $this->emp['head_cs']];
        sort($expected);
        $notified = $this->notifiedIds($this->ticketId);

        foreach ($expected as $id) {
            $this->assertContains($id, $notified);
        }
        foreach (['other_cs', 'other_lead', 'other_admin'] as $key) {
            $this->assertNotContains($this->emp[$key], $notified, "{$key} is in another branch");
        }

        $row = DB::table('notifications')->where('ticket_id', $this->ticketId)->where('recipient_id', $this->emp['engineer'])->first();
        $this->assertStringContainsString('(4.5/5)', $row->message);
        $this->assertSame(FeedbackNotificationService::TYPE, json_decode((string) $row->data, true)['type']);
    }

    public function test_a_repeat_call_does_not_notify_twice(): void
    {
        $this->actingAs($this->customer, 'api')->postJson("/api/tickets/{$this->ticketId}/feedback-received", ['rating' => 5])->assertOk();
        $first = count($this->notifiedIds($this->ticketId));

        $this->actingAs($this->customer, 'api')->postJson("/api/tickets/{$this->ticketId}/feedback-received", ['rating' => 5])
            ->assertOk()->assertJson(['notified' => 0]);
        $this->assertCount($first, $this->notifiedIds($this->ticketId));
    }

    public function test_another_customer_or_an_open_ticket_is_refused(): void
    {
        $uid = uniqid();
        $stranger = Client::create([
            'client_name' => "FBN Stranger {$uid}", 'email' => "fbn.s.{$uid}@example.test", 'contact_number' => '1', 'address' => 'x',
        ]);
        $this->actingAs($stranger, 'api')->postJson("/api/tickets/{$this->ticketId}/feedback-received")->assertNotFound();

        $open = $this->ticket(TicketStateMachine::STATUS_ID_OPEN);
        $this->actingAs($this->customer, 'api')->postJson("/api/tickets/{$open}/feedback-received")->assertNotFound();

        $this->assertSame([], $this->notifiedIds($this->ticketId));
        $this->assertSame([], $this->notifiedIds($open));
    }
}
