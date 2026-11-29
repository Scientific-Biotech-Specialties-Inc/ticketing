<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Twin of ticket-service's CustomStatusLabel: decides which custom status label a ticket shows.
 * Keep the rule identical in both services.
 *
 * custom_ticket_statuses belongs to ticket-service. This is a read only display lookup, allowed
 * only because the database is shared on purpose. A label shows only while the row is active and
 * its base matches the ticket's current system status:
 *   on_hold     needs status 11 (On Hold) or 7 (Pending)
 *   in_progress needs status 2 (In Progress)
 * The direct status writers in this service clear custom_status_id, but correctness comes from
 * this rule: a stale value is never shown.
 */
class CustomStatusLabel
{
    /** Active rows by id, loaded once per request (no shared cache to go stale across services). */
    private static ?array $active = null;

    public static function baseMatches(string $baseState, int $ticketStatusId): bool
    {
        return match ($baseState) {
            'on_hold' => in_array($ticketStatusId, [11, 7], true),
            'in_progress' => $ticketStatusId === 2,
            default => false,
        };
    }

    /**
     * The custom_status payload ({id, name, color_code}) for a ticket row that carries
     * custom_status_id and ticket_status_ID, or null.
     */
    public static function forTicket(?object $ticket): ?array
    {
        if (!$ticket || empty($ticket->custom_status_id)) {
            return null;
        }

        $row = self::active()[(int) $ticket->custom_status_id] ?? null;
        if (!$row || !self::baseMatches($row['base_state'], (int) ($ticket->ticket_status_ID ?? 0))) {
            return null;
        }

        return ['id' => $row['id'], 'name' => $row['name'], 'color_code' => $row['color_code']];
    }

    private static function active(): array
    {
        if (self::$active !== null) {
            return self::$active;
        }

        try {
            if (!Schema::hasTable('custom_ticket_statuses')) {
                return self::$active = [];
            }
            self::$active = DB::table('custom_ticket_statuses')
                ->whereNull('archived_at')
                ->get(['id', 'name', 'color_code', 'base_state'])
                ->mapWithKeys(fn ($r) => [(int) $r->id => [
                    'id' => (int) $r->id,
                    'name' => (string) $r->name,
                    'color_code' => (string) $r->color_code,
                    'base_state' => (string) $r->base_state,
                ]])
                ->all();
        } catch (\Throwable $e) {
            Log::warning('Custom ticket statuses unavailable for display: ' . $e->getMessage());
            self::$active = [];
        }

        return self::$active;
    }
}
