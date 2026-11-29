<?php

namespace App\Services;

use App\Events\TicketChanged;
use App\Exceptions\CustomStatusRuleException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Superadmin defined ticket statuses that "work like" a system status (On Hold or In Progress).
 *
 * The ticket engine never sees a custom status as a state of its own: it follows its base, and
 * transition rules refer to it only by its stable key "custom:<id>", so a rename never breaks a
 * rule. Archived rows are kept forever so old tickets and audit history still resolve.
 */
class CustomTicketStatusService
{
    public const CACHE_KEY = 'custom_ticket_statuses_v1';
    public const MAX_ACTIVE = 20;
    public const KEY_PREFIX = 'custom:';
    public const KEY_PATTERN = '/^custom:\d+$/';

    public const BASES = [CustomStatusLabel::BASE_ON_HOLD, CustomStatusLabel::BASE_IN_PROGRESS];

    /**
     * System states sit at multiples of 100 in this canonical order. A new custom status takes
     * its base's slot plus 10 for each status of that base (so it lands right after its base).
     */
    public const SYSTEM_ORDER = [
        TicketStateMachine::STATE_OPEN,
        TicketStateMachine::STATE_IN_PROGRESS_CS,
        TicketStateMachine::STATE_ASSIGNED,
        TicketStateMachine::STATE_REASSIGNED,
        TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE,
        TicketStateMachine::STATE_RESOLVED,
        TicketStateMachine::STATE_CLOSED,
        TicketStateMachine::STATE_REOPENED,
        TicketStateMachine::STATE_ON_HOLD,
        TicketStateMachine::STATE_CANCELLED,
        TicketStateMachine::STATE_ESCALATED,
    ];

    /** Statuses that count as finished, so archiving leaves their label alone. */
    private const CLOSED_STATUS_IDS = [TicketStateMachine::STATUS_ID_CLOSED, TicketStateMachine::STATUS_ID_CANCELLED];

    public function __construct(protected TicketCacheService $cacheService)
    {
    }

    // ─── Keys and bases ─────────────────────────────────────────────────────

    public static function keyFor(int $id): string
    {
        return self::KEY_PREFIX . $id;
    }

    /** The id inside "custom:<id>", or null when the string is not a well formed key. */
    public static function parseKey(string $key): ?int
    {
        $key = trim($key);
        if (!preg_match(self::KEY_PATTERN, $key)) {
            return null;
        }
        $id = (int) substr($key, strlen(self::KEY_PREFIX));
        return $id > 0 ? $id : null;
    }

    public static function isKey(mixed $value): bool
    {
        return is_string($value) && str_starts_with(trim($value), self::KEY_PREFIX);
    }

    /** The system state rows a base follows in the matrix. */
    public static function baseStates(string $baseState): array
    {
        return $baseState === CustomStatusLabel::BASE_ON_HOLD
            ? [TicketStateMachine::STATE_ON_HOLD]
            : [TicketStateMachine::STATE_IN_PROGRESS_CS, TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE];
    }

    /** Whether a resolved system state belongs to this base. */
    public static function stateHasBase(string $state, string $baseState): bool
    {
        return in_array($state, self::baseStates($baseState), true);
    }

    // ─── Reads ──────────────────────────────────────────────────────────────

    /**
     * Active rows ordered for display, cached until the next write.
     *
     * @return array<int, array{id:int,name:string,color_code:string,base_state:string,sort_order:int}>
     */
    public function active(): array
    {
        try {
            return Cache::remember(self::CACHE_KEY, 3600, fn () => $this->loadActive());
        } catch (\Throwable $e) {
            Log::warning('Custom ticket status cache unavailable: ' . $e->getMessage());
            return $this->loadActive();
        }
    }

    public function findActive(int $id): ?array
    {
        foreach ($this->active() as $row) {
            if ($row['id'] === $id) {
                return $row;
            }
        }
        return null;
    }

