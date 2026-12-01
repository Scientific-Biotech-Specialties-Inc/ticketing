<?php

namespace Ticketing\Auth\Triage;

use Carbon\Carbon;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;

/**
 * Shared atomic triage lease store for preventing concurrent CS triage collisions.
 *
 * Uses row-level locks in the shared ticketing database so ticket-service and
 * employee-service enforce the exact same active lease state and expiration rules.
 */
class TicketTriageLockStore
{
    public const DEFAULT_TTL_SECONDS = 180;

    /**
     * Acquire or extend a triage lease for the given ticket.
     *
     * @return array{status: int, acquired: bool, message: string, code?: string, lock: ?array}
     */
    public function acquire(int $ticketId, int $empId, string $empName, int $ttlSeconds = self::DEFAULT_TTL_SECONDS): array
    {
        $ttl = max(30, min($ttlSeconds, 900));

        return DB::transaction(function () use ($ticketId, $empId, $empName, $ttl) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->lockForUpdate()->first();
            if (!$ticket) {
                return [
                    'status' => 404,
                    'acquired' => false,
                    'message' => 'Ticket not found.',
                    'code' => 'TICKET_NOT_FOUND',
                    'lock' => null,
                ];
            }

            $now = Carbon::now();
            $expiresAt = $now->copy()->addSeconds($ttl);
            $existing = DB::table('ticket_triage_locks')->where('ticket_id', $ticketId)->lockForUpdate()->first();

            if ($existing && $this->isActive($existing, $now) && (int) $existing->locked_by !== $empId) {
                $holder = $this->formatRow($existing);
                return [
                    'status' => 409,
                    'acquired' => false,
                    'message' => "{$holder['name']} is currently reviewing this ticket.",
                    'code' => 'TICKET_TRIAGE_LOCKED',
                    'lock' => $holder,
                ];
            }

            $sameActiveHolder = $existing && $this->isActive($existing, $now) && (int) $existing->locked_by === $empId;
            $lockedAt = $sameActiveHolder ? Carbon::parse($existing->locked_at) : $now;

            DB::table('ticket_triage_locks')->updateOrInsert(
                ['ticket_id' => $ticketId],
                [
                    'locked_by' => $empId,
                    'locked_by_name' => $empName !== '' ? mb_substr($empName, 0, 150) : ('CS #' . $empId),
                    'locked_at' => $lockedAt->toDateTimeString(),
                    'expires_at' => $expiresAt->toDateTimeString(),
                ]
            );

            $fresh = DB::table('ticket_triage_locks')->where('ticket_id', $ticketId)->first();

            return [
                'status' => 200,
                'acquired' => true,
                'message' => $sameActiveHolder ? 'Triage lock refreshed.' : 'Triage lock acquired.',
                'lock' => $fresh ? $this->formatRow($fresh) : null,
            ];
        });
    }

    /**
     * Release a triage lease held by the given employee (or force release).
     *
     * @return array{released: bool}
     */
    public function release(int $ticketId, int $empId, bool $force = false): array
    {
        try {
            return DB::transaction(function () use ($ticketId, $empId, $force) {
                $query = DB::table('ticket_triage_locks')->where('ticket_id', $ticketId);
                if (!$force) {
                    $query->where('locked_by', $empId);
                }

                $deleted = $query->delete();
                return ['released' => $deleted > 0];
            });
        } catch (QueryException $e) {
            if ($this->isMissingTable($e)) {
                return ['released' => false];
            }
            throw $e;
        }
    }

    /**
     * Clear any active triage lock once a triage action completes.
     */
    public function clearLock(int $ticketId): void
    {
        try {
            DB::table('ticket_triage_locks')->where('ticket_id', $ticketId)->delete();
        } catch (QueryException $e) {
            if (!$this->isMissingTable($e)) {
                throw $e;
            }
        }
    }

    /**
     * Return a 409 conflict payload if another staff member holds an active triage lease,
     * or if the ticket's updated_at timestamp no longer matches expectedUpdatedAt.
     */
    public function mutationConflict(int $ticketId, int $actorId, ?object $ticket = null, ?string $expectedUpdatedAt = null): ?array
    {
        try {
            $now = Carbon::now();
            $lock = DB::table('ticket_triage_locks')
                ->where('ticket_id', $ticketId)
                ->where('expires_at', '>', $now->toDateTimeString())
                ->lockForUpdate()
                ->first();

            if ($lock && (int) $lock->locked_by !== $actorId) {
                $holder = $this->formatRow($lock);
                return [
                    'status' => 409,
                    'data' => [
                        'message' => "{$holder['name']} is currently reviewing this ticket.",
                        'code' => 'TICKET_TRIAGE_LOCKED',
                        'triage_lock' => $holder,
                    ],
                ];
            }
        } catch (QueryException $e) {
            if (!$this->isMissingTable($e)) {
                throw $e;
            }
        }

        if ($ticket && $expectedUpdatedAt !== null && trim($expectedUpdatedAt) !== '' && !empty($ticket->updated_at)) {
            try {
                $actual = Carbon::parse($ticket->updated_at)->utc()->format('Y-m-d H:i:s');
                $expected = Carbon::parse($expectedUpdatedAt)->utc()->format('Y-m-d H:i:s');
                if ($actual !== $expected) {
                    return [
                        'status' => 409,
                        'data' => [
                            'message' => 'This ticket was updated by another user. Refreshing the latest details.',
                            'code' => 'TICKET_STALE',
                        ],
                    ];
                }
            } catch (\Throwable $e) {
                // Ignore unparseable client timestamps and rely on server state checks.
            }
        }

        return null;
    }

    /**
     * Batch-fetch active triage locks keyed by ticket_ID.
     *
     * @param  array<int|string>  $ticketIds
     * @return array<int, array>
     */
    public function activeLocksFor(array $ticketIds): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ticketIds), fn ($id) => $id > 0)));
        if (empty($ids)) {
            return [];
        }

        try {
            $rows = DB::table('ticket_triage_locks')
                ->whereIn('ticket_id', $ids)
                ->where('expires_at', '>', Carbon::now()->toDateTimeString())
                ->get();

            $map = [];
            foreach ($rows as $row) {
                $map[(int) $row->ticket_id] = $this->formatRow($row);
            }

            return $map;
        } catch (QueryException $e) {
            if ($this->isMissingTable($e)) {
                return [];
            }
            throw $e;
        }
    }

    public function activeLockFor(int $ticketId): ?array
    {
        return $this->activeLocksFor([$ticketId])[$ticketId] ?? null;
    }

    private function isActive(object $row, Carbon $now): bool
    {
        return !empty($row->expires_at) && Carbon::parse($row->expires_at)->gt($now);
    }

    private function formatRow(object $row): array
    {
        return [
            'ticket_ID' => (int) $row->ticket_id,
            'emp_id' => (int) $row->locked_by,
            'name' => (string) $row->locked_by_name,
            'locked_at' => Carbon::parse($row->locked_at)->toIso8601String(),
            'expires_at' => Carbon::parse($row->expires_at)->toIso8601String(),
        ];
    }

    private function isMissingTable(QueryException $e): bool
    {
        $sqlState = $e->errorInfo[0] ?? '';
        $message = strtolower($e->getMessage());

        return $sqlState === '42S02'
            || str_contains($message, 'base table or view not found')
            || str_contains($message, 'no such table');
    }
}
