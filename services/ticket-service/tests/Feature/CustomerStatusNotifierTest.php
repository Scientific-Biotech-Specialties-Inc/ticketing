<?php

namespace Tests\Feature;

use App\Jobs\DispatchNotificationJob;
use App\Services\CustomerStatusNotifier;
use App\Services\TicketNotificationService;
use App\Services\TicketStateMachine;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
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

    public function test_cs_close_and_cancel_notify_and_email_customer_and_assigned_employee(): void
    {
        $empUid = uniqid();
        $empId = (int) DB::table('employees')->insertGetId([
            'first_name' => 'Eng',
            'last_name' => 'Tech',
            'email' => "eng.{$empUid}@example.test",
            'role' => 'employee',
            'department' => 'IT',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        if (\Illuminate\Support\Facades\Schema::hasTable('notification_channels')) {
            DB::table('notification_channels')->updateOrInsert(
                ['alert_key' => 'status_update'],
                [
                    'title' => 'Status Update',
                    'badge' => 'Lifecycle',
                    'badge_color' => 'bg-emerald-50 text-emerald-700 border-emerald-200',
                    'channel' => 'in_app',
                    'default_channel' => 'both',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]
            );
            // Switching directly in DB must take effect immediately (no cross-service stale cache).
            DB::table('notification_channels')->where('alert_key', 'status_update')->update(['channel' => 'both']);
        }

        $cs = (object) ['emp_id' => 1, 'role' => 'customer service'];
        $ticketId = $this->ticket([
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_RESOLVED,
            'assigned_to' => $empId,
        ]);

        app(\App\Services\TicketService::class)->closeTicket($ticketId, $cs, 'Verified fixed');
        app()->terminate();

        $this->assertCount(1, $this->customerNotifications($ticketId));
        $this->assertSame(
            ['Assigned Ticket Closed'],
            DB::table('notifications')->where('ticket_id', $ticketId)->where('recipient_type', 'employee')->where('recipient_id', $empId)->pluck('title')->all()
        );

        Http::assertSent(function ($request) use ($empUid) {
            return str_contains($request->url(), '/api/email/dispatch-event')
                && ($request->data()['eventKey'] ?? null) === 'ticket_closed'
                && ($request->data()['to'] ?? null) === "eng.{$empUid}@example.test";
        });

        Http::assertSent(function ($request) {
            return str_contains($request->url(), '/api/email/dispatch-event')
                && ($request->data()['eventKey'] ?? null) === 'ticket_closed'
                && str_starts_with((string) ($request->data()['to'] ?? ''), 'notify.');
        });
    }

    public function test_cs_hold_and_resume_send_emails_and_in_app_notifications(): void
    {
        $empUid = uniqid();
        $empId = (int) DB::table('employees')->insertGetId([
            'first_name' => 'Hold',
            'last_name' => 'Tech',
            'email' => "hold.{$empUid}@example.test",
            'role' => 'employee',
            'department' => 'IT',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        if (\Illuminate\Support\Facades\Schema::hasTable('notification_channels')) {
            DB::table('notification_channels')->where('alert_key', 'status_update')->update(['channel' => 'both']);
        }

        $cs = (object) ['emp_id' => 1, 'role' => 'customer service'];
        $ticketId = $this->ticket([
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_IN_PROGRESS,
            'in_progress_owner' => TicketStateMachine::OWNER_EMPLOYEE,
            'assigned_to' => $empId,
        ]);

        $ticketService = app(\App\Services\TicketService::class);
        $holdRes = $ticketService->holdTicket($ticketId, $cs, 'Waiting on replacement sensor');
        $this->assertSame(200, $holdRes['status']);
        app()->terminate();

        $resumeRes = $ticketService->resumeTicket($ticketId, $cs);
        $this->assertSame(200, $resumeRes['status']);
        app()->terminate();

        $this->assertSame(
            ['Ticket Placed On Hold', 'Ticket Resumed'],
            $this->customerNotifications($ticketId)->pluck('title')->all()
        );

        Http::assertSent(function ($request) use ($empUid) {
            return str_contains($request->url(), '/api/email/dispatch-event')
                && ($request->data()['eventKey'] ?? null) === 'ticket_status_changed'
                && ($request->data()['to'] ?? null) === "hold.{$empUid}@example.test";
        });

        Http::assertSent(function ($request) {
            return str_contains($request->url(), '/api/email/dispatch-event')
                && ($request->data()['eventKey'] ?? null) === 'ticket_status_changed'
                && str_starts_with((string) ($request->data()['to'] ?? ''), 'notify.');
        });

        $csTicketId = $this->ticket([
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_IN_PROGRESS,
            'in_progress_owner' => TicketStateMachine::OWNER_CS,
            'assigned_to' => $empId,
        ]);
        $cancelRes = $ticketService->cancelTicket($csTicketId, $cs, 'Cancelled by CS');
        $this->assertSame(200, $cancelRes['status']);
        app()->terminate();

        $this->assertSame(
            ['Ticket Cancelled'],
            $this->customerNotifications($csTicketId)->pluck('title')->all()
        );
        $this->assertSame(
            ['Assigned Ticket Cancelled'],
            DB::table('notifications')->where('ticket_id', $csTicketId)->where('recipient_type', 'employee')->where('recipient_id', $empId)->orderBy('id')->pluck('title')->all()
        );
        $this->assertSame(
            ['Assigned Ticket Placed On Hold', 'Assigned Ticket Resumed'],
            DB::table('notifications')->where('ticket_id', $ticketId)->where('recipient_type', 'employee')->where('recipient_id', $empId)->orderBy('id')->pluck('title')->all()
        );
    }

    public function test_notifications_and_emails_are_dispatched_asynchronously_to_the_queue(): void
    {
        Queue::fake();

        $empId = (int) DB::table('employees')->insertGetId([
            'first_name' => 'Async',
            'last_name' => 'Tech',
            'email' => 'async.' . uniqid() . '@example.test',
            'role' => 'employee',
            'department' => 'IT',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $notifications = app(TicketNotificationService::class);
        $notifications->notifyRecipient($empId, 'employee', 'Ticket Updated', 'Async check', $this->ticketId, null, 'status_update');
        $notifications->sendCustomerEmail($this->clientId, 'Ticket Cancelled', 'Cancelled async', $this->ticketId, 'Status notify', 'General', 'Medium', 'ticket_status_changed');
        $notifications->sendTicketEmail($empId, 'Assigned Ticket Closed', 'Closed async', $this->ticketId, 'Status notify', 'General', 'Medium', 'ticket_closed');
        $notifications->sendReminderNotification($empId, $this->ticketId, 'Status notify', 'Reminder', 'Please check', ['type' => 'ticket_reminder'], 'On Track', null, 'Checking in');

        Queue::assertPushedOn('ticket-service', DispatchNotificationJob::class);
        Queue::assertPushed(DispatchNotificationJob::class, 4);

        $cs = (object) ['emp_id' => 1, 'role' => 'customer service'];
        $closeTicketId = $this->ticket([
            'ticket_status_ID' => TicketStateMachine::STATUS_ID_RESOLVED,
            'assigned_to' => $empId,
        ]);
        app(\App\Services\TicketService::class)->closeTicket($closeTicketId, $cs, 'Closing async');
        app()->terminate();

        Queue::assertPushed(DispatchNotificationJob::class, function (DispatchNotificationJob $job) use ($closeTicketId) {
            return $job->method === 'dispatchStatusNotification'
                && ($job->args[0] ?? null) === $closeTicketId
                && ($job->args[1] ?? null) === 'Closed';
        });
    }
}
