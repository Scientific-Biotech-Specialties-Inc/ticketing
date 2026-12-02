<?php

namespace App\Services;

use App\Events\BranchCategoryChanged;
use App\Events\BranchSlaPolicyChanged;
use App\Events\TicketChanged;
use App\Exceptions\BranchCategoryException;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Branch-specific category management and SLA policy configuration.
 *
 * Precedence / Fallback:
 *   1. Branch SLA Policy override (branch_sla_policies: branch + category + priority)
 *   2. Branch Priority SLA override (branch_priority_overrides: branch + priority)
 *   3. System-wide category / priority SLA rule (sla_rules)
 *   4. System-wide default SLA policy (SLAService)
 *
 * SLA change policy (DECISION):
 *   Editing or removing an SLA policy affects NEW tickets only.
 *   Resolution and response deadlines stamped at ticket creation are NEVER retroactively
 *   recalculated, preserving SLA compliance reporting integrity and preventing artificial breaches.
 */
class BranchCategoryService
{
    public const SYSTEM_DEFAULT_SLAS = [
        'critical' => ['responseTimeLimit' => 15, 'resolutionTimeLimit' => 240],
        'high' => ['responseTimeLimit' => 30, 'resolutionTimeLimit' => 480],
        'medium' => ['responseTimeLimit' => 120, 'resolutionTimeLimit' => 1440],
        'low' => ['responseTimeLimit' => 240, 'resolutionTimeLimit' => 4320],
    ];

    public const FALLBACK_SLA = ['responseTimeLimit' => 60, 'resolutionTimeLimit' => 1440];

    public const STANDARD_PRIORITIES = ['Critical', 'High', 'Medium', 'Low'];

    public function __construct(
        private readonly TicketCacheService $cacheService,
        private readonly CategoryVisibilityService $visibility,
        private readonly TicketCategoryRules $categoryRules
    ) {
    }

    /**
     * Policy metadata exposed to the frontend for tooltips and UX transparency.
     */
    public static function slaChangePolicy(): array
    {
        return [
            'mode' => 'new_tickets_only',
            'recalculatesExistingOpenTickets' => false,
            'tooltip' => 'Changes to branch category SLA policies apply to tickets created after the update. '
                . 'Existing open tickets retain the deadlines calculated at creation.',
        ];
    }

    public function findBranch(string $branchId): ?object
    {
        if ($branchId === 'system' || $branchId === 'all' || $branchId === '0' || empty($branchId)) {
            return (object) [
                'id' => 0,
                'slug' => 'system',
                'name' => 'System-wide (Global)',
                'code' => 'SYS',
                'is_active' => true,
            ];
        }

        return DB::table('branches')->where('slug', $branchId)->where('is_active', true)->first();
    }

    public function requireBranch(string $branchId): object
    {
        $branch = $this->findBranch($branchId);
        if (!$branch) {
            throw new BranchCategoryException("Branch '{$branchId}' not found.", 404);
        }

        return $branch;
    }

