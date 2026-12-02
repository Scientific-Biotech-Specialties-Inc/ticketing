<?php

namespace App\Services;

use Illuminate\Database\Query\Builder;
use Illuminate\Database\Query\JoinClause;

/**
 * The one place that decides which custom status label a ticket shows.
 *
 * A ticket's custom_status_id is only a label on top of its system status. It is shown only
 * while the label row is active and its base still matches the ticket's current system status:
 *   on_hold     needs status 11 (On Hold) or 7 (Pending)
 *   in_progress needs status 2 (In Progress)
 * Anything else (including 6, Pending Evaluation) shows no label. Other services write
 * tickets.ticket_status_ID directly without knowing about labels, so applying this rule at read
 * time is what keeps a stale column value from ever reaching a screen.
 *
 * employee-service has a twin of this class; keep the rule identical in both.
 */
class CustomStatusLabel
{
    public const BASE_ON_HOLD = 'on_hold';
    public const BASE_IN_PROGRESS = 'in_progress';

    public const ON_HOLD_STATUS_IDS = [11, 7];
    public const IN_PROGRESS_STATUS_IDS = [2];

    /**
     * Left join the effective label onto a ticket query and select it as
     * custom_status_eff_id / custom_status_name / custom_status_color. Call it after ->select().
     */
    public static function joinOnto(Builder $query, string $ticketAlias = 't', string $labelAlias = 'cts'): Builder
    {
        $query->leftJoin("custom_ticket_statuses as {$labelAlias}", function (JoinClause $join) use ($ticketAlias, $labelAlias) {
            $join->on("{$labelAlias}.id", '=', "{$ticketAlias}.custom_status_id")
                ->whereNull("{$labelAlias}.archived_at")
                ->where(function ($q) use ($ticketAlias, $labelAlias) {
                    $q->where(function ($q) use ($ticketAlias, $labelAlias) {
                        $q->where("{$labelAlias}.base_state", '=', self::BASE_ON_HOLD)
                            ->whereIn("{$ticketAlias}.ticket_status_ID", self::ON_HOLD_STATUS_IDS);
                    })->orWhere(function ($q) use ($ticketAlias, $labelAlias) {
                        $q->where("{$labelAlias}.base_state", '=', self::BASE_IN_PROGRESS)
                            ->whereIn("{$ticketAlias}.ticket_status_ID", self::IN_PROGRESS_STATUS_IDS);
                    });
                });
        });

        return $query->addSelect([
            "{$labelAlias}.id as custom_status_eff_id",
            "{$labelAlias}.name as custom_status_name",
            "{$labelAlias}.color_code as custom_status_color",
        ]);
    }

    /**
     * The custom_status payload for a row produced by joinOnto(), or null.
     */
    public static function fromJoinedRow(?object $row): ?array
    {
        if (!$row || empty($row->custom_status_eff_id)) {
            return null;
        }

        return [
            'id' => (int) $row->custom_status_eff_id,
            'name' => (string) $row->custom_status_name,
            'color_code' => (string) $row->custom_status_color,
        ];
    }

    /**
     * Whether a label with this base may show on a ticket with this system status.
     */
    public static function baseMatches(string $baseState, int $ticketStatusId): bool
    {
        return match ($baseState) {
            self::BASE_ON_HOLD => in_array($ticketStatusId, self::ON_HOLD_STATUS_IDS, true),
            self::BASE_IN_PROGRESS => in_array($ticketStatusId, self::IN_PROGRESS_STATUS_IDS, true),
            default => false,
        };
    }

    /**
     * The effective label for a raw tickets row (no join), using the cached active list.
     */
    public static function forTicket(?object $ticket): ?array
    {
        if (!$ticket || empty($ticket->custom_status_id)) {
            return null;
        }

        $row = app(CustomTicketStatusService::class)->findActive((int) $ticket->custom_status_id);
        if (!$row || !self::baseMatches($row['base_state'], (int) ($ticket->ticket_status_ID ?? 0))) {
            return null;
        }

        return [
            'id' => (int) $row['id'],
            'name' => (string) $row['name'],
            'color_code' => (string) $row['color_code'],
        ];
    }
}
