<?php

namespace App\Jobs;

use App\Services\MessageNotificationService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;

/**
 * Dispatches chat message in-app notifications, email alerts, and header broadcasts off the HTTP request path.
 */
class DispatchMessageNotificationsJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;

    /** @var int[] */
    public array $backoff = [10, 30, 60];

    public int $timeout = 60;

    public function __construct(
        public readonly int $ticketId,
        public readonly int $senderId,
        public readonly string $senderName,
        public readonly string $senderType,
        public readonly string $senderRole,
        public readonly string $messageText,
        public readonly int $attachmentCount = 0
    ) {
        $this->onQueue((string) config('queue.connections.redis.queue', 'messaging-service'));
    }

    public function handle(MessageNotificationService $notifications): void
    {
        $notifications->dispatchNotificationsForMessage(
            $this->ticketId,
            $this->senderId,
            $this->senderName,
            $this->senderType,
            $this->senderRole,
            $this->messageText,
            $this->attachmentCount
        );
    }
}
