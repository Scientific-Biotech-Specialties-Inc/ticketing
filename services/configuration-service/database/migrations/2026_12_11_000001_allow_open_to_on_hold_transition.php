<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Allows Customer Service to place an Open ticket On Hold in the stored transition matrix
 * when the matrix was already persisted before this rule was added. Superadmins can still
 * uncheck Open -> On Hold/Pending in Ticket Configuration afterwards.
 */
return new class extends Migration
{
    public function up(): void
    {
        $row = DB::table('ticket_configurations')->where('key', 'transitions')->first();
        if (!$row) {
            return;
        }

        $rules = json_decode((string) $row->value, true);
        if (!is_array($rules) || empty($rules) || !isset($rules['Open'])) {
            return;
        }

        if (($rules['Open']['type'] ?? 'editable') !== 'editable') {
            return;
        }

        $allowed = (array) ($rules['Open']['allowed'] ?? []);
        if (!in_array('On Hold/Pending', $allowed, true)) {
            $allowed[] = 'On Hold/Pending';
            $rules['Open']['allowed'] = array_values($allowed);

            DB::table('ticket_configurations')->where('key', 'transitions')->update([
                'value' => json_encode($rules),
                'updated_at' => now(),
            ]);
        }

        try {
            Cache::forget('ticket_configuration:transitions');
            Cache::forget('ticket:config:transitions');
        } catch (\Throwable $e) {
            // Cache is best effort; services re-read within 5 minutes.
        }
    }

    public function down(): void
    {
        // Data merge only; prior configuration choice is preserved on rollback.
    }
};
