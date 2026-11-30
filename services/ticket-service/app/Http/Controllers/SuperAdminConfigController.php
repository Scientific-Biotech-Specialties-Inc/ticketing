<?php

namespace App\Http\Controllers;

use App\Events\BranchPriorityChanged;
use App\Events\BranchSlaPolicyChanged;
use App\Events\TicketChanged;
use App\Events\TicketLimitsUpdated;
use App\Exceptions\PurgeAlreadyInProgressException;
use App\Exceptions\PurgeExecutionFailedException;
use App\Services\AuditRetentionService;
use App\Services\BranchPriorityService;
use App\Services\CategoryVisibilityService;
use App\Services\TicketCacheService;
use App\Services\TicketCategoryRules;
use App\Services\TicketConfigurationService;
use Cron\CronExpression;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

class SuperAdminConfigController extends Controller
{
    protected TicketCacheService $cacheService;
    protected AuditRetentionService $auditRetentionService;

    public function __construct(
        TicketCacheService $cacheService,
        AuditRetentionService $auditRetentionService
    ) {
        $this->cacheService = $cacheService;
        $this->auditRetentionService = $auditRetentionService;
    }

    private function checkSuperAdmin(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }
        if (strtolower(str_replace(' ', '', $user->role ?? '')) !== 'superadmin') {
            return response()->json(['message' => 'Forbidden'], 403);
        }
        return null;
    }

    public function getSuperAdminConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $equipment = DB::table('machine_categories')
            ->select('category_ID as id', 'category_name as name')
            ->orderBy('category_name')
            ->get();

        $hasPrioritySlaCols = Schema::hasColumn('ticket_priorities', 'response_time_limit')
            && Schema::hasColumn('ticket_priorities', 'resolution_time_limit');
        $priorityCols = ['priority_ID as id', 'priority_name as name', 'color_code as color'];
        if ($hasPrioritySlaCols) {
            $priorityCols[] = 'response_time_limit';
            $priorityCols[] = 'resolution_time_limit';
        }
        $priorities = DB::table('ticket_priorities')
            ->select($priorityCols)
            ->orderBy('priority_ID')
            ->get()
            ->map(function ($p) {
                $defaults = $this->prioritySlaDefaults($p->name, $p->response_time_limit ?? null, $p->resolution_time_limit ?? null);
                $p->response_time_limit = $defaults['response_time_limit'];
                $p->resolution_time_limit = $defaults['resolution_time_limit'];
                return $p;
            })
            ->values();

        $ticketCategories = DB::table('problem_categories')
            ->select('problem_category_ID as id', 'category_name as name', 'is_active', 'is_system_default')
            ->orderBy('problem_category_ID')
            ->get();
        $branchIds = app(CategoryVisibilityService::class)->branchIdsFor($ticketCategories->pluck('id')->all());
        $ticketCounts = app(TicketCategoryRules::class)->ticketCounts($ticketCategories->pluck('id')->all());
        $ticketCategories = $ticketCategories->map(function ($row) use ($branchIds, $ticketCounts) {
            $row->branch_ids = $branchIds[(int) $row->id] ?? [];
            $row->ticket_count = $ticketCounts[(int) $row->id]['total'] ?? 0;
            $row->open_ticket_count = $ticketCounts[(int) $row->id]['open'] ?? 0;
            return $row;
        })->values();

        return response()->json([
            'equipment' => $equipment,
            'priorities' => $priorities,
            'ticket_categories' => $ticketCategories,
        ]);
    }

    public function createSuperAdminTicketCategory(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'is_active' => 'nullable|boolean',
            'branch_ids' => 'sometimes|nullable|array',
            'branch_ids.*' => 'string|max:64',
        ]);

        $visibility = app(CategoryVisibilityService::class);
        $name = trim($validated['name']);
        $visibility->assertNameAvailable($name);
        $branchIds = $visibility->validateBranchIds($validated['branch_ids'] ?? []);
        $isActive = array_key_exists('is_active', $validated) && $validated['is_active'] !== null
            ? (bool) $validated['is_active']
            : true;

        $id = DB::transaction(function () use ($name, $isActive, $branchIds, $visibility) {
            $id = DB::table('problem_categories')->insertGetId([
                'category_name' => $name,
                'is_active' => $isActive,
                'is_system_default' => false,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            $visibility->replace($id, $branchIds);

            return $id;
        });

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_create',
            'action_by_ID' => $user->emp_id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Categories',
                'target' => $name,
                'text' => "Created ticket category '{$name}'",
            ]),
            'created_at' => now(),
        ]);

        $this->cacheService->forgetFormOptions();
        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Ticket category created successfully.',
            'category' => [
                'id' => $id,
                'name' => $name,
                'is_active' => $isActive,
                'is_system_default' => false,
                'branch_ids' => $branchIds,
            ],
        ], 201);
    }

    public function updateSuperAdminTicketCategory(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'is_active' => 'nullable|boolean',
            'branch_ids' => 'sometimes|nullable|array',
            'branch_ids.*' => 'string|max:64',
        ]);

        $category = DB::table('problem_categories')->where('problem_category_ID', $id)->first();
        if (!$category) {
            return response()->json(['message' => 'Ticket category not found.'], 404);
        }

        $visibility = app(CategoryVisibilityService::class);
        $name = trim($validated['name']);
        $visibility->assertNameAvailable($name, $id);
        $branchIds = array_key_exists('branch_ids', $validated)
            ? $visibility->validateBranchIds($validated['branch_ids'], (bool) $category->is_system_default)
            : null;

        $updateData = [
            'category_name' => $name,
            'updated_at' => now(),
        ];
        if (array_key_exists('is_active', $validated)) {
            if (!$validated['is_active'] && $category->is_active && !$this->otherActiveTicketCategoryExists($id)) {
                return response()->json(['message' => 'At least one active ticket category must remain. Activate another category before deactivating this one.'], 422);
            }
            $updateData['is_active'] = $validated['is_active'];
        }

        DB::transaction(function () use ($id, $updateData, $branchIds, $visibility, $category, $name) {
            DB::table('problem_categories')
                ->where('problem_category_ID', $id)
                ->update($updateData);
            if ($branchIds !== null) {
                $visibility->replace($id, $branchIds);
            }
            app(TicketCategoryRules::class)->syncRename($id, $category->category_name, $name);
        });

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Categories',
                'target' => $name,
                'text' => "Updated ticket category from '{$category->category_name}' to '{$name}'",
            ]),
            'created_at' => now(),
        ]);

        $this->cacheService->forgetFormOptions();
        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Ticket category updated successfully.',
            'category' => [
                'id' => $id,
                'name' => $name,
                'is_active' => (bool) ($updateData['is_active'] ?? $category->is_active),
                'is_system_default' => (bool) $category->is_system_default,
                'branch_ids' => $visibility->branchIdsFor([$id])[$id] ?? [],
            ],
        ]);
    }

    public function deleteSuperAdminTicketCategory(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $category = DB::table('problem_categories')->where('problem_category_ID', $id)->first();
        if (!$category) {
            return response()->json(['message' => 'Ticket category not found.'], 404);
        }

        // No category is protected as a core default, but customers always need one to pick.
        if (!$this->otherActiveTicketCategoryExists($id)) {
            return response()->json(['message' => 'At least one active ticket category must remain. Add another category before deleting this one.'], 422);
        }

        $deleted = app(TicketCategoryRules::class)->remove($category);

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_delete',
            'action_by_ID' => $user->emp_id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Categories',
                'target' => $category->category_name,
                'text' => ($deleted ? 'Deleted' : 'Deactivated') . " ticket category '{$category->category_name}'",
            ]),
            'created_at' => now(),
        ]);

        $this->cacheService->forgetFormOptions();
        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => $deleted
                ? 'Ticket category deleted successfully.'
                : 'Category is referenced by existing tickets. It has been deactivated instead of deleted.',
            'deleted' => $deleted,
        ]);
    }

    /**
     * True when some other ticket category stays active, so removing or deactivating $id leaves at least one.
     */
    private function otherActiveTicketCategoryExists(int $id): bool
    {
        return DB::table('problem_categories')
            ->where('problem_category_ID', '!=', $id)
            ->where('is_active', true)
            ->exists();
    }

    public function createSuperAdminEquipment(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'name' => 'required|string|max:255',
        ]);

        $id = DB::table('machine_categories')->insertGetId([
            'category_name' => $validated['name'],
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        // Keep problem_categories in sync: a global row (no visibility rows, so every branch sees it),
        // skipped when any category already uses this name in any letter case.
        $exists = app(CategoryVisibilityService::class)->nameTaken($validated['name']);
        if (!$exists) {
            DB::table('problem_categories')->insert([
                'category_name' => $validated['name'],
                'is_active' => true,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        // Audit Log entry
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_create',
            'action_by_ID' => $user->emp_id,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Equipment Configuration',
                'target' => $validated['name'],
                'text' => "Created equipment category '{$validated['name']}'",
            ]),
            'created_at' => now(),
        ]);

        event(new TicketChanged(['type' => 'config']));
        $this->cacheService->forgetFormOptions();
        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Equipment category created successfully.',
            'id' => $id,
        ], 201);
    }

    public function updateSuperAdminEquipment(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'name' => 'required|string|max:255',
        ]);

        $category = DB::table('machine_categories')->where('category_ID', $id)->first();
        if (!$category) {
            return response()->json(['message' => 'Equipment category not found'], 404);
        }

        DB::table('machine_categories')
            ->where('category_ID', $id)
            ->update([
                'category_name' => $validated['name'],
                'updated_at' => now(),
            ]);

        DB::table('problem_categories')
            ->where('category_name', $category->category_name)
            ->update([
                'category_name' => $validated['name'],
                'updated_at' => now(),
            ]);

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Equipment Configuration',
                'target' => $validated['name'],
                'text' => "Updated equipment category from '{$category->category_name}' to '{$validated['name']}'",
            ]),
            'created_at' => now(),
        ]);

        event(new TicketChanged(['type' => 'config']));
        $this->cacheService->forgetFormOptions();
        $this->cacheService->clearTicketCaches();

        return response()->json(['message' => 'Equipment category updated successfully.']);
    }

    public function deleteSuperAdminEquipment(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $category = DB::table('machine_categories')->where('category_ID', $id)->first();
        if (!$category) {
            return response()->json(['message' => 'Equipment category not found'], 404);
        }

        DB::table('machine_categories')->where('category_ID', $id)->delete();
        DB::table('problem_categories')->where('category_name', $category->category_name)->delete();

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_delete',
            'action_by_ID' => $user->emp_id,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Equipment Configuration',
                'target' => $category->category_name,
                'text' => "Deleted equipment category '{$category->category_name}'",
            ]),
            'created_at' => now(),
        ]);

        event(new TicketChanged(['type' => 'config']));
        $this->cacheService->forgetFormOptions();
        $this->cacheService->clearTicketCaches();

        return response()->json(['message' => 'Equipment category deleted successfully.']);
    }

    public function createSuperAdminPriority(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'color' => 'required|string|max:255',
            'response_time_limit' => 'nullable|integer|min:1|max:525600',
            'resolution_time_limit' => 'nullable|integer|min:1|max:525600',
        ]);

        $defaults = $this->prioritySlaDefaults(
            $validated['name'],
            $validated['response_time_limit'] ?? null,
            $validated['resolution_time_limit'] ?? null
        );
        if ($defaults['resolution_time_limit'] < $defaults['response_time_limit']) {
            return response()->json([
                'message' => 'Resolution time cannot be shorter than response time.',
                'errors' => ['resolution_time_limit' => ['Resolution time cannot be shorter than response time.']],
            ], 422);
        }

        $insert = [
            'priority_name' => $validated['name'],
            'color_code' => $validated['color'],
            'created_at' => now(),
            'updated_at' => now(),
        ];
        if (Schema::hasColumn('ticket_priorities', 'response_time_limit') && Schema::hasColumn('ticket_priorities', 'resolution_time_limit')) {
            $insert['response_time_limit'] = $defaults['response_time_limit'];
            $insert['resolution_time_limit'] = $defaults['resolution_time_limit'];
        }

        $id = DB::table('ticket_priorities')->insertGetId($insert);

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_create',
            'action_by_ID' => $user->emp_id,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Priority Configuration',
                'target' => $validated['name'],
                'text' => "Created priority level '{$validated['name']}' with color '{$validated['color']}' (Response: {$defaults['response_time_limit']}m, Resolution: {$defaults['resolution_time_limit']}m)",
            ]),
            'created_at' => now(),
        ]);

        $this->publishPriorityConfigChange(BranchPriorityChanged::ACTION_CREATED, $validated['name'], null, $defaults, $user);

        return response()->json([
            'message' => 'Priority level created successfully.',
            'id' => $id,
        ], 201);
    }

    public function updateSuperAdminPriority(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'color' => 'required|string|max:255',
            'response_time_limit' => 'nullable|integer|min:1|max:525600',
            'resolution_time_limit' => 'nullable|integer|min:1|max:525600',
        ]);

        $priority = DB::table('ticket_priorities')->where('priority_ID', $id)->first();
        if (!$priority) {
            return response()->json(['message' => 'Priority level not found'], 404);
        }

        $hasSlaCols = Schema::hasColumn('ticket_priorities', 'response_time_limit')
            && Schema::hasColumn('ticket_priorities', 'resolution_time_limit');
        $currentDefaults = $this->prioritySlaDefaults(
            $priority->priority_name,
            $hasSlaCols ? ($priority->response_time_limit ?? null) : null,
            $hasSlaCols ? ($priority->resolution_time_limit ?? null) : null
        );

        $nextResp = array_key_exists('response_time_limit', $validated) && $validated['response_time_limit'] !== null
            ? (int) $validated['response_time_limit']
            : $currentDefaults['response_time_limit'];
        $nextRes = array_key_exists('resolution_time_limit', $validated) && $validated['resolution_time_limit'] !== null
            ? (int) $validated['resolution_time_limit']
            : $currentDefaults['resolution_time_limit'];

        if ($nextRes < $nextResp) {
            return response()->json([
                'message' => 'Resolution time cannot be shorter than response time.',
                'errors' => ['resolution_time_limit' => ['Resolution time cannot be shorter than response time.']],
            ], 422);
        }

        DB::transaction(function () use ($id, $priority, $validated, $hasSlaCols, $nextResp, $nextRes) {
            $update = [
                'priority_name' => $validated['name'],
                'color_code' => $validated['color'],
                'updated_at' => now(),
            ];
            if ($hasSlaCols) {
                $update['response_time_limit'] = $nextResp;
                $update['resolution_time_limit'] = $nextRes;
            }
            DB::table('ticket_priorities')->where('priority_ID', $id)->update($update);

            if (strcasecmp($priority->priority_name, $validated['name']) !== 0) {
                if (Schema::hasTable('sla_rules')) {
                    DB::table('sla_rules')
                        ->whereRaw('LOWER(priority) = ?', [strtolower($priority->priority_name)])
                        ->update(['priority' => $validated['name'], 'updated_at' => now()]);
                }
                if (Schema::hasTable('branch_sla_policies')) {
                    DB::table('branch_sla_policies')
                        ->whereRaw('LOWER(priority) = ?', [strtolower($priority->priority_name)])
                        ->update(['priority' => $validated['name'], 'updated_at' => now()]);
                }
                if (Schema::hasTable('branch_priority_overrides')) {
                    DB::table('branch_priority_overrides')
                        ->where('base_priority_id', $id)
                        ->whereRaw('LOWER(name) = ?', [strtolower($priority->priority_name)])
                        ->update(['name' => $validated['name'], 'updated_at' => now()]);
                }
            }
            if (Schema::hasTable('branch_priority_overrides') && $priority->color_code !== $validated['color']) {
                DB::table('branch_priority_overrides')
                    ->where('base_priority_id', $id)
                    ->where('color', $priority->color_code)
                    ->update(['color' => $validated['color'], 'updated_at' => now()]);
            }
        });

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Priority Configuration',
                'target' => $validated['name'],
                'text' => "Updated priority level from '{$priority->priority_name}' to '{$validated['name']}' (color: '{$validated['color']}')",
            ]),
            'created_at' => now(),
        ]);

        $this->publishPriorityConfigChange(
            BranchPriorityChanged::ACTION_UPDATED,
            $validated['name'],
            $currentDefaults,
            ['response_time_limit' => $nextResp, 'resolution_time_limit' => $nextRes],
            $user
        );

        return response()->json(['message' => 'Priority level updated successfully.']);
    }

    public function deleteSuperAdminPriority(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $priority = DB::table('ticket_priorities')->where('priority_ID', $id)->first();
        if (!$priority) {
            return response()->json(['message' => 'Priority level not found'], 404);
        }

        $activeTicketsCount = DB::table('tickets')->where('priority_ID', $id)->count();
        if ($activeTicketsCount > 0) {
            return response()->json([
                'message' => "Cannot remove priority '{$priority->priority_name}' because {$activeTicketsCount} ticket(s) are currently using it. Please reassign those tickets to another priority level first."
            ], 422);
        }

        try {
            DB::transaction(function () use ($id, $priority) {
                if (Schema::hasTable('sla_rules')) {
                    DB::table('sla_rules')
                        ->whereRaw('LOWER(priority) = ?', [strtolower($priority->priority_name)])
                        ->delete();
                }
                if (Schema::hasTable('branch_sla_policies')) {
                    DB::table('branch_sla_policies')
                        ->whereRaw('LOWER(priority) = ?', [strtolower($priority->priority_name)])
                        ->delete();
                }
                DB::table('ticket_priorities')->where('priority_ID', $id)->delete();
            });
        } catch (\Throwable $e) {
            return response()->json([
                'message' => "Failed to delete priority '{$priority->priority_name}': it is referenced by existing ticket records or configurations."
            ], 422);
        }

        $adminId = $user?->emp_id ?? $user?->id ?? 1;

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_delete',
            'action_by_ID' => $adminId,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Priority Configuration',
                'target' => $priority->priority_name,
                'text' => "Deleted priority level '{$priority->priority_name}'",
            ]),
            'created_at' => now(),
        ]);

        $this->publishPriorityConfigChange(BranchPriorityChanged::ACTION_REMOVED, $priority->priority_name, null, null, $user);

        return response()->json(['message' => 'Priority level deleted successfully.']);
    }

    public function getPrioritySlas(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        return response()->json($this->buildPrioritySlasPayload());
    }

    public function updatePrioritySla(Request $request, int $id)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'response_time_limit' => 'required|integer|min:1|max:525600',
            'resolution_time_limit' => 'required|integer|min:1|max:525600',
        ]);

        $resp = (int) $validated['response_time_limit'];
        $res = (int) $validated['resolution_time_limit'];
        if ($res < $resp) {
            return response()->json([
                'message' => 'Resolution time cannot be shorter than response time.',
                'errors' => ['resolution_time_limit' => ['Resolution time cannot be shorter than response time.']],
            ], 422);
        }

        $priority = DB::table('ticket_priorities')->where('priority_ID', $id)->first();
        if (!$priority) {
            return response()->json(['message' => 'Priority level not found'], 404);
        }

        $before = $this->prioritySlaDefaults(
            $priority->priority_name,
            $priority->response_time_limit ?? null,
            $priority->resolution_time_limit ?? null
        );
        $after = ['response_time_limit' => $resp, 'resolution_time_limit' => $res];

        DB::table('ticket_priorities')
            ->where('priority_ID', $id)
            ->update([
                'response_time_limit' => $resp,
                'resolution_time_limit' => $res,
                'updated_at' => now(),
            ]);

        $actorId = $user?->emp_id ?? $user?->id ?? 1;
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $actorId,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Priority SLA Configuration',
                'target' => $priority->priority_name,
                'text' => "Updated system-wide Priority SLA for '{$priority->priority_name}' (Response: {$before['response_time_limit']}m → {$resp}m, Resolution: {$before['resolution_time_limit']}m → {$res}m)",
                'before' => $before,
                'after' => $after,
            ]),
            'created_at' => now(),
        ]);

        $this->publishPriorityConfigChange(BranchPriorityChanged::ACTION_UPDATED, $priority->priority_name, $before, $after, $user);

        return response()->json([
            'message' => "System-wide SLA for {$priority->priority_name} updated. Inherited branch SLAs and new tickets reflect this change.",
        ] + $this->buildPrioritySlasPayload());
    }

    public function bulkUpdatePrioritySlas(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $validated = $request->validate([
            'priorities' => 'required|array|min:1',
            'priorities.*.id' => 'required|integer|exists:ticket_priorities,priority_ID',
            'priorities.*.response_time_limit' => 'required|integer|min:1|max:525600',
            'priorities.*.resolution_time_limit' => 'required|integer|min:1|max:525600',
        ]);

        foreach ($validated['priorities'] as $idx => $item) {
            if ((int) $item['resolution_time_limit'] < (int) $item['response_time_limit']) {
                return response()->json([
                    'message' => 'Resolution time cannot be shorter than response time.',
                    'errors' => ["priorities.{$idx}.resolution_time_limit" => ['Resolution time cannot be shorter than response time.']],
                ], 422);
            }
        }

        $actorId = $user?->emp_id ?? $user?->id ?? 1;
        $changes = [];

        DB::transaction(function () use ($validated, $actorId, &$changes) {
            foreach ($validated['priorities'] as $item) {
                $id = (int) $item['id'];
                $resp = (int) $item['response_time_limit'];
                $res = (int) $item['resolution_time_limit'];

                $row = DB::table('ticket_priorities')->where('priority_ID', $id)->lockForUpdate()->first();
                if (!$row) {
                    continue;
                }

                $before = $this->prioritySlaDefaults(
                    $row->priority_name,
                    $row->response_time_limit ?? null,
                    $row->resolution_time_limit ?? null
                );

                if ($before['response_time_limit'] === $resp && $before['resolution_time_limit'] === $res) {
                    continue;
                }

                DB::table('ticket_priorities')->where('priority_ID', $id)->update([
                    'response_time_limit' => $resp,
                    'resolution_time_limit' => $res,
                    'updated_at' => now(),
                ]);

                $after = ['response_time_limit' => $resp, 'resolution_time_limit' => $res];
                $changes[] = ['name' => $row->priority_name, 'before' => $before, 'after' => $after];

                DB::table('ticket_audit_logs')->insert([
                    'ticket_ID' => null,
                    'action_type' => 'config_update',
                    'action_by_ID' => $actorId,
                    'actor_type' => 'superadmin',
                    'details' => json_encode([
                        'module' => 'Priority SLA Configuration',
                        'target' => $row->priority_name,
                        'text' => "Updated system-wide Priority SLA for '{$row->priority_name}' (Response: {$before['response_time_limit']}m → {$resp}m, Resolution: {$before['resolution_time_limit']}m → {$res}m)",
                        'before' => $before,
                        'after' => $after,
                    ]),
                    'created_at' => now(),
                ]);
            }
        });

        if (!empty($changes)) {
            $this->publishPriorityConfigChange(BranchPriorityChanged::ACTION_UPDATED, 'system-priorities', null, ['changes' => $changes], $user);
        }

        return response()->json([
            'message' => 'System-wide Priority SLAs saved. Inherited branch SLAs and new tickets reflect these changes.',
        ] + $this->buildPrioritySlasPayload());
    }

    private function buildPrioritySlasPayload(): array
    {
        $rows = DB::table('ticket_priorities')
            ->orderByDesc('priority_ID')
            ->get();

        $overridesByPriority = collect();
        if (Schema::hasTable('branch_priority_overrides') && Schema::hasTable('branches')) {
            $overridesByPriority = DB::table('branch_priority_overrides as bpo')
                ->join('branches as b', 'b.slug', '=', 'bpo.branch_id')
                ->where('b.is_active', true)
                ->select('bpo.base_priority_id', 'b.slug as branch_id', 'b.name as branch_name')
                ->orderBy('b.name')
                ->get()
                ->groupBy('base_priority_id');
        }

        $priorities = $rows->map(function ($row) use ($overridesByPriority) {
            $limits = $this->prioritySlaDefaults(
                $row->priority_name,
                $row->response_time_limit ?? null,
                $row->resolution_time_limit ?? null
            );
            $branches = ($overridesByPriority->get($row->priority_ID) ?? collect())
                ->map(fn ($b) => ['id' => $b->branch_id, 'name' => $b->branch_name])
                ->values()
                ->all();

            return [
                'id' => (int) $row->priority_ID,
                'name' => $row->priority_name,
                'color' => $row->color_code,
                'responseTimeLimit' => $limits['response_time_limit'],
                'resolutionTimeLimit' => $limits['resolution_time_limit'],
                'branchOverrideCount' => count($branches),
                'overriddenBranches' => $branches,
                'updatedAt' => $row->updated_at,
            ];
        })->values()->all();

        return [
            'priorities' => $priorities,
            'slaChangePolicy' => [
                'mode' => 'new_tickets_only',
                'recalculatesExistingOpenTickets' => false,
                'tooltip' => 'Changes to system-wide Priority SLAs immediately update inherited Branch SLAs and apply to new tickets (or when you run Recalculate Open Tickets). Branches with custom overrides keep their overrides.',
            ],
        ];
    }

    private function prioritySlaDefaults(string $priorityName, $response = null, $resolution = null): array
    {
        $fallback = BranchPriorityService::SYSTEM_DEFAULT_SLAS[strtolower(trim($priorityName))] ?? BranchPriorityService::FALLBACK_SLA;

        return [
            'response_time_limit' => ($response !== null && (int) $response > 0) ? (int) $response : $fallback['responseTimeLimit'],
            'resolution_time_limit' => ($resolution !== null && (int) $resolution > 0) ? (int) $resolution : $fallback['resolutionTimeLimit'],
        ];
    }

    private function publishPriorityConfigChange(string $action, string $targetName, ?array $before, ?array $after, $user): void
    {
        $this->cacheService->forgetFormOptions();
        try {
            $this->cacheService->clearTicketCaches();
        } catch (\Throwable $e) {
            Log::warning('Priority config cache invalidation failed: ' . $e->getMessage());
        }

        $actorId = $user?->emp_id ?? $user?->id ?? null;
        $actorInt = $actorId !== null ? (int) $actorId : null;
        $nowIso = now()->toIso8601String();

        try {
            event(new TicketChanged(['type' => 'config', 'section' => 'priority-sla']));
            event(new BranchPriorityChanged($action, 'system', $before, $after, $actorInt, $nowIso));
            event(new BranchSlaPolicyChanged(
                $action === BranchPriorityChanged::ACTION_REMOVED ? BranchSlaPolicyChanged::ACTION_REMOVED : BranchSlaPolicyChanged::ACTION_SAVED,
                'system',
                'system',
                $targetName,
                $before,
                $after,
                $actorInt,
                $nowIso
            ));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting priority config change failed: ' . $e->getMessage());
        }
    }

    /**
     * Configuration change history for the Super Admin History page: actions taken by a superadmin plus
     * every config_* audit entry, newest first. The page searches and paginates on the client, so this
     * returns a flat list capped at the newest 1000 rows to keep the payload bounded.
     */
    public function getSuperAdminHistory(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $logs = DB::table('ticket_audit_logs as tal')
            ->leftJoin('employees as e', 'e.emp_id', '=', 'tal.action_by_ID')
            ->select('tal.*', 'e.first_name', 'e.last_name', 'e.role')
            ->where(function ($q) {
                $q->where('tal.actor_type', 'superadmin')
                    ->orWhere('tal.action_type', 'like', 'config_%');
            })
            ->orderByDesc('tal.created_at')
            ->orderByDesc('tal.log_ID')
            ->limit(1000)
            ->get();

        $formattedLogs = $logs->map(function ($log) {
            $firstName = $log->first_name ?? 'System';
            $lastName = $log->last_name ?? '';
            $userFullName = trim($firstName . ' ' . $lastName) ?: 'System';

            $module = 'System';
            $target = 'System';
            $details = $log->details;

            $detailsDecoded = json_decode((string) $log->details, true);
            if (is_array($detailsDecoded)) {
                $module = $detailsDecoded['module'] ?? 'System';
                $target = $detailsDecoded['target'] ?? 'System';
                $details = $detailsDecoded['text'] ?? '';
            }

            $actionType = (string) $log->action_type;
            if (str_contains($actionType, 'create')) {
                $action = 'Created';
            } elseif (str_contains($actionType, 'delete')) {
                $action = 'Deleted';
            } else {
                $action = 'Updated';
            }

            return [
                'id' => $log->log_ID,
                'timestamp' => $log->created_at,
                'user' => $userFullName,
                'role' => 'Super Admin',
                'action' => $action,
                'module' => $module,
                'target' => $target,
                'details' => $details,
            ];
        });

        return response()->json($formattedLogs);
    }

    public function getSuperAdminAuditLogs(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $validator = \Illuminate\Support\Facades\Validator::make($request->query(), [
            'date_from' => 'nullable|date',
            'date_to' => 'nullable|date',
            'event_type' => 'nullable|string|max:64',
            'branch_id' => 'nullable|integer|min:1',
            'actor' => 'nullable|string|max:100',
            'search' => 'nullable|string|max:200',
            'page' => 'nullable|integer|min:1',
            'per_page' => 'nullable|integer|min:1|max:200',
        ]);
        if ($validator->fails()) {
            return response()->json(['status' => 'error', 'message' => 'Invalid audit log filter.', 'errors' => $validator->errors()], 422);
        }

        $query = DB::table('ticket_audit_logs as tal')
            ->leftJoin('employees as e', function ($join) {
                $join->on('e.emp_id', '=', 'tal.action_by_ID')
                    ->whereIn('tal.actor_type', ['employee', 'superadmin', 'admin', 'cs', 'customerservice']);
            })
            ->leftJoin('clients as c', function ($join) {
                $join->on('c.id', '=', 'tal.action_by_ID')
                    ->where('tal.actor_type', '=', 'customer');
            })
            ->leftJoin('tickets as t', 't.ticket_ID', '=', 'tal.ticket_ID')
            ->select('tal.*', 'e.first_name', 'e.last_name', 'e.role', 'c.client_name', 't.branch_id as ticket_branch_id', 't.ticket_number');

        // Combined filters: every supplied criterion must match.
        if ($request->filled('date_from')) {
            $query->where('tal.created_at', '>=', \Carbon\Carbon::parse($request->query('date_from'))->startOfDay());
        }
        if ($request->filled('date_to')) {
            $query->where('tal.created_at', '<=', \Carbon\Carbon::parse($request->query('date_to'))->endOfDay());
        }
        if ($request->filled('event_type')) {
            $query->where('tal.action_type', $request->query('event_type'));
        }
        if ($request->filled('branch_id')) {
            // Entries not tied to a ticket carry no branch, so they are excluded when narrowing by branch.
            // tickets.branch_id is a string that may hold the branch id, slug or code (NULL for the main
            // branch), so match it the same way the admin dashboard does instead of by integer id only.
            $branch = DB::table('branches')->where('id', (int) $request->query('branch_id'))->first();
            $query->whereNotNull('t.ticket_ID');
            if ($branch) {
                \Ticketing\Reporting\BranchScope::applyTicketFilter($query, $branch);
            } else {
                $query->whereRaw('1 = 0');
            }
        }
        if ($request->filled('actor')) {
            $actor = '%' . $request->query('actor') . '%';
            $query->where(function ($sub) use ($actor) {
                $sub->whereRaw("CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, '')) LIKE ?", [$actor])
                    ->orWhere('c.client_name', 'like', $actor);
            });
        }
        if ($request->filled('search')) {
            $term = '%' . $request->query('search') . '%';
            $query->where(function ($sub) use ($term) {
                $sub->where('tal.details', 'like', $term)
                    ->orWhere('tal.action_type', 'like', $term)
                    ->orWhere('tal.ticket_ID', 'like', $term)
                    ->orWhere('t.ticket_number', 'like', $term);
            });
        }

        $query->orderBy('tal.created_at', 'desc')->orderBy('tal.log_ID', 'desc');

        // Pagination is opt in so existing clients that expect the full list keep working.
        $paginate = $request->filled('page') || $request->filled('per_page');
        $total = null;
        $page = 1;
        $perPage = 25;
        if ($paginate) {
            $page = (int) $request->query('page', 1);
            $perPage = (int) $request->query('per_page', 25);
            $total = (clone $query)->getCountForPagination();
            $query->forPage($page, $perPage);
        }
        $logs = $query->get();

        // Resolve a ticket's stored branch reference (id, slug or code) to its branch row.
        $branchLookup = [];
        foreach (DB::table('branches')->get(['id', 'slug', 'code', 'name']) as $b) {
            foreach ([(string) $b->id, (string) $b->slug, (string) $b->code] as $key) {
                if ($key !== '') {
                    $branchLookup[strtolower($key)] ??= $b;
                }
            }
        }

        $formattedLogs = $logs->map(function ($log) use ($branchLookup) {
            $ticketBranch = $log->ticket_branch_id !== null
                ? ($branchLookup[strtolower((string) $log->ticket_branch_id)] ?? null)
                : null;
            $userFullName = 'System';
            $role = 'System';

            if ($log->actor_type === 'customer') {
                $role = 'Customer';
                $userFullName = $log->client_name ?? 'Customer';
            } elseif ($log->actor_type === 'system' || (int)$log->action_by_ID === 0) {
                $userFullName = 'System';
                $role = 'System';
            } elseif ($log->actor_type === 'superadmin') {
                $role = 'Super Admin';
                $userFullName = trim(($log->first_name ?? '') . ' ' . ($log->last_name ?? '')) ?: 'Super Admin';
            } else {
                $userFullName = trim(($log->first_name ?? '') . ' ' . ($log->last_name ?? '')) ?: 'Staff';
                $role = $log->role ? ucwords($log->role) : 'Employee';
            }

            $action = 'Updated';
            $module = 'Tickets';
            // Use the stored ticket number; padding the internal row ID names a different ticket once the two diverge.
            $target = $log->ticket_ID
                ? ($log->ticket_number ?: 'TKT-' . str_pad((string) $log->ticket_ID, 4, '0', STR_PAD_LEFT))
                : 'System';
            $details = $log->details;

            $detailsDecoded = json_decode($log->details, true);
            if ($log->actor_type === 'superadmin' && $detailsDecoded) {
                $module = $detailsDecoded['module'] ?? 'System';
                $target = $detailsDecoded['target'] ?? $target;
                $details = $detailsDecoded['text'] ?? '';
                
                if (str_contains($log->action_type, 'create')) {
                    $action = 'Created';
                } elseif (str_contains($log->action_type, 'delete')) {
                    $action = 'Deleted';
                } else {
                    $action = 'Updated';
                }
            } else {
                if ($log->action_type === 'create') {
                    $action = 'Created';
                    if ($detailsDecoded && isset($detailsDecoded['title'])) {
                        $details = "Created ticket \"" . $detailsDecoded['title'] . "\"";
                    }
                } elseif ($log->action_type === 'accept') {
                    $action = 'Accepted';
                } elseif ($log->action_type === 'reassign_request') {
                    $action = 'Reassign Requested';
                } elseif ($log->action_type === 'reassign_approve') {
                    $action = 'Reassign Approved';
                } elseif ($log->action_type === 'reassign_reject') {
                    $action = 'Reassign Rejected';
                } elseif ($log->action_type === 'internal_note') {
                    $action = 'Internal Note Added';
                } elseif ($log->action_type === 'employee_update') {
                    $action = 'Employee Updated';
                } elseif ($log->action_type === 'system_alert') {
                    $action = 'System Alert';
                    $module = 'Security & System';
                    $target = $detailsDecoded['incident_id'] ?? $detailsDecoded['target'] ?? 'System';
                    $details = $detailsDecoded['text'] ?? $detailsDecoded['message'] ?? 'System Issue Detected';
                } elseif ($log->action_type === 'system_alert_burst') {
                    $action = 'Alert Burst';
                    $module = 'Security & System';
                    $target = $detailsDecoded['incident_id'] ?? $detailsDecoded['target'] ?? 'System';
                    $details = $detailsDecoded['text'] ?? $detailsDecoded['message'] ?? 'Repeat Alert Burst Grouped';
                }

                if ($log->action_type !== 'create' && $detailsDecoded && !str_starts_with((string)$log->action_type, 'system_alert')) {
                    if (isset($detailsDecoded['field'])) {
                        $field = $detailsDecoded['field'];
                        $oldVal = is_array($detailsDecoded['old']) ? json_encode($detailsDecoded['old']) : ($detailsDecoded['old'] ?? 'null');
                        $newVal = is_array($detailsDecoded['new']) ? json_encode($detailsDecoded['new']) : ($detailsDecoded['new'] ?? 'null');
                        $details = "Changed field '{$field}' from '{$oldVal}' to '{$newVal}'";
                    } elseif (isset($detailsDecoded['message'])) {
                        $details = $detailsDecoded['message'];
                    } elseif (isset($detailsDecoded['reason'])) {
                        $details = "Reason: " . $detailsDecoded['reason'];
                    } elseif (isset($detailsDecoded['note'])) {
                        $details = "Note: " . $detailsDecoded['note'];
                    }
                }
            }

            return [
                'id' => $log->log_ID,
                'timestamp' => $log->created_at,
                'user' => $userFullName,
                'role' => $role,
                'action' => $action,
                'module' => $module,
                'target' => $target,
                'details' => $details,
                'incident_id' => $detailsDecoded['incident_id'] ?? null,
                'severity' => $detailsDecoded['severity'] ?? null,
                'burst_count' => $detailsDecoded['burst_count'] ?? 1,
                'event_type' => $log->action_type,
                'branch_id' => $ticketBranch ? (int) $ticketBranch->id : null,
                'branch' => $ticketBranch->name ?? null,
            ];
        })->values();

        if ($paginate) {
            return response()->json([
                'entries' => $formattedLogs,
                'count' => $formattedLogs->count(),
                'pagination' => [
                    'current_page' => $page,
                    'per_page' => $perPage,
                    'total' => $total,
                    'last_page' => max(1, (int) ceil($total / $perPage)),
                ],
            ]);
        }

        return response()->json($formattedLogs);
    }

    /**
     * Distinct, database backed values for the audit log filter dropdowns.
     */
    public function getAuditLogFilterOptions(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $actionTypes = DB::table('ticket_audit_logs')->whereNotNull('action_type')->distinct()->orderBy('action_type')->pluck('action_type')->values();
        $branches = DB::table('branches')->orderBy('name')->get(['id', 'name', 'code'])->map(fn ($b) => [
            'id' => (int) $b->id,
            'name' => $b->name,
            'code' => $b->code,
        ])->values();
        $actorRoles = DB::table('ticket_audit_logs')->whereNotNull('actor_type')->distinct()->orderBy('actor_type')->pluck('actor_type')->values();

        return response()->json([
            'action_types' => $actionTypes,
            'branches' => $branches,
            'actor_roles' => $actorRoles,
        ]);
    }

    /**
     * Retrieve paginated security and system incident alerts.
     */
    public function getSecurityIncidents(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $query = DB::table('system_security_alerts');

        if ($request->filled('category')) {
            $query->where('category', $request->query('category'));
        }
        if ($request->filled('severity')) {
            $query->where('severity', $request->query('severity'));
        }
        if ($request->filled('q')) {
            $q = '%' . $request->query('q') . '%';
            $query->where(function ($sub) use ($q) {
                $sub->where('incident_id', 'like', $q)
                    ->orWhere('title', 'like', $q)
                    ->orWhere('message', 'like', $q)
                    ->orWhere('service', 'like', $q);
            });
        }

        $incidents = $query->orderBy('last_seen_at', 'desc')->paginate((int) $request->query('limit', 25));

        return response()->json($incidents);
    }

    /**
     * Retrieve technical context for a specific security incident.
     */
    public function getSecurityIncidentDetail(Request $request, string $incidentId)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $incident = DB::table('system_security_alerts')->where('incident_id', $incidentId)->first();
        if (!$incident) {
            return response()->json(['message' => 'Security incident not found.'], 404);
        }

        $decodedContext = json_decode($incident->context_data ?? '{}', true) ?: [];

        return response()->json([
            'incident' => $incident,
            'context' => $decodedContext,
        ]);
    }

    private function authorizeRetentionSuperAdmin(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status' => 'error',
                'code' => 'UNAUTHENTICATED',
                'message' => 'Unauthorized',
            ], 401);
        }
        if (strtolower(str_replace(' ', '', $user->role ?? '')) !== 'superadmin') {
            return response()->json([
                'status' => 'error',
                'code' => 'FORBIDDEN',
                'message' => 'Forbidden: Super Admin access required.',
            ], 403);
        }
        return null;
    }

    private function resolveOperatorEmpId(Request $request): ?int
    {
        $user = $request->user();
        if (!$user) {
            return null;
        }
        $empId = $user->emp_id ?? $user->id ?? null;
        return $empId !== null ? (int) $empId : null;
    }

    /**
     * Spec 0030: Retrieve active audit log retention policy, schedule, impact estimate, and last run.
     */
    public function getLogRetentionConfig(Request $request)
    {
        if ($err = $this->authorizeRetentionSuperAdmin($request)) {
            return $err;
        }

        return response()->json($this->auditRetentionService->getRetentionConfiguration());
    }

    /**
     * Spec 0030: Update audit log retention policy with enforced 30-day safety floor.
     */
    public function updateLogRetentionConfig(Request $request)
    {
        if ($err = $this->authorizeRetentionSuperAdmin($request)) {
            return $err;
        }

        $floor = $this->auditRetentionService->getSafetyFloorDays();
        $validator = Validator::make($request->all(), [
            'retention_days' => ['required', 'integer', "min:{$floor}", 'max:3650'],
            'is_auto_purge_enabled' => ['sometimes', 'boolean'],
            'purge_schedule' => [
                'sometimes',
                'string',
                'max:64',
                function (string $attribute, mixed $value, \Closure $fail): void {
                    if (!CronExpression::isValidExpression(trim((string) $value))) {
                        $fail("The {$attribute} field must be a valid cron expression.");
                    }
                },
            ],
        ]);

        if ($validator->fails()) {
            return response()->json([
                'status' => 'error',
                'code' => 'INVALID_RETENTION_POLICY',
                'message' => $validator->errors()->first(),
                'errors' => $validator->errors(),
            ], 422);
        }

        $operatorId = $this->resolveOperatorEmpId($request);
        $settings = $this->auditRetentionService->updateRetentionConfiguration(
            $validator->validated(),
            $operatorId
        );

        return response()->json([
            'status' => 'success',
            'message' => 'Log retention policy updated successfully.',
            'retention_days' => $settings->retention_days,
            'settings' => [
                'id' => $settings->id,
                'retention_days' => $settings->retention_days,
                'is_auto_purge_enabled' => $settings->is_auto_purge_enabled,
                'purge_schedule' => $settings->purge_schedule,
                'chunk_size' => $settings->chunk_size,
                'updated_by_id' => $settings->updated_by_id,
                'updated_at' => $settings->updated_at?->toIso8601String(),
            ],
        ]);
    }

    /**
     * Spec 0030: Calculate exact pre-purge expired record impact without mutating database state.
     */
    public function getLogRetentionImpact(Request $request)
    {
        if ($err = $this->authorizeRetentionSuperAdmin($request)) {
            return $err;
        }

        $floor = $this->auditRetentionService->getSafetyFloorDays();
        $validator = Validator::make($request->query(), [
            'preview_days' => ['sometimes', 'nullable', 'integer', "min:{$floor}", 'max:3650'],
        ]);

        if ($validator->fails()) {
            return response()->json([
                'status' => 'error',
                'code' => 'INVALID_RETENTION_DAYS',
                'message' => $validator->errors()->first(),
                'errors' => $validator->errors(),
            ], 422);
        }

        $validated = $validator->validated();
        $previewDays = isset($validated['preview_days']) && $validated['preview_days'] !== null
            ? (int) $validated['preview_days']
            : null;

        return response()->json($this->auditRetentionService->calculateImpact($previewDays));
    }

    /**
     * Spec 0030: Trigger manual keyset-chunked audit log purge protected by Redis concurrency mutex.
     */
    public function purgeAuditLogs(Request $request)
    {
        if ($err = $this->authorizeRetentionSuperAdmin($request)) {
            return $err;
        }

        $floor = $this->auditRetentionService->getSafetyFloorDays();
        if ($request->has('retention_days') && $request->input('retention_days') !== null) {
            $validator = Validator::make($request->all(), [
                'retention_days' => ['integer', "min:{$floor}", 'max:3650'],
            ]);
            if ($validator->fails()) {
                return response()->json([
                    'status' => 'error',
                    'code' => 'INVALID_RETENTION_DAYS',
                    'message' => $validator->errors()->first(),
                    'errors' => $validator->errors(),
                ], 422);
            }
        }

        $operatorId = $this->resolveOperatorEmpId($request);

        try {
            $run = $this->auditRetentionService->executePurge('manual', $operatorId);

            return response()->json([
                'status' => $run->status,
                'message' => "Successfully purged {$run->records_deleted} expired audit log records.",
                'run_id' => $run->id,
                'records_identified' => $run->records_identified,
                'records_deleted' => $run->records_deleted,
                'cutoff_timestamp' => $run->cutoff_timestamp?->toIso8601String(),
                'duration_ms' => $run->duration_ms,
                'purged_count' => $run->records_deleted,
                'threshold_date' => $run->cutoff_timestamp?->toIso8601String(),
                'purged_at' => $run->created_at?->toIso8601String(),
            ]);
        } catch (PurgeAlreadyInProgressException $e) {
            return response()->json([
                'status' => 'error',
                'code' => 'PURGE_ALREADY_IN_PROGRESS',
                'message' => 'PURGE_ALREADY_IN_PROGRESS',
                'detail' => 'Another audit log purge operation is currently in progress.',
            ], 409);
        } catch (PurgeExecutionFailedException $e) {
            return response()->json([
                'status' => 'error',
                'code' => 'PURGE_EXECUTION_FAILED',
                'message' => 'Audit log purge execution failed.',
                'detail' => $e->getMessage(),
                'run_id' => $e->getPurgeRun()?->id,
            ], 500);
        }
    }

    /**
     * Spec 0030: Retrieve paginated historical audit purge run records.
     */
    public function getLogRetentionHistory(Request $request)
    {
        if ($err = $this->authorizeRetentionSuperAdmin($request)) {
            return $err;
        }

        $validator = Validator::make($request->query(), [
            'page' => ['sometimes', 'integer', 'min:1'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
        ]);

        if ($validator->fails()) {
            return response()->json([
                'status' => 'error',
                'code' => 'INVALID_PAGINATION_PARAMETERS',
                'message' => $validator->errors()->first(),
                'errors' => $validator->errors(),
            ], 422);
        }

        $validated = $validator->validated();
        $page = (int) ($validated['page'] ?? 1);
        $perPage = (int) ($validated['per_page'] ?? 15);

        return response()->json($this->auditRetentionService->getPurgeHistory($page, $perPage));
    }


    /**
     * Retrieve the system-wide max-open-ticket configuration.
     */
    public function getTicketLimit(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $config = TicketConfigurationService::getLimitConfig();

        return response()->json([
            'key' => 'limits',
            'value' => $config,
        ]);
    }

    /**
     * Update the max-open-ticket policy and record the authenticated actor.
     */
    public function updateTicketLimit(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $payload = $request->input('value', $request->all());
        $validator = \Illuminate\Support\Facades\Validator::make($payload, [
            'isUnlimited' => ['required', 'boolean'],
            'limit' => ['required', 'integer', 'min:1', 'max:1000'],
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation Error: Invalid max open tickets configuration.',
                'errors' => $validator->errors(),
            ], 422);
        }

        $user = $request->user();
        $before = TicketConfigurationService::getLimitConfig();

        try {
            $updated = TicketConfigurationService::updateLimitConfig($validator->validated(), $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $this->recordTicketLimitChange($user, $before, $updated, 'config_update');

        return response()->json([
            'message' => 'Max open tickets configuration updated successfully.',
            'key' => 'limits',
            'value' => $updated,
        ]);
    }

    /**
     * Reset the max-open-ticket policy to Unlimited.
     */
    public function resetTicketLimit(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $user = $request->user();
        $before = TicketConfigurationService::getLimitConfig();

        try {
            $updated = TicketConfigurationService::resetLimitConfig($user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $this->recordTicketLimitChange($user, $before, $updated, 'config_reset');

        return response()->json([
            'message' => 'Max open tickets configuration reset to Unlimited.',
            'key' => 'limits',
            'value' => $updated,
        ]);
    }

    private function recordTicketLimitChange($user, array $before, array $after, string $actionType): void
    {
        if ($before === $after) {
            return;
        }

        $changedAt = now();
        $actorId = (int) ($user->emp_id ?? $user->id);
        $previousLimit = $before['isUnlimited'] ? 'unlimited' : (int) $before['limit'];
        $newLimit = $after['isUnlimited'] ? 'unlimited' : (int) $after['limit'];

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => $actionType,
            'action_by_ID' => $actorId,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Limit Configuration',
                'target' => 'Max Open Tickets per Requester',
                'text' => "Changed max open tickets from {$previousLimit} to {$newLimit}.",
                'previous_limit' => $previousLimit,
                'new_limit' => $newLimit,
                'previous_value' => $before,
                'new_value' => $after,
                'changed_at' => $changedAt->toIso8601String(),
            ]),
            'created_at' => $changedAt,
        ]);

        try {
            event(new TicketLimitsUpdated(
                $before,
                $after,
                $actorId,
                $changedAt->toIso8601String()
            ));
        } catch (\Throwable $e) {
            Log::warning('Broadcasting TicketLimitsUpdated failed: ' . $e->getMessage());
        }
    }

    /**
     * Retrieve the ticket lifecycle window configuration (reopen & auto-close).
     */
    public function getWindowConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $config = \App\Services\TicketConfigurationService::getWindowConfig();

        return response()->json(array_merge([
            'key' => 'windows',
            'value' => $config,
        ], $config));
    }

    /**
     * Update the ticket lifecycle window configuration independently with strict validation.
     */
    public function updateWindowConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $payload = $request->input('value', $request->all());

        $validator = \Illuminate\Support\Facades\Validator::make($payload, [
            'reopenEnabled' => 'sometimes|boolean',
            'reopenWindowDays' => [
                'sometimes',
                'required',
                function ($attribute, $value, $fail) {
                    if (!is_numeric($value)) {
                        $fail('The reopen window duration must be a valid numeric value.');
                        return;
                    }
                    $num = (float) $value;
                    if ($num <= 0) {
                        $fail('The reopen window duration must be a positive number greater than zero.');
                        return;
                    }
                    if ((int) $value != $num) {
                        $fail('The reopen window duration must be a whole integer number of days.');
                    }
                },
            ],
            'autoCloseEnabled' => 'sometimes|boolean',
            'autoCloseWindowDays' => [
                'sometimes',
                'required',
                function ($attribute, $value, $fail) {
                    if (!is_numeric($value)) {
                        $fail('The auto-close window duration must be a valid numeric value.');
                        return;
                    }
                    $num = (float) $value;
                    if ($num <= 0) {
                        $fail('The auto-close window duration must be a positive number greater than zero.');
                        return;
                    }
                    if ((int) $value != $num) {
                        $fail('The auto-close window duration must be a whole integer number of days.');
                    }
                },
            ],
            'reassignmentLimitEnabled' => 'sometimes|boolean',
            'maxReassignmentRequests' => 'sometimes|required|integer|min:1|max:100',
        ], [
            'reopenEnabled.boolean' => 'The reopen enabled setting must be true or false.',
            'autoCloseEnabled.boolean' => 'The auto-close enabled setting must be true or false.',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation Error: Invalid window configuration values.',
                'errors' => $validator->errors(),
            ], 422);
        }

        $validated = $validator->validated();

        try {
            $updated = \App\Services\TicketConfigurationService::updateWindowConfig($validated, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $reopenText = ($updated['reopenEnabled'] ?? true)
            ? "Enabled ({$updated['reopenWindowDays']} days)"
            : "Disabled";
        $autoCloseText = ($updated['autoCloseEnabled'] ?? true)
            ? "Enabled ({$updated['autoCloseWindowDays']} days)"
            : "Disabled";

        // Audit Log entry in ticket-service
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Lifecycle Window Configuration',
                'target' => 'Reopen & Auto-Close Windows',
                'text' => "Updated ticket lifecycle windows: Customer Reopen is {$reopenText}, Auto-Close is {$autoCloseText}. Changes apply only to subsequent lifecycle actions.",
            ]),
            'created_at' => now(),
        ]);

        event(new TicketChanged([
            'type' => 'config',
            'section' => 'windows',
            'data' => $updated,
        ]));

        $this->cacheService->clearTicketCaches();

        return response()->json(array_merge([
            'message' => 'Ticket lifecycle window configuration updated successfully.',
            'key' => 'windows',
            'value' => $updated,
        ], $updated));
    }

    /**
     * View active notification recipient routing.
     */
    public function getNotificationRouting(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $routing = \App\Services\TicketConfigurationService::getRoutingConfig();

        return response()->json([
            'key' => 'routing',
            'value' => $routing,
            'immutable_scope' => [
                'system_alert' => [
                    'locked' => true,
                    'recipients' => ['role_superadmin'],
                    'description' => 'System alerts are strictly hard-coded to Super Admin at dispatch level and cannot be modified.',
                ],
            ],
        ]);
    }

    /**
     * Update notification recipient routing with strict validation:
     * - Rejects any save with 0 recipients in a configurable scope
     * - Explicitly excludes and rejects system_alert modification
     * - Dispatches TicketChanged broadcast and writes audit log
     */
    public function updateNotificationRouting(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $rawPayload = $request->all();
        $routingPayload = $request->input('routing', $request->input('value', $rawPayload));

        // 1. Explicitly reject system_alert from configurable scope
        if (isset($routingPayload['system_alert']) || isset($rawPayload['system_alert'])) {
            return response()->json([
                'message' => 'Validation Error: system_alert cannot be configured. System alerts are strictly hard-coded to Super Admin at dispatch level.',
                'errors' => [
                    'system_alert' => ['System alerts are restricted to Super Admin and cannot be customized via recipient routing.'],
                ],
            ], 422);
        }

        $titles = [
            'new_ticket' => 'New Ticket Alert',
            'new_message' => 'New Message Alert',
            'overdue_ticket' => 'Overdue Ticket Alert',
        ];

        // 2. Reject zero recipients for any configurable scope
        $errors = [];
        foreach (['new_ticket', 'new_message', 'overdue_ticket'] as $scopeKey) {
            if (array_key_exists($scopeKey, $routingPayload)) {
                $recipients = $routingPayload[$scopeKey];
                if (!is_array($recipients) || count($recipients) === 0) {
                    $errors[$scopeKey] = ["At least one recipient is required for {$titles[$scopeKey]}."];
                }
            }
        }

        if (!empty($errors)) {
            return response()->json([
                'message' => 'Validation Error: Invalid recipient routing configuration.',
                'errors' => $errors,
            ], 422);
        }

        try {
            $updated = \App\Services\TicketConfigurationService::updateRoutingConfig($routingPayload, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        // Audit Log entry in ticket-service
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Notification Recipient Routing',
                'target' => 'Recipient Routing Rules',
                'text' => "Updated notification recipient routing for: " . implode(', ', array_keys($updated)),
            ]),
            'created_at' => now(),
        ]);

        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Notification recipient routing updated successfully.',
            'key' => 'routing',
            'value' => $updated,
        ]);
    }

    /**
     * Reset notification recipient routing to factory defaults.
     */
    public function resetNotificationRouting(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $defaults = \App\Services\TicketConfigurationService::resetRoutingConfig($user);

        // Audit Log entry in ticket-service
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_reset',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Notification Recipient Routing',
                'target' => 'Recipient Routing Rules',
                'text' => "Reset notification recipient routing to system defaults.",
            ]),
            'created_at' => now(),
        ]);

        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Notification recipient routing reset to defaults.',
            'key' => 'routing',
            'value' => $defaults,
        ]);
    }

    public function getCompanyInfo(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $info = \App\Services\TicketConfigurationService::getCompanyInfo();
        return response()->json([
            'key' => 'company_info',
            'value' => $info,
        ]);
    }

    public function updateCompanyInfo(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();
        $payload = $request->input('value', $request->all());
        try {
            $updated = \App\Services\TicketConfigurationService::updateCompanyInfo($payload, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        return response()->json([
            'message' => 'Company information updated successfully.',
            'key' => 'company_info',
            'value' => $updated,
        ]);
    }

    public function getSystemStatus(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $status = \App\Services\TicketConfigurationService::getSystemStatus();
        return response()->json([
            'key' => 'system_status',
            'status' => $status,
            'value' => ['status' => $status],
        ]);
    }

    public function updateSystemStatus(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();
        $status = $request->input('status', $request->input('value.status', 'Operational'));
        try {
            $updated = \App\Services\TicketConfigurationService::updateSystemStatus($status, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        return response()->json([
            'message' => "System status updated successfully to '{$updated}'.",
            'key' => 'system_status',
            'status' => $updated,
            'value' => ['status' => $updated],
        ]);
    }

    public function getLogLevel(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $level = \App\Services\TicketConfigurationService::getLogLevel();
        return response()->json([
            'key' => 'log_level',
            'level' => $level,
            'value' => ['level' => $level],
        ]);
    }

    public function updateLogLevel(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();
        $level = $request->input('level', $request->input('value.level', 'Info'));
        try {
            $updated = \App\Services\TicketConfigurationService::updateLogLevel($level, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        return response()->json([
            'message' => "Log level updated successfully to '{$updated}'.",
            'key' => 'log_level',
            'level' => $updated,
            'value' => ['level' => $updated],
        ]);
    }

    /**
     * Retrieve the ticket number format configuration.
     */
    public function getNumberFormatConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $config = \App\Services\TicketConfigurationService::getNumberFormatConfig();

        return response()->json(array_merge([
            'key' => 'number_format',
            'value' => $config,
        ], $config));
    }

    /**
     * Update the ticket number format configuration with strict validation.
     * Rejects configurations missing a sequential component or with invalid structures.
     */
    public function updateNumberFormatConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $payload = $request->input('value', $request->all());

        $validator = \Illuminate\Support\Facades\Validator::make($payload, [
            'prefix' => [
                'required',
                'string',
                'max:10',
                'regex:/^[A-Za-z0-9]{1,10}$/',
            ],
            'includeBranchCode' => 'sometimes|boolean',
            'includeDeptCode' => 'sometimes|boolean',
            'dateSegment' => 'required|string|in:none,YYYY,YYYYMM,YYYYMMDD',
            'digitLength' => [
                'required',
                function ($attribute, $value, $fail) {
                    if ($value === null || $value === '' || !is_numeric($value)) {
                        $fail('A sequential component is strictly required to guarantee unique ticket numbers.');
                        return;
                    }
                    $intVal = (int) $value;
                    if ((string) $intVal !== (string) (int)$value || (float)$value != $intVal) {
                        $fail('Sequential digit length must be a whole integer number.');
                        return;
                    }
                    if ($intVal < 3 || $intVal > 8) {
                        $fail('Sequential digit length must be between 3 and 8 digits.');
                    }
                },
            ],
        ], [
            'prefix.required' => 'A ticket prefix is required.',
            'prefix.regex' => 'Prefix can only contain letters and digits (1 to 10 characters).',
            'prefix.max' => 'Prefix can only contain letters and digits (1 to 10 characters).',
            'dateSegment.required' => 'A valid date segment option must be selected.',
            'dateSegment.in' => 'Date segment must be one of: none, YYYY, YYYYMM, YYYYMMDD.',
            'digitLength.required' => 'A sequential component is strictly required to guarantee unique ticket numbers.',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation Error: Invalid ticket number format configuration.',
                'errors' => $validator->errors(),
            ], 422);
        }

        $validated = $validator->validated();
        $sanitized = [
            'prefix' => strtoupper(trim($validated['prefix'])),
            'includeBranchCode' => (bool) ($validated['includeBranchCode'] ?? false),
            'includeDeptCode' => (bool) ($validated['includeDeptCode'] ?? false),
            'dateSegment' => $validated['dateSegment'],
            'digitLength' => (int) $validated['digitLength'],
        ];

        $previousFormat = \App\Services\TicketConfigurationService::getNumberFormatConfig();

        try {
            $updated = \App\Services\TicketConfigurationService::updateNumberFormatConfig($sanitized, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $adminName = $user ? trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? '')) : 'Super Admin';
        if (empty($adminName)) {
            $adminName = (string) ($user->emp_id ?? $user->id ?? 'Super Admin');
        }

        $auditText = sprintf(
            "Updated ticket number format: prefix '%s', digits %d, date segment '%s'%s%s. Applies only to newly created tickets.",
            $updated['prefix'],
            $updated['digitLength'],
            $updated['dateSegment'],
            !empty($updated['includeBranchCode']) ? ', branch code segment on' : '',
            $updated['includeDeptCode'] ? ', department code segment on' : ''
        );

        // Audit Log entry in ticket-service
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Number Format',
                'target' => 'Format Definition',
                'text' => $auditText,
                'super_admin' => $adminName,
                'previous_format' => $previousFormat,
                'new_format' => $updated,
                'timestamp' => now()->toIso8601String(),
            ]),
            'created_at' => now(),
        ]);

        // Broadcast events
        event(new \App\Events\TicketNumberFormatUpdated(
            $previousFormat,
            $updated,
            now()->toIso8601String()
        ));

        event(new TicketChanged([
            'type' => 'config',
            'section' => 'number_format',
            'data' => $updated,
        ]));

        $this->cacheService->clearTicketCaches();

        return response()->json(array_merge([
            'message' => 'Ticket number format configuration updated successfully.',
            'key' => 'number_format',
            'value' => $updated,
        ], $updated));
    }

    /**
     * Reset the ticket number format configuration to system defaults.
     */
    public function resetNumberFormatConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $previousFormat = \App\Services\TicketConfigurationService::getNumberFormatConfig();

        try {
            $reset = \App\Services\TicketConfigurationService::resetNumberFormatConfig($user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $adminName = $user ? trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? '')) : 'Super Admin';
        if (empty($adminName)) {
            $adminName = (string) ($user->emp_id ?? $user->id ?? 'Super Admin');
        }

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_reset',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Number Format',
                'target' => 'Format Definition',
                'text' => 'Reset ticket number format to default (TKT-0001). Applies only to newly created tickets.',
                'super_admin' => $adminName,
                'previous_format' => $previousFormat,
                'new_format' => $reset,
                'timestamp' => now()->toIso8601String(),
            ]),
            'created_at' => now(),
        ]);

        event(new \App\Events\TicketNumberFormatUpdated(
            $previousFormat,
            $reset,
            now()->toIso8601String()
        ));

        event(new TicketChanged([
            'type' => 'config',
            'section' => 'number_format',
            'data' => $reset,
        ]));

        $this->cacheService->clearTicketCaches();

        return response()->json(array_merge([
            'message' => 'Ticket number format configuration reset to default successfully.',
            'key' => 'number_format',
            'value' => $reset,
        ], $reset));
    }

    /**
     * Retrieve the ticket default values configuration (default status, priority, SLA policy).
     */
    public function getTicketDefaultsConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $config = \App\Services\TicketConfigurationService::getDefaultsConfig();

        $hasPrioritySlaCols = Schema::hasColumn('ticket_priorities', 'response_time_limit')
            && Schema::hasColumn('ticket_priorities', 'resolution_time_limit');
        $priorityCols = ['priority_ID as id', 'priority_name as name', 'color_code as color'];
        if ($hasPrioritySlaCols) {
            $priorityCols[] = 'response_time_limit';
            $priorityCols[] = 'resolution_time_limit';
        }
        $priorities = DB::table('ticket_priorities')
            ->select($priorityCols)
            ->orderBy('priority_ID')
            ->get()
            ->map(function ($p) {
                $defaults = $this->prioritySlaDefaults($p->name, $p->response_time_limit ?? null, $p->resolution_time_limit ?? null);
                $p->response_time_limit = $defaults['response_time_limit'];
                $p->resolution_time_limit = $defaults['resolution_time_limit'];
                return $p;
            })
            ->values();

        $slas = DB::table('slas')
            ->where('is_active', true)
            ->select('sla_ID as id', 'sla_name as name', 'response_time_minutes', 'resolution_time_minutes')
            ->orderBy('sla_ID')
            ->get();

        return response()->json([
            'key' => 'defaults',
            'value' => $config,
            'status' => $config['status'],
            'priority' => $config['priority'],
            'slaPolicy' => $config['slaPolicy'],
            'available_starting_statuses' => ['Open'],
            'available_priorities' => $priorities,
            'available_slas' => $slas,
        ]);
    }

    /**
     * Update the default ticket values with strict validation:
     * - Default status must be a valid starting status per the ticket state machine.
     * - Default priority must be an existing, currently configured priority level.
     * - Role-based access control enforces super admin only.
     * - Dispatches broadcast event and writes audit log.
     * - Changes apply only to new tickets and do not alter existing tickets.
     */
    public function updateTicketDefaultsConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $payload = $request->input('value', $request->all());

        $validator = \Illuminate\Support\Facades\Validator::make($payload, [
            'status' => [
                'required',
                'string',
                'max:64',
                function ($attribute, $value, $fail) {
                    $trimmed = trim((string) $value);
                    $validStartingStatuses = ['Open'];
                    $isValidStarting = false;
                    foreach ($validStartingStatuses as $startStatus) {
                        if (strcasecmp($trimmed, $startStatus) === 0) {
                            $isValidStarting = true;
                            break;
                        }
                    }
                    if (!$isValidStarting) {
                        $fail("The default status must be a valid starting status per the ticket state machine (e.g., 'Open'). Status '{$value}' is not a valid initial state.");
                        return;
                    }
                    $exists = DB::table('ticket_statuses')
                        ->whereRaw('LOWER(status_name) = ?', [strtolower($trimmed)])
                        ->exists();
                    if (!$exists) {
                        $fail("The default status '{$value}' does not exist in the configured ticket statuses.");
                    }
                },
            ],
            'priority' => [
                'required',
                'string',
                'max:64',
                function ($attribute, $value, $fail) {
                    $trimmed = trim((string) $value);
                    $exists = DB::table('ticket_priorities')
                        ->whereRaw('LOWER(priority_name) = ?', [strtolower($trimmed)])
                        ->exists();
                    if (!$exists) {
                        $fail("The default priority must be an existing, currently configured priority level. Priority '{$value}' is not recognized.");
                    }
                },
            ],
            'slaPolicy' => [
                'required',
                'string',
                'max:64',
                function ($attribute, $value, $fail) {
                    $trimmed = trim((string) $value);
                    if (strtolower($trimmed) === 'dynamic') {
                        return;
                    }
                    $exists = DB::table('slas')
                        ->where('is_active', true)
                        ->where(function ($q) use ($trimmed) {
                            $q->where('sla_ID', $trimmed)
                              ->orWhereRaw('LOWER(sla_name) = ?', [strtolower($trimmed)]);
                        })
                        ->exists();
                    if (!$exists) {
                        $fail("The default SLA policy must be either 'dynamic' or an active configured SLA policy.");
                    }
                },
            ],
        ], [
            'status.required' => 'The default status is required.',
            'priority.required' => 'The default priority is required.',
            'slaPolicy.required' => 'The default SLA policy is required.',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation Error: Invalid ticket defaults configuration.',
                'errors' => $validator->errors(),
            ], 422);
        }

        $validated = $validator->validated();

        // Canonical names from DB
        $canonicalStatus = DB::table('ticket_statuses')
            ->whereRaw('LOWER(status_name) = ?', [strtolower(trim($validated['status']))])
            ->value('status_name') ?? trim($validated['status']);

        $canonicalPriority = DB::table('ticket_priorities')
            ->whereRaw('LOWER(priority_name) = ?', [strtolower(trim($validated['priority']))])
            ->value('priority_name') ?? trim($validated['priority']);

        $sanitizedSla = trim($validated['slaPolicy']);
        if (strtolower($sanitizedSla) === 'dynamic') {
            $sanitizedSla = 'dynamic';
        }

        $sanitized = [
            'status' => $canonicalStatus,
            'priority' => $canonicalPriority,
            'slaPolicy' => $sanitizedSla,
        ];

        $previousDefaults = \App\Services\TicketConfigurationService::getDefaultsConfig();

        try {
            $updated = \App\Services\TicketConfigurationService::updateDefaultsConfig($sanitized, $user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $adminName = $user ? trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? '')) : 'Super Admin';
        if (empty($adminName)) {
            $adminName = (string) ($user->emp_id ?? $user->id ?? 'Super Admin');
        }

        $auditText = sprintf(
            "Updated ticket defaults: status '%s', priority '%s', SLA policy '%s'. Applies only to newly created tickets.",
            $updated['status'],
            $updated['priority'],
            $updated['slaPolicy']
        );

        // Audit Log entry in ticket-service
        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Defaults Configuration',
                'target' => 'Default Starting Values',
                'text' => $auditText,
                'super_admin' => $adminName,
                'previous_defaults' => $previousDefaults,
                'new_defaults' => $updated,
                'timestamp' => now()->toIso8601String(),
            ]),
            'created_at' => now(),
        ]);

        // Broadcast events
        event(new \App\Events\TicketDefaultsUpdated(
            $previousDefaults,
            $updated,
            (int) ($user->emp_id ?? $user->id ?? 1),
            now()->toIso8601String()
        ));

        event(new TicketChanged([
            'type' => 'config',
            'section' => 'defaults',
            'data' => $updated,
        ]));

        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Ticket defaults configuration updated successfully.',
            'key' => 'defaults',
            'value' => $updated,
            'status' => $updated['status'],
            'priority' => $updated['priority'],
            'slaPolicy' => $updated['slaPolicy'],
        ]);
    }

    /**
     * Reset the ticket defaults configuration to system baseline.
     */
    public function resetTicketDefaultsConfig(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $previousDefaults = \App\Services\TicketConfigurationService::getDefaultsConfig();

        try {
            $reset = \App\Services\TicketConfigurationService::resetDefaultsConfig($user);
        } catch (\Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $adminName = $user ? trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? '')) : 'Super Admin';
        if (empty($adminName)) {
            $adminName = (string) ($user->emp_id ?? $user->id ?? 'Super Admin');
        }

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_reset',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Defaults Configuration',
                'target' => 'Default Starting Values',
                'text' => 'Reset ticket defaults to system baseline (Open status, Low priority, Standard SLA policy). Applies only to newly created tickets.',
                'super_admin' => $adminName,
                'previous_defaults' => $previousDefaults,
                'new_defaults' => $reset,
                'timestamp' => now()->toIso8601String(),
            ]),
            'created_at' => now(),
        ]);

        event(new \App\Events\TicketDefaultsUpdated(
            $previousDefaults,
            $reset,
            (int) ($user->emp_id ?? $user->id ?? 1),
            now()->toIso8601String()
        ));

        event(new TicketChanged([
            'type' => 'config',
            'section' => 'defaults',
            'data' => $reset,
        ]));

        $this->cacheService->clearTicketCaches();

        return response()->json([
            'message' => 'Ticket defaults configuration reset to system baseline successfully.',
            'key' => 'defaults',
            'value' => $reset,
            'status' => $reset['status'],
            'priority' => $reset['priority'],
            'slaPolicy' => $reset['slaPolicy'],
        ]);
    }

    /**
     * Retrieve the ticket state transition rules configuration.
     */
    public function getTransitionRules(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }

        $rules = \App\Services\TicketConfigurationService::getTransitionsConfig();

        return response()->json([
            'key' => 'transitions',
            'value' => $rules,
            'transitions' => $rules,
        ]);
    }

    /**
     * Update the ticket state transition rules configuration.
     */
    public function updateTransitionRules(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        $payload = $request->input('transitions', $request->input('value', $request->all()));
        if (!is_array($payload) || empty($payload)) {
            return response()->json(['message' => 'The transitions payload must be a non-empty array.'], 422);
        }

        try {
            $updated = \App\Services\TicketConfigurationService::updateTransitionsConfig($payload, $user);
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'Failed to persist transition rules to configuration service.'], 500);
        }

        $adminName = $user ? trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? '')) : 'SuperAdmin';
        if (empty($adminName) && $user) {
            $adminName = $user->email ?? 'SuperAdmin';
        }

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_update',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Lifecycle State Machine',
                'target' => 'Transition Rules',
                'text' => 'Updated permitted status transitions and state machine guardrails.',
                'super_admin' => $adminName,
                'timestamp' => now()->toIso8601String(),
            ]),
            'created_at' => now(),
        ]);

        return response()->json([
            'message' => 'Transition rules updated successfully.',
            'key' => 'transitions',
            'value' => $updated,
            'transitions' => $updated,
        ]);
    }

    /**
     * Reset ticket state transition rules configuration to system defaults.
     */
    public function resetTransitionRules(Request $request)
    {
        if ($err = $this->checkSuperAdmin($request)) {
            return $err;
        }
        $user = $request->user();

        try {
            $reset = \App\Services\TicketConfigurationService::resetTransitionsConfig($user);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'Failed to reset transition rules.'], 500);
        }

        $adminName = $user ? trim(($user->first_name ?? '') . ' ' . ($user->last_name ?? '')) : 'SuperAdmin';
        if (empty($adminName) && $user) {
            $adminName = $user->email ?? 'SuperAdmin';
        }

        DB::table('ticket_audit_logs')->insert([
            'ticket_ID' => null,
            'action_type' => 'config_reset',
            'action_by_ID' => $user->emp_id ?? $user->id ?? 1,
            'actor_type' => 'superadmin',
            'details' => json_encode([
                'module' => 'Ticket Lifecycle State Machine',
                'target' => 'Transition Rules',
                'text' => 'Reset transition rules to system defaults.',
                'super_admin' => $adminName,
                'timestamp' => now()->toIso8601String(),
            ]),
            'created_at' => now(),
        ]);

        return response()->json([
            'message' => 'Transition rules reset to defaults successfully.',
            'key' => 'transitions',
            'value' => $reset,
            'transitions' => $reset,
        ]);
    }
}