    /**
     * List categories and SLA policies for a selected branch or system-wide.
     */
    public function listForBranch(string $branchId): array
    {
        $branch = $this->requireBranch($branchId);
        $isSystem = ($branch->slug === 'system');

        // 1. Fetch categories: a branch sees the ones visible to every branch plus those scoped to it.
        // The system scope lists only the categories visible to every branch.
        $categoryQuery = DB::table('problem_categories');
        if ($isSystem) {
            $categoryQuery->whereNotExists(function ($sub) {
                $sub->select(DB::raw(1))
                    ->from('problem_category_branches as pcb')
                    ->whereColumn('pcb.problem_category_id', 'problem_categories.problem_category_ID');
            });
        } else {
            $this->visibility->scopeVisibleTo($categoryQuery, $branch->slug);
        }

        $categories = $categoryQuery->orderByDesc('is_system_default')
            ->orderBy('category_name')
            ->get();

        $categoryIds = $categories->pluck('problem_category_ID')->all();
        $ticketCounts = $this->categoryRules->ticketCounts($categoryIds, $isSystem ? null : $branch->slug);
        $branchIdsMap = $this->visibility->branchIdsFor($categoryIds);
        $branchNamesMap = $this->visibility->branchNamesFor($categoryIds);

        $categoryList = $categories->map(function ($cat) use ($ticketCounts, $branchIdsMap, $branchNamesMap) {
            $counts = $ticketCounts[$cat->problem_category_ID] ?? ['open' => 0, 'total' => 0];
            $branchIds = $branchIdsMap[(int) $cat->problem_category_ID] ?? [];
            $visibleIn = $branchNamesMap[(int) $cat->problem_category_ID] ?? [];

            return [
                'id' => (int) $cat->problem_category_ID,
                'key' => "cat-{$cat->problem_category_ID}",
                'name' => $cat->category_name,
                'branchIds' => $branchIds,
                'visibleIn' => $visibleIn,
                'visibleInLabel' => $branchIds === [] ? 'All branches' : implode(', ', $visibleIn),
                'isSystemDefault' => (bool) $cat->is_system_default,
                'isBranchSpecific' => $branchIds !== [],
                'isActive' => (bool) $cat->is_active,
                'openTicketCount' => $counts['open'],
                'totalTicketCount' => $counts['total'],
                'ticketCount' => $counts['total'],
                'inUse' => $counts['open'] > 0,
                'canDelete' => !$cat->is_system_default && $counts['open'] === 0,
                'createdAt' => $cat->created_at,
                'updatedAt' => $cat->updated_at,
            ];
        })->values()->all();

        // 2. Fetch SLA policies & overrides
        $branchSlas = collect();
        if (!$isSystem) {
            $branchSlas = DB::table('branch_sla_policies')
                ->where('branch_id', $branch->slug)
                ->get()
                ->keyBy(function ($row) {
                    return strtolower(trim($row->category_name)) . ':' . strtolower(trim($row->priority));
                });
        }

        $priorities = $this->systemPriorities();
        $slaPolicies = [];
        foreach ($categoryList as $cat) {
            foreach ($priorities as $prio) {
                $priority = $prio['name'];
                $prioKey = strtolower($priority);
                $sysDefault = [
                    'responseTimeLimit' => $prio['responseTimeLimit'],
                    'resolutionTimeLimit' => $prio['resolutionTimeLimit'],
                ];
                $lookupKey = strtolower(trim($cat['name'])) . ':' . $prioKey;
                $override = $branchSlas->get($lookupKey);

                $slaPolicies[] = [
                    'id' => $override?->id,
                    'key' => "sla-{$cat['id']}-{$prioKey}",
                    'branchId' => $branch->slug,
                    'categoryId' => $cat['id'],
                    'categoryName' => $cat['name'],
                    'priority' => $priority,
                    'isOverride' => $override !== null,
                    'resolutionTimeLimit' => $override ? (int) $override->resolution_time_limit : $sysDefault['resolutionTimeLimit'],
                    'responseTimeLimit' => $override ? (int) ($override->response_time_limit ?? $sysDefault['responseTimeLimit']) : $sysDefault['responseTimeLimit'],
                    'systemDefaultResolution' => $sysDefault['resolutionTimeLimit'],
                    'systemDefaultResponse' => $sysDefault['responseTimeLimit'],
                    'updatedAt' => $override?->updated_at,
                ];
            }
        }

        return [
            'branch' => [
                'id' => $branch->slug,
                'name' => $branch->name,
                'code' => $branch->code ?? strtoupper($branch->slug),
            ],
            'categories' => $categoryList,
            'slaPolicies' => $slaPolicies,
            'priorities' => array_column($priorities, 'name'),
            'slaChangePolicy' => self::slaChangePolicy(),
        ];
    }

