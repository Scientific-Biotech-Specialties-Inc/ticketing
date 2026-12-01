<?php

namespace Tests\Feature;

use App\Services\CustomerStatusNotifier;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

/**
 * The customer hears about every status change they can see (close, hold, resolve...), once.
 */
class CustomerStatusNotifierTest extends TestCase
{
    use DatabaseTransactions;

    private int $clientId;
    private int $ticketId;

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response([], 200)]);
        Mail::fake();
        Cache::flush();

        $uid = uniqid();
        $this->clientId = (int) DB::table('clients')->insertGetId([
            'client_name' => "Notify Client {$uid}", 'email' => "notify.{$uid}@example.test",
            'contact_number' => '1', 'address' => 'x', 'created_at' => now(), 'updated_at' => now(),
        ]);
        $this->ticketId = $this->ticket();
    }

    private function ticket(array $over = []): int
    {
        return (int) DB::table('tickets')->insertGetId(array_merge([
            'ticket_number' => 'CSN-' . uniqid(),
            'title' => 'Status notify',
            'description' => 'Status notify',
            'created_by' => $this->clientId,
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_IN_PROGRESS,
            'is_internal' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ], $over));
    }

    private function customerNotifications(int $ticketId): \Illuminate\Support\Collection
    {
        return DB::table('notifications')->where('ticket_id', $ticketId)->where('recipient_type', 'client')->get();
    }

    public function test_closing_notifies_the_customer(): void
    {
        app(CustomerStatusNotifier::class)->send($this->ticketId, 'Closed', now()->startOfSecond());

        $rows = $this->customerNotifications($this->ticketId);
        $this->assertCount(1, $rows);
        $this->assertSame('Ticket Closed: Submit Your Feedback', $rows->first()->title);
        $this->assertSame($this->clientId, (int) $rows->first()->recipient_id);
        // Clicking it opens the ticket's feedback section in the customer portal.
        $data = json_decode((string) $rows->first()->data, true);
        $this->assertSame('feedback_request', $data['type']);
        $this->assertSame("/history/{$this->ticketId}?feedback=1", $data['link']);
    }

    public function test_no_duplicate_when_the_action_already_told_the_customer(): void
    {
        $startedAt = now()->startOfSecond();
        app(\App\Services\TicketNotificationService::class)
            ->notifyCustomer($this->clientId, 'Ticket Resolved', 'Resolved with proof.', $this->ticketId);

        app(CustomerStatusNotifier::class)->send($this->ticketId, 'Resolved', $startedAt);

        $this->assertCount(1, $this->customerNotifications($this->ticketId));
    }

    public function test_internal_tickets_do_not_notify_a_customer(): void
    {
        $internal = $this->ticket(['is_internal' => 1]);

        app(CustomerStatusNotifier::class)->send($internal, 'Closed', now()->startOfSecond());

        $this->assertCount(0, $this->customerNotifications($internal));
    }

    public function test_only_customer_visible_changes_made_by_staff_are_sent(): void
    {
        $this->assertSame('Closed', CustomerStatusNotifier::label(TicketStateMachine::STATE_CLOSED));
        $this->assertSame('On Hold', CustomerStatusNotifier::label(TicketStateMachine::STATE_ON_HOLD));
        $this->assertNull(CustomerStatusNotifier::label(TicketStateMachine::STATE_ESCALATED));

        // CS handing in progress work to an engineer looks the same to the customer: nothing queued.
        $notifier = app(CustomerStatusNotifier::class);
        $notifier->scheduleFor($this->ticketId, TicketStateMachine::STATE_IN_PROGRESS_CS, TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE, 'cs', now());
        // The customer closing their own ticket is not told about it.
        $notifier->scheduleFor($this->ticketId, TicketStateMachine::STATE_RESOLVED, TicketStateMachine::STATE_CLOSED, 'customer', now());
        app()->terminate();

        $this->assertCount(0, $this->customerNotifications($this->ticketId));
    }

    public function test_a_staff_close_through_the_state_machine_notifies_after_the_request(): void
    {
        $ticketId = $this->ticket(['ticket_status_ID' => TicketStateMachine::STATUS_ID_RESOLVED]);
        $cs = (object) ['emp_id' => 1, 'role' => 'customer service'];

        $result = app(TicketStateMachine::class)->applyTransition($ticketId, 'close', [], $cs);
        $this->assertTrue($result['data']['transitioned'] ?? false);
        $this->assertCount(0, $this->customerNotifications($ticketId), 'Sent after the request, not during it.');

        app()->terminate();

        $this->assertSame(['Ticket Closed: Submit Your Feedback'], $this->customerNotifications($ticketId)->pluck('title')->all());
    }
}
