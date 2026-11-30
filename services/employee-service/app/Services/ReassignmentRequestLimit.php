<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Caps how many reassignment requests one employee may submit for the same ticket.
 *
 * The policy lives in configuration-service's "windows" section (reassignmentLimitEnabled,
 * maxReassignmentRequests). It is cached under the same key configuration-service clears on
 * save, so a Super Admin change applies on the next request. If configuration-service cannot
 * be reached the limit is treated as off, so employees are never blocked by an outage.
 */
class ReassignmentRequestLimit
{
    public const CACHE_KEY = 'ticket:config:windows';

    /**
     * @return array{enabled: bool, max: int}
     */
    public function policy(): array
    {
        try {
            $val = Cache::remember(self::CACHE_KEY, 300, function () {
                $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $response = Http::timeout(5)->get("{$configUrl}/api/ticket-configurations/windows");
                if (!$response->successful()) {
                    return [];
                }
                $json = $response->json();

                return (array) ($json['value'] ?? $json);
            });
        } catch (\Throwable $e) {
            Log::warning('Failed to fetch reassignment limit from configuration-service: ' . $e->getMessage());
            $val = [];
        }

        $val = (array) $val;

        return [
            'enabled' => (bool) ($val['reassignmentLimitEnabled'] ?? false),
            'max' => max(1, (int) ($val['maxReassignmentRequests'] ?? 3)),
        ];
    }

    /**
     * Number of reassignment requests this employee has already submitted for the ticket,
     * whatever their outcome (pending, approved, denied or superseded).
     */
    public function usedCount(int $ticketId, int $empId): int
    {
        return DB::table('reassignment_requests')
            ->where('ticket_id', $ticketId)
            ->where('employee_id', $empId)
            ->count();
    }

    /**
     * A 422 response when the employee has used every allowed request for this ticket, otherwise null.
     */
    public function blockedResponse(int $ticketId, int $empId): ?array
    {
        $policy = $this->policy();
        if (!$policy['enabled']) {
            return null;
        }

        $used = $this->usedCount($ticketId, $empId);
        if ($used < $policy['max']) {
            return null;
        }

        $noun = $policy['max'] === 1 ? 'request' : 'requests';

        return [
            'status' => 422,
            'data' => [
                'message' => "You have reached the limit of {$policy['max']} reassignment {$noun} for this ticket.",
                'code' => 'REASSIGNMENT_LIMIT_REACHED',
                'limit' => $policy['max'],
                'used' => $used,
            ],
        ];
    }
}
