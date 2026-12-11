<?php

namespace App\Jobs;

use App\Services\TicketNotificationService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;

/**
 * Executes employee-service notifications and emails off the HTTP request path.
 */
class DispatchNotificationJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;

    /** @var int[] */
    public array $backoff = [10, 30, 60];

    public int $timeout = 60;

    /**
     * @param array<int, mixed> $args
     */
    public function __construct(
        public readonly string $method,
        public readonly array $args = []
    ) {
        $this->onQueue((string) config('queue.connections.redis.queue', 'employee-service'));
    }

    public function handle(TicketNotificationService $notifications): void
    {
        $notifications->runSynchronously(function () use ($notifications): void {
            $notifications->{$this->method}(...$this->args);
        });
    }
}
