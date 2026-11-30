<?php

use App\Services\DepartmentCodeGenerator;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Every department switched on in Ticketing Access needs an active row in `departments`: that row
 * holds its ticket number code and is what Customer Service routes tickets to. Saving the switch
 * now creates the row, so this backfills departments that were switched on before that.
 *
 * Rows are matched by name, case and space insensitive. Existing rows are left untouched.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('ticketing_handler_departments') || !Schema::hasTable('departments')) {
            return;
        }

        $existing = DB::table('departments')
            ->pluck('name')
            ->map(fn ($name) => strtolower(trim((string) $name)))
            ->all();

        $codes = app(DepartmentCodeGenerator::class);
        $now = now();

        $enabled = DB::table('ticketing_handler_departments')
            ->where('is_enabled', true)
            ->pluck('department_name');

        foreach ($enabled as $name) {
            $key = strtolower(trim((string) $name));
            if ($key === '' || in_array($key, $existing, true)) {
                continue;
            }

            DB::table('departments')->insert([
                'name' => trim((string) $name),
                'code' => $codes->suggest((string) $name),
                'is_active' => true,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
            $existing[] = $key;
        }
    }

    public function down(): void
    {
        // Backfilled rows may already be referenced by tickets and ticket numbers, so they stay.
    }
};
