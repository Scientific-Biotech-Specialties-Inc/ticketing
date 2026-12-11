<?php

namespace App\Console\Commands;

use App\Services\TicketConfigurationService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

class AutoCloseInternalTickets extends Command
{
    protected $signature = 'tickets:auto-close-internal';
    // The command name predates customer tickets being included; it is kept so schedules keep working.
    protected $description = 'Auto-close internal and customer tickets that have stayed Resolved beyond the configured auto-close window';

    public function handle()
    {
        $windowConfig = TicketConfigurationService::getWindowConfig();

        if (!($windowConfig['autoCloseEnabled'] ?? true)) {
            $this->info('Auto-close is disabled by administrative operational policy. No tickets closed.');
            return;
        }

        $autoCloseDays = (int) ($windowConfig['autoCloseWindowDays'] ?? 2);
        $autoCloseHours = $autoCloseDays * 24;
        $cutoff = now()->subHours($autoCloseHours);

        $tickets = DB::table('tickets')
            ->where('ticket_status_ID', 3)
            ->where('resolved_at', '<=', $cutoff)
            ->get();

        $count = 0;
        foreach ($tickets as $ticket) {
            DB::transaction(function () use ($ticket, &$count, $autoCloseDays, $autoCloseHours) {
                $now = now();
                // Only close it if it is still Resolved: it may have been reopened since the read above.
                $affected = DB::table('tickets')
                    ->where('ticket_ID', $ticket->ticket_ID)
                    ->where('ticket_status_ID', 3)
                    ->update([
                        'ticket_status_ID' => 4,
                        'closed_at' => $now,
                        'updated_at' => $now,
                    ]);

                if ($affected === 0) {
                    return;
                }

                // Spec 0039 (AC-3): Closed ends any holding period still open.
                app(\App\Services\AssignmentPeriodRecorder::class)->releaseForStatus((int) $ticket->ticket_ID, 4, $now);

                DB::table('ticket_audit_logs')->insert([
                    'ticket_ID' => $ticket->ticket_ID,
                    'action_type' => 'status_change',
                    'action_by_ID' => 1,
                    'actor_type' => 'system',
                    'details' => json_encode([
                        'status' => 'Closed',
                        'remarks' => "Auto-closed after {$autoCloseDays} day(s) ({$autoCloseHours} hours) of inactivity following resolution.",
                    ]),
                    'created_at' => $now,
                ]);
                $count++;
            });
        }

        if ($count > 0) {
            // Dashboards and lists cache ticket counts, so a closed ticket would keep showing as Resolved.
            try {
                $cache = app(\App\Services\TicketCacheService::class);
                foreach ($tickets as $ticket) {
                    $cache->clearTicketCaches((int) $ticket->ticket_ID);
                }
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Auto-close cache invalidation failed: ' . $e->getMessage());
            }
        }

        $this->info("Auto-closed {$count} ticket(s) resolved more than {$autoCloseDays} day(s) ago.");
    }
}
