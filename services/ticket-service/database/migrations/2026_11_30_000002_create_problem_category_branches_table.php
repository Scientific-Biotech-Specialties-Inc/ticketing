<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Moves category branch visibility from the single problem_categories.branch_id column to a
 * pivot table, so one category can be visible to several branches. A category with no pivot
 * rows is visible to every branch, including branches created later.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('problem_category_branches')) {
            Schema::create('problem_category_branches', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('problem_category_id');
                $table->string('branch_id', 64);
                $table->timestamps();

                $table->unique(['problem_category_id', 'branch_id'], 'pcb_category_branch_unique');
                $table->index('branch_id', 'pcb_branch_index');
                $table->foreign('problem_category_id', 'pcb_category_fk')
                    ->references('problem_category_ID')
                    ->on('problem_categories')
                    ->cascadeOnDelete();
            });
        }

        if (Schema::hasColumn('problem_categories', 'branch_id')) {
            $rows = DB::table('problem_categories')
                ->whereNotNull('branch_id')
                ->where('branch_id', '!=', '')
                ->get(['problem_category_ID', 'branch_id']);

            foreach ($rows as $row) {
                $slug = $this->toSlug($row->branch_id);
                if ($slug === null) {
                    Log::warning('problem_category_branches backfill: legacy branch_id matches no branch, skipped', [
                        'problem_category_ID' => $row->problem_category_ID,
                        'branch_id' => $row->branch_id,
                    ]);
                    continue;
                }

                DB::table('problem_category_branches')->insertOrIgnore([
                    'problem_category_id' => $row->problem_category_ID,
                    'branch_id' => $slug,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            }

            // MySQL drops the column's index together with the column.
            Schema::table('problem_categories', function (Blueprint $table) {
                $table->dropColumn('branch_id');
            });
        }

        // Names are now unique across the whole table (checked in application code). Existing
        // duplicates are left alone, only reported, so an operator can merge them by hand.
        $duplicates = DB::table('problem_categories')
            ->selectRaw('LOWER(category_name) as lname, COUNT(*) as total')
            ->groupBy(DB::raw('LOWER(category_name)'))
            ->havingRaw('COUNT(*) > 1')
            ->get();
        foreach ($duplicates as $dup) {
            Log::warning('problem_categories: duplicate category name already present', [
                'name' => $dup->lname,
                'count' => (int) $dup->total,
            ]);
        }
    }

    public function down(): void
    {
        if (!Schema::hasColumn('problem_categories', 'branch_id')) {
            Schema::table('problem_categories', function (Blueprint $table) {
                $table->string('branch_id', 64)->nullable()->index()->after('category_name');
            });
        }

        if (Schema::hasTable('problem_category_branches')) {
            $grouped = DB::table('problem_category_branches')
                ->orderBy('branch_id')
                ->get(['problem_category_id', 'branch_id'])
                ->groupBy('problem_category_id');

            foreach ($grouped as $categoryId => $rows) {
                $slugs = $rows->pluck('branch_id')->all();
                if (count($slugs) > 1) {
                    Log::warning('problem_category_branches rollback: category had several branches, keeping the lowest slug', [
                        'problem_category_ID' => $categoryId,
                        'branches' => $slugs,
                        'kept' => $slugs[0],
                    ]);
                }

                DB::table('problem_categories')
                    ->where('problem_category_ID', $categoryId)
                    ->update(['branch_id' => $slugs[0]]);
            }

            Schema::dropIfExists('problem_category_branches');
        }
    }

    /** Accepts a branch id, slug, code or name and returns the branch slug (same rules as TicketBranchResolver). */
    private function toSlug($value): ?string
    {
        $raw = trim((string) $value);
        if ($raw === '') {
            return null;
        }
        $lower = strtolower($raw);

        $branch = DB::table('branches')
            ->where('slug', $lower)
            ->orWhere('id', ctype_digit($raw) ? (int) $raw : -1)
            ->orWhereRaw('LOWER(code) = ?', [$lower])
            ->orWhereRaw('LOWER(name) = ?', [$lower])
            ->first(['slug']);

        return $branch->slug ?? null;
    }
};
