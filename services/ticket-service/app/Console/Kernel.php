<?php

namespace App\Console;

use App\Models\AuditRetentionSetting;
use Cron\CronExpression;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Foundation\Console\Kernel as ConsoleKernel;
use Illuminate\Support\Facades\Schema;
use Throwable;

class Kernel extends ConsoleKernel
{
    /**
     * Define the application's command schedule.
     */
    protected function schedule(Schedule $schedule): void
    {
        // onOneServer: the service can run as several replicas, each with its own scheduler.
        $schedule->command('tickets:auto-close-internal')->everyFiveMinutes()->onOneServer();
        $schedule->command('tickets:check-sla-alerts')->everyMinute()->onOneServer();
        // Pauses SLA clocks while the system is Under Maintenance and resumes them afterwards.
        $schedule->command('tickets:sync-maintenance-sla')->everyMinute()->withoutOverlapping()->onOneServer();
        // Spec 0031 AC-13: the only employee directory sync; request paths never call the auth module for it.
        // A deploy can kill a run before it releases its lock. The default lock lasts 24 hours, which stopped
        // the sync for a day, so it expires after 5 minutes. The explicit name also leaves old locks behind.
        $schedule->command('employees:sync-directory')->everyMinute()
            ->createMutexNameUsing('employee-directory-sync')->withoutOverlapping(5)->onOneServer();
        // tickets:calculate-forecasts moved to analytics-service (spec 0050 slice 1), run by analytics-scheduler.
        // Spec 3.1: CMS equipment pull. Incremental (updated_since) every 15 minutes, a full read nightly
        // to retire machines the CMS no longer lists. A dead CMS tunnel only records a warning.
        $schedule->command('cms:sync')->everyFifteenMinutes()->withoutOverlapping()->onOneServer()->runInBackground();
        $schedule->command('cms:sync', ['--full'])->dailyAt('03:00')->withoutOverlapping()->onOneServer()->runInBackground();

        $purgeCron = '0 2 * * *';
        try {
            if (Schema::hasTable('audit_retention_settings')) {
                $configuredCron = trim((string) AuditRetentionSetting::query()->value('purge_schedule'));
                if ($configuredCron !== '' && CronExpression::isValidExpression($configuredCron)) {
                    $purgeCron = $configuredCron;
                }
            }
        } catch (Throwable $e) {
            $purgeCron = '0 2 * * *';
        }

        $schedule->command('tickets:purge-expired-audit-logs')->cron($purgeCron)->onOneServer();

        // notifications:purge moved to notification-service, which owns the notifications table.
    }

    /**
     * Register the commands for the application.
     */
    protected function commands(): void
    {
        $this->load(__DIR__.'/Commands');

        require base_path('routes/console.php');
    }
}
