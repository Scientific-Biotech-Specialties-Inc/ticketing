<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('tickets')) {
            return;
        }

        $existing = $this->existingIndexes('tickets');
        Schema::table('tickets', function (Blueprint $table) use ($existing) {
            if (!in_array('idx_tickets_updated_id', $existing, true)) {
                $table->index(['updated_at', 'ticket_ID'], 'idx_tickets_updated_id');
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('tickets')) {
            return;
        }

        $existing = $this->existingIndexes('tickets');
        Schema::table('tickets', function (Blueprint $table) use ($existing) {
            if (in_array('idx_tickets_updated_id', $existing, true)) {
                $table->dropIndex('idx_tickets_updated_id');
            }
        });
    }

    /** @return string[] */
    private function existingIndexes(string $table): array
    {
        try {
            return array_map(fn (array $index) => $index['name'], Schema::getIndexes($table));
        } catch (\Throwable $e) {
            return [];
        }
    }
};