    /**
     * Superadmin list, optionally with archived rows, each with its open ticket count.
     */
    public function listForSuperAdmin(bool $includeArchived = false): array
    {
        $query = DB::table('custom_ticket_statuses')->orderBy('sort_order')->orderBy('id');
        if (!$includeArchived) {
            $query->whereNull('archived_at');
        }
        $rows = $query->get();

        $counts = DB::table('tickets')
            ->whereIn('custom_status_id', $rows->pluck('id')->all() ?: [0])
            ->whereNotIn('ticket_status_ID', self::CLOSED_STATUS_IDS)
            ->groupBy('custom_status_id')
            ->selectRaw('custom_status_id, COUNT(*) as c')
            ->pluck('c', 'custom_status_id')
            ->all();

        return $rows->map(fn ($row) => array_merge($this->present($row), [
            'archived_at' => $row->archived_at,
            'open_ticket_count' => (int) ($counts[$row->id] ?? 0),
        ]))->values()->all();
    }

    // ─── Writes ─────────────────────────────────────────────────────────────

    /**
     * Create a custom status and copy its base's matrix column into the transition rules.
     *
     * @return array{status: array, transitions: ?array}
     */
    public function create(array $input, $user): array
    {
        $name = $this->validName($input['name'] ?? null);
        $color = $this->validColor($input['color_code'] ?? null);
        $base = (string) ($input['base_state'] ?? '');
        if (!in_array($base, self::BASES, true)) {
            throw new CustomStatusRuleException('Choose what this status works like: On Hold or In Progress.', 422, 'CUSTOM_STATUS_INVALID', [
                'base_state' => ['The base must be on_hold or in_progress.'],
            ]);
        }
        $sortOrder = array_key_exists('sort_order', $input) && $input['sort_order'] !== null
            ? (int) $input['sort_order']
            : null;
        $actorId = $this->actorId($user);

        $id = DB::transaction(function () use ($name, $color, $base, $sortOrder, $actorId) {
            // Locking every active row serialises concurrent creates, so the limit holds.
            $activeRows = DB::table('custom_ticket_statuses')->whereNull('archived_at')->lockForUpdate()->get();
            if ($activeRows->count() >= self::MAX_ACTIVE) {
                throw new CustomStatusRuleException('You can have up to 20 custom statuses.', 422, 'CUSTOM_STATUS_LIMIT');
            }
            $this->assertNameFree($name, $activeRows->all());

            $sameBase = $activeRows->where('base_state', $base)->count();

            return (int) DB::table('custom_ticket_statuses')->insertGetId([
                'name' => $name,
                'color_code' => $color,
                'base_state' => $base,
                'sort_order' => $sortOrder ?? $this->defaultSortOrder($base, $sameBase),
                'archived_at' => null,
                'created_by' => $actorId ?: null,
                'updated_by' => $actorId ?: null,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        });

        $row = DB::table('custom_ticket_statuses')->where('id', $id)->first();
        $this->audit('config_create', $actorId, $name, "Created custom ticket status '{$name}' (works like " . $this->baseLabel($base) . ')', null, $this->present($row));
        $this->afterWrite();

        // Copy the base column so the new status is usable straight away. A failure here does not
        // undo the create: the superadmin can still allow it in the matrix by hand.
        $transitions = null;
        try {
            $rules = TicketConfigurationService::fetchTransitionsConfigStrict();
            $transitions = TicketConfigurationService::updateTransitionsConfig(
                self::copyBaseColumn($rules, self::keyFor($id), $base),
                $user
            );
        } catch (\Throwable $e) {
            Log::warning("Could not copy the base column for custom status {$id}: " . $e->getMessage());
        }

        return ['status' => $this->present($row), 'transitions' => $transitions];
    }

    /**
     * Rename, recolor or reorder. The base can never change.
     */
    public function update(int $id, array $input, $user): array
    {
        if (array_key_exists('base_state', $input)) {
            throw new CustomStatusRuleException('The base of a custom status cannot be changed after it is created.', 422, 'CUSTOM_STATUS_BASE_LOCKED', [
                'base_state' => ['The base cannot be changed.'],
            ]);
        }

        $before = DB::table('custom_ticket_statuses')->where('id', $id)->whereNull('archived_at')->first();
        if (!$before) {
            throw new CustomStatusRuleException('Custom status not found.', 404, 'NOT_FOUND');
        }

        $changes = [];
        if (array_key_exists('name', $input)) {
            $changes['name'] = $this->validName($input['name']);
        }
        if (array_key_exists('color_code', $input)) {
            $changes['color_code'] = $this->validColor($input['color_code']);
        }
        if (array_key_exists('sort_order', $input) && $input['sort_order'] !== null) {
            $changes['sort_order'] = (int) $input['sort_order'];
        }
        if (empty($changes)) {
            return $this->present($before);
        }

        $actorId = $this->actorId($user);
        DB::transaction(function () use ($id, $changes, $actorId) {
            if (isset($changes['name'])) {
                $others = DB::table('custom_ticket_statuses')
                    ->whereNull('archived_at')
                    ->where('id', '!=', $id)
                    ->lockForUpdate()
                    ->get();
                $this->assertNameFree($changes['name'], $others->all());
            }
            DB::table('custom_ticket_statuses')->where('id', $id)->update(array_merge($changes, [
                'updated_by' => $actorId ?: null,
                'updated_at' => now(),
            ]));
        });

        $after = DB::table('custom_ticket_statuses')->where('id', $id)->first();
        $this->audit('config_update', $actorId, $after->name, "Updated custom ticket status '{$before->name}'", $this->present($before), $this->present($after));
        $this->afterWrite(true);

        return $this->present($after);
    }

    /**
     * Rewrite the order of every active status. Each one stays next to its base: base slot plus
     * 10 for each earlier status of the same base in the given list.
     */
    public function reorder(array $ids, $user): array
    {
        $ids = array_values(array_map('intval', $ids));
        $active = DB::table('custom_ticket_statuses')->whereNull('archived_at')->get()->keyBy('id');

        $given = $ids;
        sort($given);
        $expected = $active->keys()->map(fn ($v) => (int) $v)->all();
        sort($expected);
        if ($given !== $expected || count($ids) !== count(array_unique($ids))) {
            throw new CustomStatusRuleException('Send the full list of active custom statuses, each once.', 422, 'CUSTOM_STATUS_ORDER_INVALID', [
                'ids' => ['The list must contain every active custom status exactly once.'],
            ]);
        }

        $before = $active->map(fn ($r) => (int) $r->sort_order)->all();
        $positions = [];
        $actorId = $this->actorId($user);
        DB::transaction(function () use ($ids, $active, &$positions, $actorId) {
            $seen = [];
            foreach ($ids as $id) {
                $base = $active[$id]->base_state;
                $seen[$base] = ($seen[$base] ?? 0);
                $order = $this->defaultSortOrder($base, $seen[$base]);
                $seen[$base]++;
                $positions[$id] = $order;
                DB::table('custom_ticket_statuses')->where('id', $id)->update([
                    'sort_order' => $order,
                    'updated_by' => $actorId ?: null,
                    'updated_at' => now(),
                ]);
            }
        });

        $this->audit('config_update', $actorId, 'Custom ticket statuses', 'Reordered custom ticket statuses', $before, $positions);
        $this->afterWrite(true);

        return $this->listForSuperAdmin();
    }

    /**
     * Archive: open tickets using it drop back to their plain base in one transaction (each with
     * an audit entry), then its "custom:<id>" keys are stripped from the transition rules.
     *
     * @return array{archived: bool, tickets_cleared: int}
     */
    public function archive(int $id, $user): array
    {
        $actorId = $this->actorId($user);
        $actorType = $this->actorType($user);

        $result = DB::transaction(function () use ($id, $actorId, $actorType) {
            // The row lock makes a concurrent hold approval wait, then see the archive.
            $row = DB::table('custom_ticket_statuses')->where('id', $id)->lockForUpdate()->first();
            if (!$row || $row->archived_at !== null) {
                throw new CustomStatusRuleException('Custom status not found.', 404, 'NOT_FOUND');
            }

            DB::table('custom_ticket_statuses')->where('id', $id)->update([
                'archived_at' => now(),
                'updated_by' => $actorId ?: null,
                'updated_at' => now(),
            ]);

            $tickets = DB::table('tickets')
                ->where('custom_status_id', $id)
                ->whereNotIn('ticket_status_ID', self::CLOSED_STATUS_IDS)
                ->lockForUpdate()
                ->get(['ticket_ID', 'ticket_status_ID']);

            foreach ($tickets as $ticket) {
                DB::table('tickets')->where('ticket_ID', $ticket->ticket_ID)->update([
                    'custom_status_id' => null,
                    'updated_at' => now(),
                ]);

                // Only tickets that were actually showing the label get a timeline entry.
                if (CustomStatusLabel::baseMatches($row->base_state, (int) $ticket->ticket_status_ID)) {
                    $baseName = $this->baseLabel($row->base_state);
                    DB::table('ticket_audit_logs')->insert([
                        'ticket_ID' => $ticket->ticket_ID,
                        'action_type' => 'custom_status_change',
                        'event_type' => 'custom_status_change',
                        'action_by_ID' => $actorId,
                        'actor_type' => $actorType,
                        'actor_role' => $actorType,
                        'before_state' => json_encode(['custom_status' => $row->name]),
                        'after_state' => json_encode(['custom_status' => null]),
                        'details' => json_encode([
                            'from_label' => $row->name,
                            'to_label' => $baseName,
                            'from_custom_status_id' => (int) $row->id,
                            'to_custom_status_id' => null,
                            'base_state' => $row->base_state,
                            'reason' => "Custom status '{$row->name}' was removed",
                        ]),
                        'is_system' => 0,
                        'is_internal' => 0,
                        'created_at' => now(),
                    ]);
                }
            }

            return ['row' => $row, 'ticket_ids' => $tickets->pluck('ticket_ID')->map(fn ($v) => (int) $v)->all()];
        });

        $row = $result['row'];
        $this->audit('config_delete', $actorId, $row->name, "Archived custom ticket status '{$row->name}'", $this->present($row), null);
        $this->afterWrite(true);

        // After commit: strip the key from the rules. A failure is only logged, because leftover
        // keys for archived ids are ignored on read and dropped by the next matrix save.
        try {
            $rules = TicketConfigurationService::fetchTransitionsConfigStrict();
            TicketConfigurationService::updateTransitionsConfig(self::stripKey($rules, self::keyFor($id)), $user);
        } catch (\Throwable $e) {
            Log::warning("Could not strip custom:{$id} from the transition rules: " . $e->getMessage());
        }
        TicketConfigurationService::clearTransitionsCache();

        foreach ($result['ticket_ids'] as $ticketId) {
            try {
                app(TicketNotificationService::class)->broadcastTicketChange('custom_status_changed', $ticketId, [
                    'custom_status' => null,
                ]);
            } catch (\Throwable $e) {
                Log::warning("Failed to broadcast custom status removal for ticket {$ticketId}: " . $e->getMessage());
            }
        }

        return ['archived' => true, 'tickets_cleared' => count($result['ticket_ids'])];
    }

    // ─── Transition rule helpers (pure) ─────────────────────────────────────

    /**
     * Allow the key from every row that allows its base, plus the base row(s) themselves, so the
     * same base switch (On Hold to Pending Parts) works right away.
     */
    public static function copyBaseColumn(array $rules, string $key, string $baseState): array
    {
        $baseStates = self::baseStates($baseState);
        foreach ($rules as $state => $rule) {
            if (!is_array($rule)) {
                continue;
            }
            $allowed = array_values((array) ($rule['allowed'] ?? []));
            $allowsBase = !empty(array_intersect($baseStates, $allowed));
            if (($allowsBase || in_array($state, $baseStates, true)) && !in_array($key, $allowed, true)) {
                $allowed[] = $key;
            }
            $rules[$state]['allowed'] = $allowed;
        }

        // A base row missing from the stored rules still gets the key.
        foreach ($baseStates as $state) {
            if (!isset($rules[$state])) {
                $rules[$state] = TicketConfigurationService::DEFAULT_TRANSITIONS[$state] ?? ['allowed' => []];
                $rules[$state]['allowed'] = array_values(array_unique(array_merge((array) ($rules[$state]['allowed'] ?? []), [$key])));
            }
        }

        return $rules;
    }

    public static function stripKey(array $rules, string $key): array
    {
        foreach ($rules as $state => $rule) {
            if (is_array($rule) && isset($rule['allowed'])) {
                $rules[$state]['allowed'] = array_values(array_filter(
                    (array) $rule['allowed'],
                    fn ($v) => $v !== $key
                ));
            }
        }
        return $rules;
    }

    /**
     * After a reset to defaults: copy every active custom column from its base again.
     */
    public function recopyActiveColumns(array $rules): array
    {
        foreach ($this->active() as $row) {
            $rules = self::copyBaseColumn($rules, self::keyFor($row['id']), $row['base_state']);
        }
        return $rules;
    }

    /**
     * The custom ids a state's row allows, limited to active statuses (archived or unknown ids in
     * the stored rules are ignored).
     *
     * @return int[]
     */
    public function allowedIdsFrom(array $rules, string $state): array
    {
        $activeIds = array_column($this->active(), 'id');
        $ids = [];
        foreach ((array) ($rules[$state]['allowed'] ?? []) as $value) {
            $id = is_string($value) ? self::parseKey($value) : null;
            if ($id !== null && in_array($id, $activeIds, true)) {
                $ids[] = $id;
            }
        }
        return $ids;
    }

    // ─── Internals ──────────────────────────────────────────────────────────

    public function present(?object $row): ?array
    {
        if (!$row) {
            return null;
        }
        return [
            'id' => (int) $row->id,
            'key' => self::keyFor((int) $row->id),
            'name' => (string) $row->name,
            'color_code' => (string) $row->color_code,
            'base_state' => (string) $row->base_state,
            'sort_order' => (int) $row->sort_order,
        ];
    }

    public function forgetCache(): void
    {
        try {
            Cache::forget(self::CACHE_KEY);
        } catch (\Throwable $e) {
            Log::warning('Failed to clear the custom ticket status cache: ' . $e->getMessage());
        }
    }

    private function loadActive(): array
    {
        return DB::table('custom_ticket_statuses')
            ->whereNull('archived_at')
            ->orderBy('sort_order')
            ->orderBy('id')
            ->get()
            ->map(fn ($row) => [
                'id' => (int) $row->id,
                'name' => (string) $row->name,
                'color_code' => (string) $row->color_code,
                'base_state' => (string) $row->base_state,
                'sort_order' => (int) $row->sort_order,
            ])
            ->values()
            ->all();
    }

    /** Clears caches and tells open screens. Label changes clear ticket list caches too. */
    private function afterWrite(bool $ticketsAffected = false): void
    {
        $this->forgetCache();
        if ($ticketsAffected) {
            $this->cacheService->clearTicketCaches();
        }
        try {
            event(new TicketChanged(['type' => 'config', 'section' => 'custom_statuses']));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting the custom status change failed: ' . $e->getMessage());
        }
    }

    private function defaultSortOrder(string $baseState, int $sameBaseCount): int
    {
        // In Progress based statuses sit after the Employee owned In Progress state.
        $anchor = $baseState === CustomStatusLabel::BASE_ON_HOLD
            ? TicketStateMachine::STATE_ON_HOLD
            : TicketStateMachine::STATE_IN_PROGRESS_EMPLOYEE;
        $slot = (array_search($anchor, self::SYSTEM_ORDER, true) + 1) * 100;

        return $slot + 10 * ($sameBaseCount + 1);
    }

    /** Trimmed, inner spaces collapsed, lower cased: the form names are compared in. */
    public static function normalizeName(string $name): string
    {
        return mb_strtolower(preg_replace('/\s+/u', ' ', trim($name)));
    }

    private function validName(mixed $value): string
    {
        $name = is_string($value) ? preg_replace('/\s+/u', ' ', trim($value)) : '';
        $len = mb_strlen($name);
        if ($len < 1 || $len > 40) {
            throw new CustomStatusRuleException('The name must be 1 to 40 characters.', 422, 'CUSTOM_STATUS_INVALID', [
                'name' => ['The name must be 1 to 40 characters.'],
            ]);
        }
        if (str_starts_with(mb_strtolower($name), self::KEY_PREFIX)) {
            throw new CustomStatusRuleException('The name cannot start with "custom:".', 422, 'CUSTOM_STATUS_INVALID', [
                'name' => ['The name cannot start with "custom:".'],
            ]);
        }
        if ($name !== strip_tags($name)) {
            throw new CustomStatusRuleException('The name cannot contain markup.', 422, 'CUSTOM_STATUS_INVALID', [
                'name' => ['The name cannot contain markup.'],
            ]);
        }
        return $name;
    }

    private function validColor(mixed $value): string
    {
        $color = is_string($value) ? trim($value) : '';
        if (!preg_match('/^#[0-9A-Fa-f]{6}$/', $color)) {
            throw new CustomStatusRuleException('The color must be a hex value like #2E85D8.', 422, 'CUSTOM_STATUS_INVALID', [
                'color_code' => ['The color must be a hex value like #2E85D8.'],
            ]);
        }
        return strtoupper($color);
    }

    /**
     * Unique ignoring case across active custom names, ticket_statuses names, and the canonical
     * state names.
     */
    private function assertNameFree(string $name, array $activeRows): void
    {
        $normalized = self::normalizeName($name);
        $taken = array_map(fn ($r) => self::normalizeName((string) $r->name), $activeRows);
        $taken = array_merge(
            $taken,
            array_map(fn ($n) => self::normalizeName((string) $n), DB::table('ticket_statuses')->pluck('status_name')->all()),
            array_map(fn ($n) => self::normalizeName($n), self::SYSTEM_ORDER)
        );
        if (in_array($normalized, $taken, true)) {
            throw new CustomStatusRuleException('A status with this name already exists.', 422, 'CUSTOM_STATUS_DUPLICATE', [
                'name' => ['A status with this name already exists.'],
            ]);
        }
    }

    public function baseLabel(string $baseState): string
    {
        return $baseState === CustomStatusLabel::BASE_ON_HOLD ? 'On Hold' : 'In Progress';
    }

    private function actorId($user): int
    {
        return (int) ($user->emp_id ?? $user->id ?? 0);
    }

    private function actorType($user): string
    {
        $role = strtolower(str_replace([' ', '_', '-'], '', (string) ($user->role ?? '')));
        return in_array($role, ['superadmin', 'admin', 'cs', 'customerservice'], true) ? $role : 'superadmin';
    }

    /** Superadmin Audit Logs entry with the before and after values. */
    private function audit(string $action, int $actorId, string $target, string $text, mixed $before, mixed $after): void
    {
        try {
            DB::table('ticket_audit_logs')->insert([
                'ticket_ID' => null,
                'action_type' => $action,
                'action_by_ID' => $actorId,
                'actor_type' => 'superadmin',
                'before_state' => $before === null ? null : json_encode($before),
                'after_state' => $after === null ? null : json_encode($after),
                'details' => json_encode([
                    'module' => 'Custom Ticket Statuses',
                    'target' => $target,
                    'text' => $text,
                ]),
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('Failed to write the custom status audit entry: ' . $e->getMessage());
        }
    }
}
