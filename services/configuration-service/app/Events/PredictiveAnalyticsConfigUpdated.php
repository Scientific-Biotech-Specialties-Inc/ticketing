<?php

namespace App\Events;

use Illuminate\Broadcasting\Channel;
use Illuminate\Broadcasting\InteractsWithSockets;
use Illuminate\Contracts\Broadcasting\ShouldBroadcastNow;
use Illuminate\Foundation\Events\Dispatchable;
use Illuminate\Queue\SerializesModels;

class PredictiveAnalyticsConfigUpdated implements ShouldBroadcastNow
{
    use Dispatchable, InteractsWithSockets, SerializesModels;

    public array $config;
    public ?int $actingUserId;

    /**
     * Create a new event instance.
     */
    public function __construct(array $config, ?int $actingUserId = null)
    {
        $this->config = $config;
        $this->actingUserId = $actingUserId;
    }

    /**
     * Get the channels the event should broadcast on.
     *
     * @return array<int, \Illuminate\Broadcasting\Channel>
     */
    public function broadcastOn(): array
    {
        return [
            new Channel('ticket-config'),
            new Channel('ticket-updates'),
        ];
    }

    /**
     * The event's broadcast name.
     */
    public function broadcastAs(): string
    {
        return 'predictive.analytics.config.updated';
    }

    /**
     * Get the data to broadcast.
     *
     * @return array<string, mixed>
     */
    public function broadcastWith(): array
    {
        return [
            'key' => 'predictive_analytics',
            'value' => $this->config,
            'enabled' => (bool) ($this->config['enabled'] ?? true),
            'acting_user_id' => $this->actingUserId,
            'updated_at' => now()->toIso8601String(),
        ];
    }
}
