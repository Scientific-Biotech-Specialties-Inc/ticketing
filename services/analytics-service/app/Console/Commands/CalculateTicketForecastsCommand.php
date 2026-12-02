<?php

namespace App\Console\Commands;

use App\Services\PredictiveConfigService;
use App\Services\TicketForecastService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

class CalculateTicketForecastsCommand extends Command
{
    /**
     * The name and signature of the console command.
     *
     * @var string
     */
    protected $signature = 'tickets:calculate-forecasts {--horizon=7 : Number of future days to project}';

    /**
     * The console command description.
     *
     * @var string
     */
    protected $description = 'Precompute daily ticket volume forecasts and recurring issue trends per branch';

    /**
     * Execute the console command.
     */
    public function handle(TicketForecastService $forecastService, PredictiveConfigService $predictiveConfig): int
    {
        if (!$predictiveConfig->isEnabled()) {
            $message = 'Predictive analytics is disabled by configuration; skipping forecast calculation.';
            Log::info($message);
            $this->info($message);
            return Command::SUCCESS;
        }

        $horizon = (int) $this->option('horizon');
        $this->info("Calculating ticket volume forecasts (horizon: {$horizon} days)...");

        try {
            $results = $forecastService->calculateAndPersistAllBranches($horizon);
            $this->info("Forecast calculation completed successfully for " . count($results) . " branch(es).");
            return Command::SUCCESS;
        } catch (\Throwable $e) {
            $this->error("Forecast calculation failed: " . $e->getMessage());
            return Command::FAILURE;
        }
    }
}