    /**
     * Create a category for a specific branch or system-wide.
     */
    public function createCategory(string $branchId, array $data, $user): array
    {
        $branch = $this->requireBranch($branchId);
        $targetBranchId = ($branch->slug === 'system') ? null : $branch->slug;
        $name = trim($data['category_name']);

        if (empty($name)) {
            throw new BranchCategoryException('Category name is required.', 422);
        }

        // Names are unique across the whole table, whatever the visibility.
        $this->visibility->assertNameAvailable($name);

        // Omitted branch_ids default to the branch the request came from (all branches for system).
        $requested = array_key_exists('branch_ids', $data)
            ? $data['branch_ids']
            : ($targetBranchId !== null ? [$targetBranchId] : []);
        $branchIds = $this->visibility->validateBranchIds($requested);

        $id = DB::transaction(function () use ($name, $data, $branchIds) {
            $id = DB::table('problem_categories')->insertGetId([
                'category_name' => $name,
                'is_active' => $data['is_active'] ?? true,
                'is_system_default' => false,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            $this->visibility->replace($id, $branchIds);

            return $id;
        });

        $created = DB::table('problem_categories')->where('problem_category_ID', $id)->first();
        $snapshot = $this->categorySnapshot($created);

        $this->audit(
            'config_create',
            $user,
            $branch,
            "Category: {$name}",
            null,
            $snapshot,
            "Created category '{$name}' for " . ($targetBranchId ? $branch->name : 'system-wide defaults')
        );

        $this->publishCategory(BranchCategoryChanged::ACTION_CREATED, $targetBranchId, null, $snapshot, $user);

        return $snapshot + ['id' => $id];
    }

    /**
     * Edit a ticket category.
     */
    public function updateCategory(string $branchId, int $id, array $data, $user): array
    {
        $branch = $this->requireBranch($branchId);
        $category = DB::table('problem_categories')->where('problem_category_ID', $id)->first();
        if (!$category) {
            throw new BranchCategoryException('Category not found.', 404);
        }

        // A branch can only edit categories it can see.
        if ($branch->slug !== 'system' && !$this->visibility->visibleTo($id, $branch->slug)) {
            throw new BranchCategoryException("Category does not belong to branch {$branch->name}.", 403);
        }

        $name = trim($data['category_name'] ?? $category->category_name);
        if (empty($name)) {
            throw new BranchCategoryException('Category name cannot be empty.', 422);
        }

        // Check unique name if changed (whole table, case insensitive)
        if (strtolower($name) !== strtolower($category->category_name)) {
            $this->visibility->assertNameAvailable($name, $id);
        }

        $branchIds = array_key_exists('branch_ids', $data)
            ? $this->visibility->validateBranchIds($data['branch_ids'], (bool) $category->is_system_default)
            : null;

        $before = $this->categorySnapshot($category);

        $updateData = [
            'category_name' => $name,
            'is_active' => array_key_exists('is_active', $data) ? (bool) $data['is_active'] : (bool) $category->is_active,
            'updated_at' => now(),
        ];

        DB::transaction(function () use ($id, $updateData, $branchIds, $category, $name) {
            DB::table('problem_categories')->where('problem_category_ID', $id)->update($updateData);
            if ($branchIds !== null) {
                $this->visibility->replace($id, $branchIds);
            }
            $this->categoryRules->syncRename($id, $category->category_name, $name);
        });

        $updated = DB::table('problem_categories')->where('problem_category_ID', $id)->first();
        $after = $this->categorySnapshot($updated);

        $this->audit(
            'config_update',
            $user,
            $branch,
            "Category: {$name}",
            $before,
            $after,
            "Updated category '{$before['name']}'" . ($before['name'] !== $after['name'] ? " to '{$after['name']}'" : '')
        );

        $this->publishCategory(BranchCategoryChanged::ACTION_UPDATED, $branch->slug === 'system' ? null : $branch->slug, $before, $after, $user);

        return $after + ['id' => $id];
    }

    /**
     * Remove a ticket category.
     * BLOCKS removal if open tickets currently reference this category.
     */
    public function deleteCategory(string $branchId, int $id, $user): array
    {
        $branch = $this->requireBranch($branchId);
        $category = DB::table('problem_categories')->where('problem_category_ID', $id)->first();
        if (!$category) {
            throw new BranchCategoryException('Category not found.', 404);
        }

        // Invariant: Core system defaults cannot be deleted
        if ($category->is_system_default || in_array($id, [1, 2, 3], true)) {
            throw new BranchCategoryException(
                "Core system default category '{$category->category_name}' cannot be removed.",
                422,
                ['code' => 'SYSTEM_DEFAULT_PROTECTED']
            );
        }

        // Scope check: a branch can only remove categories it can see.
        if ($branch->slug !== 'system' && !$this->visibility->visibleTo($id, $branch->slug)) {
            throw new BranchCategoryException("Category does not belong to branch {$branch->name}.", 403);
        }

        $before = $this->categorySnapshot($category);

        $deleted = $this->categoryRules->remove($category);
        $actionNote = $deleted
            ? "Removed category '{$category->category_name}' permanently."
            : "Category '{$category->category_name}' has been deactivated (archived) because historical ticket(s) reference it.";

        $this->audit(
            'config_delete',
            $user,
            $branch,
            "Category: {$category->category_name}",
            $before,
            null,
            $actionNote
        );

        $this->publishCategory(BranchCategoryChanged::ACTION_REMOVED, $branch->slug === 'system' ? null : $branch->slug, $before, null, $user);

        return [
            'id' => $id,
            'name' => $category->category_name,
            'status' => $deleted ? 'deleted' : 'archived',
            'message' => $actionNote,
        ];
    }

    /**
     * Create or edit branch SLA policy by category and priority.
     */
    public function saveSlaPolicy(string $branchId, array $data, $user): array
    {
        $branch = $this->requireBranch($branchId);
        if ($branch->slug === 'system') {
            throw new BranchCategoryException('SLA overrides cannot be set on the global system branch. Choose a specific operational branch.', 422);
        }

        $categoryName = trim($data['category_name'] ?? '');
        $rawPriority = trim($data['priority'] ?? '');
        $matchedPriority = collect($this->systemPriorities())
            ->first(fn ($p) => strcasecmp($p['name'], $rawPriority) === 0);
        $priority = $matchedPriority ? $matchedPriority['name'] : ucfirst(strtolower($rawPriority));
        $resolutionLimit = (int) ($data['resolution_time_limit'] ?? 0);
        $responseLimit = isset($data['response_time_limit']) ? (int) $data['response_time_limit'] : null;

        if (empty($categoryName)) {
            throw new BranchCategoryException('Category name is required.', 422);
        }
        $validNames = array_column($this->systemPriorities(), 'name');
        if (!in_array($priority, $validNames, true)) {
            throw new BranchCategoryException("Priority must be one of: " . implode(', ', $validNames), 422);
        }
        if ($resolutionLimit < 1) {
            throw new BranchCategoryException('Resolution time limit must be at least 1 minute.', 422);
        }

        $categoryQuery = DB::table('problem_categories')
            ->whereRaw('LOWER(category_name) = ?', [strtolower($categoryName)]);
        $categoryId = $this->visibility->scopeVisibleTo($categoryQuery, $branch->slug)
            ->value('problem_category_ID');

        $existing = DB::table('branch_sla_policies')
            ->where('branch_id', $branch->slug)
            ->where('category_name', $categoryName)
            ->where('priority', $priority)
            ->first();

        $actorId = $this->actorId($user);

        if ($existing) {
            $before = [
                'resolution_time_limit' => (int) $existing->resolution_time_limit,
                'response_time_limit' => (int) $existing->response_time_limit,
            ];
            DB::table('branch_sla_policies')->where('id', $existing->id)->update([
                'category_id' => $categoryId,
                'resolution_time_limit' => $resolutionLimit,
                'response_time_limit' => $responseLimit,
                'updated_by' => $actorId,
                'updated_at' => now(),
            ]);
            $id = $existing->id;
            $action = 'config_update';
            $auditText = "Updated SLA policy for {$branch->name} ({$categoryName} / {$priority}): Resolution {$before['resolution_time_limit']}m → {$resolutionLimit}m. Applies to new tickets only.";
        } else {
            $before = null;
            $id = DB::table('branch_sla_policies')->insertGetId([
                'branch_id' => $branch->slug,
                'category_id' => $categoryId,
                'category_name' => $categoryName,
                'priority' => $priority,
                'resolution_time_limit' => $resolutionLimit,
                'response_time_limit' => $responseLimit,
                'created_by' => $actorId,
                'updated_by' => $actorId,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            $action = 'config_create';
            $auditText = "Created SLA policy override for {$branch->name} ({$categoryName} / {$priority}): Resolution {$resolutionLimit}m, Response {$responseLimit}m. Applies to new tickets only.";
        }

        $after = [
            'id' => $id,
            'branch_id' => $branch->slug,
            'category_name' => $categoryName,
            'priority' => $priority,
            'resolution_time_limit' => $resolutionLimit,
            'response_time_limit' => $responseLimit,
        ];

        $this->audit(
            $action,
            $user,
            $branch,
            "SLA: {$categoryName} / {$priority}",
            $before,
            $after,
            $auditText
        );

        $this->publishSla(BranchSlaPolicyChanged::ACTION_SAVED, $branch->slug, $categoryName, $priority, $before, $after, $user);

        return $after;
    }

    /**
     * Remove branch SLA policy override, falling back to system-wide default SLA.
     */
    public function removeSlaPolicy(string $branchId, string $categoryName, string $priority, $user): array
    {
        $branch = $this->requireBranch($branchId);
        $categoryName = trim($categoryName);
        $priority = ucfirst(strtolower(trim($priority)));

        $row = DB::table('branch_sla_policies')
            ->where('branch_id', $branch->slug)
            ->whereRaw('LOWER(category_name) = ?', [strtolower($categoryName)])
            ->whereRaw('LOWER(priority) = ?', [strtolower($priority)])
            ->first();

        if (!$row) {
            throw new BranchCategoryException("No branch SLA policy override found for {$categoryName} ({$priority}).", 404);
        }

        $before = [
            'resolution_time_limit' => (int) $row->resolution_time_limit,
            'response_time_limit' => (int) $row->response_time_limit,
        ];

        DB::table('branch_sla_policies')->where('id', $row->id)->delete();

        $this->audit(
            'config_delete',
            $user,
            $branch,
            "SLA: {$categoryName} / {$priority}",
            $before,
            null,
            "Removed branch SLA policy override for {$branch->name} ({$categoryName} / {$priority}); branch now falls back to the system-wide default."
        );

        $this->publishSla(BranchSlaPolicyChanged::ACTION_REMOVED, $branch->slug, $categoryName, $priority, $before, null, $user);

        return [
            'branch_id' => $branch->slug,
            'category_name' => $categoryName,
            'priority' => $priority,
            'message' => 'Override removed; reverting to system default.',
        ];
    }

    /**
     * Reset branch categories and SLA policies to system defaults.
     */
    public function resetBranchToDefaults(string $branchId, $user): array
    {
        $branch = $this->requireBranch($branchId);
        if ($branch->slug === 'system') {
            throw new BranchCategoryException('Cannot reset global system defaults.', 422);
        }

        // Delete all SLA overrides for this branch
        $deletedSlaCount = DB::table('branch_sla_policies')->where('branch_id', $branch->slug)->delete();

        // Categories scoped only to this branch. A category shared with other branches is left alone.
        $scopedIds = $this->visibility->categoryIdsScopedTo($branch->slug);
        $branchIdsMap = $this->visibility->branchIdsFor($scopedIds);
        $exclusiveIds = array_keys(array_filter($branchIdsMap, fn ($slugs) => $slugs === [$branch->slug]));
        $branchCats = $exclusiveIds === []
            ? collect()
            : DB::table('problem_categories')->whereIn('problem_category_ID', $exclusiveIds)->get();
        $deactivatedCats = 0;
        $deletedCats = 0;

        foreach ($branchCats as $cat) {
            $openTickets = DB::table('tickets')
                ->where('problem_category_ID', $cat->problem_category_ID)
                ->whereNotIn('ticket_status_ID', [3, 4, 5, 9])
                ->count();

            if ($openTickets > 0) {
                // Keep active if open tickets exist
                continue;
            }

            $totalTickets = DB::table('tickets')->where('problem_category_ID', $cat->problem_category_ID)->count();
            if ($totalTickets > 0) {
                DB::table('problem_categories')->where('problem_category_ID', $cat->problem_category_ID)->update(['is_active' => false]);
                $deactivatedCats++;
            } else {
                DB::table('problem_categories')->where('problem_category_ID', $cat->problem_category_ID)->delete();
                $deletedCats++;
            }
        }

        $auditText = "Reset {$branch->name} to system defaults: removed {$deletedSlaCount} SLA override(s), deleted {$deletedCats} custom category(s), archived {$deactivatedCats} in-use category(s).";

        $this->audit('config_reset', $user, $branch, 'Branch Reset', null, null, $auditText);

        $this->publishCategory(BranchCategoryChanged::ACTION_RESET, $branch->slug, null, null, $user);

        return [
            'branch_id' => $branch->slug,
            'deleted_sla_overrides' => $deletedSlaCount,
            'deleted_categories' => $deletedCats,
            'archived_categories' => $deactivatedCats,
            'message' => $auditText,
        ];
    }

    /**
     * System-wide priorities with their configured SLA defaults.
     * Falls back to STANDARD_PRIORITIES if ticket_priorities is empty.
     *
     * @return array<int, array{id: int|null, name: string, color: string|null, responseTimeLimit: int, resolutionTimeLimit: int}>
     */
    private function systemPriorities(): array
    {
        $rows = DB::table('ticket_priorities')
            ->orderByDesc('priority_ID')
            ->get();

        if ($rows->isEmpty()) {
            return array_map(function ($name) {
                $def = self::SYSTEM_DEFAULT_SLAS[strtolower($name)] ?? self::FALLBACK_SLA;

                return [
                    'id' => null,
                    'name' => $name,
                    'color' => null,
                    'responseTimeLimit' => $def['responseTimeLimit'],
                    'resolutionTimeLimit' => $def['resolutionTimeLimit'],
                ];
            }, self::STANDARD_PRIORITIES);
        }

        return $rows->map(function ($row) {
            $def = self::SYSTEM_DEFAULT_SLAS[strtolower(trim((string) $row->priority_name))] ?? self::FALLBACK_SLA;
            $resp = isset($row->response_time_limit) && (int) $row->response_time_limit > 0
                ? (int) $row->response_time_limit
                : $def['responseTimeLimit'];
            $res = isset($row->resolution_time_limit) && (int) $row->resolution_time_limit > 0
                ? (int) $row->resolution_time_limit
                : $def['resolutionTimeLimit'];

            return [
                'id' => (int) $row->priority_ID,
                'name' => $row->priority_name,
                'color' => $row->color_code ?? null,
                'responseTimeLimit' => $resp,
                'resolutionTimeLimit' => $res,
            ];
        })->values()->all();
    }

    private function categorySnapshot(object $row): array
    {
        return [
            'name' => $row->category_name,
            'branch_ids' => $this->visibility->branchIdsFor([(int) $row->problem_category_ID])[(int) $row->problem_category_ID] ?? [],
            'is_active' => (bool) $row->is_active,
            'is_system_default' => (bool) $row->is_system_default,
        ];
    }

    private function actorId($user): ?int
    {
        $id = $user->emp_id ?? $user->id ?? null;

        return $id !== null ? (int) $id : null;
    }

    private function audit(string $type, $user, object $branch, string $target, ?array $before, ?array $after, string $text): void
    {
        $actorId = $this->actorId($user);
        $actorName = trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? ''));

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => $type,
            'action_by_ID' => $actorId,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Branch Category & SLA Configuration',
                'target' => "{$branch->name} / {$target}",
                'text' => $text,
                'branch_id' => $branch->slug,
                'branch_name' => $branch->name,
                'acting_admin' => [
                    'id' => $actorId,
                    'name' => $actorName ?: null,
                    'role' => $user->role ?? 'superadmin',
                ],
                'before' => $before,
                'after' => $after,
            ]),
            'created_at' => now(),
        ]);
    }

    private function publishCategory(string $action, ?string $branchId, ?array $before, ?array $after, $user): void
    {
        $this->cacheService->forgetFormOptions();

        try {
            $this->cacheService->clearTicketCaches();
        } catch (\Throwable $e) {
            Log::warning('Branch category cache invalidation failed: ' . $e->getMessage());
        }

        try {
            event(new BranchCategoryChanged($action, $branchId, $before, $after, $this->actorId($user), now()->toIso8601String()));
            event(new TicketChanged(['type' => 'config', 'section' => 'branch-category', 'branch_id' => $branchId]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting BranchCategoryChanged failed: ' . $e->getMessage());
        }
    }

    private function publishSla(string $action, string $branchId, string $categoryName, string $priority, ?array $before, ?array $after, $user): void
    {
        try {
            $this->cacheService->clearTicketCaches();
        } catch (\Throwable $e) {
            Log::warning('Branch SLA cache invalidation failed: ' . $e->getMessage());
        }

        try {
            event(new BranchSlaPolicyChanged($action, $branchId, $categoryName, $priority, $before, $after, $this->actorId($user), now()->toIso8601String()));
            event(new TicketChanged(['type' => 'config', 'section' => 'branch-sla-policy', 'branch_id' => $branchId]));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting BranchSlaPolicyChanged failed: ' . $e->getMessage());
        }
    }
}
