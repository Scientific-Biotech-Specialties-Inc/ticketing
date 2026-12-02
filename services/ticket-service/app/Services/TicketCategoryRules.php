<?php

namespace App\Services;

use App\Exceptions\BranchCategoryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Rules every ticket category write has to follow, whichever endpoint it comes from.
 */
class TicketCategoryRules
{
    private const CLOSED_STATUS_IDS = [3, 4, 5, 9];

    private const CLOSED_STATUSES = ['closed', 'cancelled', 'discarded', 'resolved'];

    /**
     * Open and total ticket counts per category id. A branch slug limits the counts to that branch.
     *
     * @param  array<int|string>  $categoryIds
     * @return array<int, array{open: int, total: int}>
     */
    public function ticketCounts(array $categoryIds, ?string $branchSlug = null): array
    {
        if (empty($categoryIds)) {
            return [];
        }

        $query = DB::table('tickets as t')
            ->leftJoin('ticket_statuses as s', 's.ticket_status_ID', '=', 't.ticket_status_ID')
            ->whereIn('t.problem_category_ID', $categoryIds);

        if ($branchSlug !== null) {
            $query->where('t.branch_id', $branchSlug);
        }

        $rows = $query->select('t.problem_category_ID as cid', 't.ticket_status_ID', 's.status_name')->get();

        $counts = [];
        foreach ($rows as $row) {
            $cid = (int) $row->cid;
            $counts[$cid] ??= ['open' => 0, 'total' => 0];
            $counts[$cid]['total']++;

            $isClosed = in_array((int) $row->ticket_status_ID, self::CLOSED_STATUS_IDS, true)
                || in_array(strtolower((string) $row->status_name), self::CLOSED_STATUSES, true);

            if (!$isClosed) {
                $counts[$cid]['open']++;
            }
        }

        return $counts;
    }

    /**
     * Carries a new category name over to the records that refer to the category by name:
     * branch SLA overrides and feedback questions.
     */
    public function syncRename(int $categoryId, string $oldName, string $newName): void
    {
        if ($oldName === $newName) {
            return;
        }

        DB::table('branch_sla_policies')
            ->where('category_id', $categoryId)
            ->orWhere('category_name', $oldName)
            ->update(['category_id' => $categoryId, 'category_name' => $newName, 'updated_at' => now()]);

        if (Schema::hasTable('feedback_questions')) {
            DB::table('feedback_questions')
                ->where('category', $oldName)
                ->update(['category' => $newName, 'updated_at' => now()]);
        }
    }

    /**
     * Removes a category. Open tickets block the removal, closed tickets turn it into a
     * deactivation so history stays intact, and an unused category is deleted with its SLA overrides.
     *
     * @return bool true when the category was deleted, false when it was only deactivated
     *
     * @throws BranchCategoryException
     */
    public function remove(object $category): bool
    {
        $id = (int) $category->problem_category_ID;
        $counts = $this->ticketCounts([$id])[$id] ?? ['open' => 0, 'total' => 0];

        if ($counts['open'] > 0) {
            throw new BranchCategoryException(
                "Cannot remove category '{$category->category_name}': it is referenced by {$counts['open']} active open ticket(s). Resolve or reassign active tickets before deleting.",
                409,
                ['code' => 'CATEGORY_IN_USE_OPEN_TICKETS', 'open_ticket_count' => $counts['open']]
            );
        }

        if ($counts['total'] > 0) {
            DB::table('problem_categories')->where('problem_category_ID', $id)->update([
                'is_active' => false,
                'updated_at' => now(),
            ]);

            return false;
        }

        DB::transaction(function () use ($id, $category) {
            DB::table('branch_sla_policies')
                ->where('category_id', $id)
                ->orWhere('category_name', $category->category_name)
                ->delete();
            DB::table('problem_categories')->where('problem_category_ID', $id)->delete();
        });

        return true;
    }
}
