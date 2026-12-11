<?php

namespace App\Jobs;

use App\Services\TicketNotificationService;
use App\Services\TicketNumberGeneratorService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Dispatches post-commit ticket creation side effects off the HTTP request path.
 *
 * Moving CS alert fan-out, customer/staff transactional emails, Reverb broadcasts, and
 * initial welcome chat messages to the queue worker keeps POST /tickets fast and prevents
 * slow downstream mail APIs from exhausting PHP-FPM workers.
 */
class DispatchTicketCreatedSideEffectsJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    /** Best-effort side effects should not duplicate emails/alerts on partial failure. */
    public int $tries = 1;

    public int $timeout = 60;

    public function __construct(
        public readonly int $ticketId,
        public readonly string $ticketNumber,
        public readonly string $title,
        public readonly int $actorId,
        public readonly bool $isInternal,
        public readonly ?int $categoryId,
        public readonly int $priorityId,
        public readonly int $statusId,
    ) {}

    public function handle(TicketNotificationService $notifications): void
    {
        $notifications->runSynchronously(function () use ($notifications): void {
            if ($this->isInternal) {
                $this->handleInternal($notifications);
            } else {
                $this->handleExternal($notifications);
            }

            $this->broadcastCreated($notifications);
            $this->sendInitialChatMessage();
        });
    }

    private function handleExternal(TicketNotificationService $notifications): void
    {
        $ticketRef = TicketNumberGeneratorService::refFor($this->ticketId, $this->ticketNumber);
        $clientName = DB::table('clients')->where('id', $this->actorId)->value('client_name') ?? 'Customer';

        try {
            $notifications->dispatchAlert(
                'new_ticket',
                'New Ticket Created',
                "New Ticket {$ticketRef}: \"{$this->title}\" has been created by {$clientName}.",
                $this->ticketId,
                ['ticket_id' => $this->ticketId, 'title' => $this->title]
            );

            $notifications->notifyCustomer(
                $this->actorId,
                'Ticket Created',
                "Your ticket {$ticketRef}: \"{$this->title}\" has been created successfully. Our team will review it shortly.",
                $this->ticketId,
                null,
                null,
                $this->actorId
            );

            $categoryName = $this->categoryId
                ? (DB::table('problem_categories')->where('problem_category_ID', $this->categoryId)->value('category_name') ?? '')
                : 'Unclassified';
            $priorityName = DB::table('ticket_priorities')->where('priority_ID', $this->priorityId)->value('priority_name') ?? '';

            $notifications->sendCustomerEmail(
                $this->actorId,
                'Ticket Created',
                "Your ticket {$this->ticketNumber}: \"{$this->title}\" has been created successfully.",
                $this->ticketId,
                $this->title,
                $categoryName,
                $priorityName,
                null,
                [],
                $this->actorId
            );
        } catch (\Throwable $e) {
            Log::error('DispatchTicketCreatedSideEffectsJob: Failed to dispatch external notifications', [
                'ticket_ID' => $this->ticketId,
                'error' => $e->getMessage(),
            ]);
        }
    }

    private function handleInternal(TicketNotificationService $notifications): void
    {
        try {
            $notifications->dispatchAlert(
                'new_ticket',
                'New Internal Ticket Created',
                "New internal ticket {$this->ticketNumber}: \"{$this->title}\" has been created and awaits delegation.",
                $this->ticketId,
                [
                    'ticket_id' => $this->ticketId,
                    'ticket_ref' => $this->ticketNumber,
                    'title' => $this->title,
                ]
            );

            $notifications->notifyRecipient(
                $this->actorId,
                'employee',
                'Internal Ticket Created',
                "Your internal ticket {$this->ticketNumber}: \"{$this->title}\" has been submitted successfully.",
                $this->ticketId,
                [
                    'ticket_id' => $this->ticketId,
                    'ticket_ref' => $this->ticketNumber,
                    'title' => $this->title,
                ],
                'new_ticket'
            );
        } catch (\Throwable $e) {
            Log::error('DispatchTicketCreatedSideEffectsJob: Failed to dispatch internal notifications', [
                'ticket_ID' => $this->ticketId,
                'error' => $e->getMessage(),
            ]);
        }
    }

    private function broadcastCreated(TicketNotificationService $notifications): void
    {
        try {
            $statusName = DB::table('ticket_statuses')
                ->where('ticket_status_ID', $this->statusId)
                ->value('status_name') ?? 'Open';

            $payload = [
                'status' => $statusName,
                'title' => $this->title,
            ];
            if (!$this->isInternal) {
                $payload['customer_id'] = $this->actorId;
            }

            $notifications->broadcastTicketChange('created', $this->ticketId, $payload);
        } catch (\Throwable $e) {
            Log::error('DispatchTicketCreatedSideEffectsJob: Failed to broadcast ticket creation', [
                'ticket_ID' => $this->ticketId,
                'error' => $e->getMessage(),
            ]);
        }
    }

    private function sendInitialChatMessage(): void
    {
        try {
            Http::timeout(5)->withHeaders([
                'X-Internal-Token' => env('INTERNAL_TOKEN'),
            ])->post(config('services.messaging.url') . "/api/internal/tickets/{$this->ticketId}/messages", [
                'message' => "Hi! I am the Customer Support Assistant. A representative will be with you shortly. For your reference, this chat is for your ticket: {$this->ticketNumber}.",
                'sender_name' => 'Customer Support Assistant',
                'sender_type' => 'cs',
                'sender_id' => null,
            ]);
        } catch (\Throwable $e) {
            Log::warning("DispatchTicketCreatedSideEffectsJob: Failed to send initial chat message for ticket {$this->ticketId}: " . $e->getMessage());
        }
    }
}
