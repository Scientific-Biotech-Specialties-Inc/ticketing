<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    private const DEFAULT_LIMITS = [
        'critical' => ['response_time_limit' => 15, 'resolution_time_limit' => 240],
        'high' => ['response_time_limit' => 30, 'resolution_time_limit' => 480],
        'medium' => ['response_time_limit' => 120, 'resolution_time_limit' => 1440],
        'low' => ['response_time_limit' => 240, 'resolution_time_limit' => 4320],
    ];

    public function up(): void
    {
        if (!Schema::hasTable('ticket_priorities')) {
            return;
        }

        Schema::table('ticket_priorities', function (Blueprint $table) {
            if (!Schema::hasColumn('ticket_priorities', 'response_time_limit')) {
                $table->unsignedInteger('response_time_limit')->nullable()->after('color_code');
            }
            if (!Schema::hasColumn('ticket_priorities', 'resolution_time_limit')) {
                $table->unsignedInteger('resolution_time_limit')->nullable()->after('response_time_limit');
            }
        });

        $rows = DB::table('ticket_priorities')->get(['priority_ID', 'priority_name', 'response_time_limit', 'resolution_time_limit']);
        foreach ($rows as $row) {
            $key = strtolower(trim((string) $row->priority_name));
            $defaults = self::DEFAULT_LIMITS[$key] ?? ['response_time_limit' => 60, 'resolution_time_limit' => 1440];
            $update = [];

            if ($row->response_time_limit === null) {
                $update['response_time_limit'] = $defaults['response_time_limit'];
            }
            if ($row->resolution_time_limit === null) {
                $update['resolution_time_limit'] = $defaults['resolution_time_limit'];
            }

            if (!empty($update)) {
                DB::table('ticket_priorities')
                    ->where('priority_ID', $row->priority_ID)
                    ->update($update);
            }
        }
    }

    public function down(): void
    {
        if (!Schema::hasTable('ticket_priorities')) {
            return;
        }

        Schema::table('ticket_priorities', function (Blueprint $table) {
            if (Schema::hasColumn('ticket_priorities', 'resolution_time_limit')) {
                $table->dropColumn('resolution_time_limit');
            }
            if (Schema::hasColumn('ticket_priorities', 'response_time_limit')) {
                $table->dropColumn('response_time_limit');
            }
        });
    }
};
