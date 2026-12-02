<?php

namespace App\Services;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Single source of truth for which branches can see a ticket category.
 *
 * Visibility lives in problem_category_branches (one row per category and branch slug):
 *   - no rows for a category  -> every branch sees it, including branches created later;
 *   - one or more rows        -> only those branches see it.
 * System default categories (is_system_default) are always visible to every branch because the
 * customer intake path picks them automatically and must never be blocked.
 *
 * The client filters categories for convenience; the server check in assertVisible() is the guard.
 */
class CategoryVisibilityService
{
    public const NOT_AVAILABLE_MESSAGE = 'This category is not available for the selected branch.';
    public const SYSTEM_CATEGORY_MESSAGE = 'System categories are always visible to every branch.';
    public const DUPLICATE_NAME_MESSAGE = 'A category with this name already exists.';

    /**
     * Branch slugs per category id. Categories visible to all branches map to an empty array.
     *
     * @param  array<int|string>  $categoryIds
     * @return array<int, string[]>
     */
    public function branchIdsFor(array $categoryIds): array
    {
        $ids = array_values(array_unique(array_map('intval', $categoryIds)));
        $map = array_fill_keys($ids, []);
        if ($ids === []) {
            return $map;
        }

        $rows = DB::table('problem_category_branches')
            ->whereIn('problem_category_id', $ids)
            ->orderBy('branch_id')
            ->get(['problem_category_id', 'branch_id']);

        foreach ($rows as $row) {
            $map[(int) $row->problem_category_id][] = (string) $row->branch_id;
        }

        return $map;
    }

    /**
     * Branch display names per category id (empty array means all branches).
     *
     * @param  array<int|string>  $categoryIds
     * @return array<int, string[]>
     */
    public function branchNamesFor(array $categoryIds): array
    {
        $ids = array_values(array_unique(array_map('intval', $categoryIds)));
        $map = array_fill_keys($ids, []);
        if ($ids === []) {
            return $map;
        }

        $rows = DB::table('problem_category_branches as pcb')
            ->leftJoin('branches as b', 'b.slug', '=', 'pcb.branch_id')
            ->whereIn('pcb.problem_category_id', $ids)
            ->orderBy('b.name')
            ->get(['pcb.problem_category_id', 'pcb.branch_id', 'b.name']);

        foreach ($rows as $row) {
            $map[(int) $row->problem_category_id][] = (string) ($row->name ?? $row->branch_id);
        }

        return $map;
    }

    /**
     * True when the category can be used for a ticket in the given branch.
     */
    public function visibleTo(int $categoryId, ?string $branchSlug): bool
    {
        $isSystemDefault = (bool) DB::table('problem_categories')
            ->where('problem_category_ID', $categoryId)
            ->value('is_system_default');
        if ($isSystemDefault) {
            return true;
        }

        $slugs = DB::table('problem_category_branches')
            ->where('problem_category_id', $categoryId)
            ->pluck('branch_id')
            ->all();

        if ($slugs === []) {
            return true;
        }

        return $branchSlug !== null && in_array($branchSlug, $slugs, true);
    }

    /**
     * Rejects a ticket write whose category is scoped away from the ticket's branch.
     * An unclassified ticket (no category) passes.
     *
     * @throws ValidationException
     */
    public function assertVisible($categoryId, ?string $branchSlug): void
    {
        if ($categoryId === null || $categoryId === '' || (int) $categoryId <= 0) {
            return;
        }

        if (!$this->visibleTo((int) $categoryId, $branchSlug)) {
            throw ValidationException::withMessages([
                'problem_category_ID' => self::NOT_AVAILABLE_MESSAGE,
            ]);
        }
    }

    /**
     * Limits a problem_categories query to the categories a branch can see.
     */
    public function scopeVisibleTo(Builder $query, string $branchSlug, string $idColumn = 'problem_categories.problem_category_ID'): Builder
    {
        return $query->where(function ($q) use ($branchSlug, $idColumn) {
            $q->whereNotExists(function ($sub) use ($idColumn) {
                $sub->select(DB::raw(1))
                    ->from('problem_category_branches as pcb_any')
                    ->whereColumn('pcb_any.problem_category_id', $idColumn);
            })->orWhereExists(function ($sub) use ($idColumn, $branchSlug) {
                $sub->select(DB::raw(1))
                    ->from('problem_category_branches as pcb_match')
                    ->whereColumn('pcb_match.problem_category_id', $idColumn)
                    ->where('pcb_match.branch_id', $branchSlug);
            });
        });
    }

    /**
     * Ids of categories visible only to the given branch set (used by branch reset).
     *
     * @return int[]
     */
    public function categoryIdsScopedTo(string $branchSlug): array
    {
        return DB::table('problem_category_branches')
            ->where('branch_id', $branchSlug)
            ->pluck('problem_category_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * Replaces the visibility set atomically. An empty list makes the category visible to all.
     *
     * @param  string[]  $slugs  already validated active branch slugs
     */
    public function replace(int $categoryId, array $slugs): void
    {
        $slugs = array_values(array_unique($slugs));

        DB::transaction(function () use ($categoryId, $slugs) {
            DB::table('problem_category_branches')->where('problem_category_id', $categoryId)->delete();

            if ($slugs === []) {
                return;
            }

            $now = now();
            DB::table('problem_category_branches')->insert(array_map(fn ($slug) => [
                'problem_category_id' => $categoryId,
                'branch_id' => $slug,
                'created_at' => $now,
                'updated_at' => $now,
            ], $slugs));
        });
    }

    /**
     * Validates a requested visibility set: every entry must be an active branch slug, and
     * system default categories cannot be scoped at all.
     *
     * @return string[] the normalized slug list (empty means all branches)
     *
     * @throws ValidationException
     */
    public function validateBranchIds($branchIds, bool $isSystemDefault = false): array
    {
        $branchIds = array_values(array_filter(
            array_map(fn ($v) => strtolower(trim((string) $v)), (array) ($branchIds ?? [])),
            fn ($v) => $v !== ''
        ));

        if ($branchIds === []) {
            return [];
        }

        if ($isSystemDefault) {
            throw ValidationException::withMessages(['branch_ids' => self::SYSTEM_CATEGORY_MESSAGE]);
        }

        $active = DB::table('branches')
            ->where('is_active', true)
            ->whereIn('slug', $branchIds)
            ->pluck('slug')
            ->all();

        $unknown = array_values(array_diff($branchIds, $active));
        if ($unknown !== []) {
            throw ValidationException::withMessages([
                'branch_ids' => 'Unknown or inactive branch: ' . implode(', ', $unknown) . '.',
            ]);
        }

        return array_values(array_unique($branchIds));
    }

    /**
     * True when another category already uses this name (case insensitive, whole table).
     */
    public function nameTaken(string $name, ?int $exceptId = null): bool
    {
        $query = DB::table('problem_categories')->whereRaw('LOWER(category_name) = ?', [strtolower(trim($name))]);
        if ($exceptId !== null) {
            $query->where('problem_category_ID', '!=', $exceptId);
        }

        return $query->exists();
    }

    /**
     * @throws ValidationException
     */
    public function assertNameAvailable(string $name, ?int $exceptId = null, string $field = 'category_name'): void
    {
        if ($this->nameTaken($name, $exceptId)) {
            throw ValidationException::withMessages([$field => self::DUPLICATE_NAME_MESSAGE]);
        }
    }
}
