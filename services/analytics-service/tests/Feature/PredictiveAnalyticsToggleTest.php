<?php

namespace Tests\Feature;

use App\Models\ForecastJobRun;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Tests\Concerns\ComparesParityGolden;
use Tests\RefreshReportingDatabase;
use Tests\TestCase;

/**
 * Predictive analytics toggle enforcement across analytics-service endpoints, ETL sync, and scheduler command.
 */
class PredictiveAnalyticsToggleTest extends TestCase
{
    use RefreshReportingDatabase;
    use ComparesParityGolden;

    protected function setUp(): void
    {
        parent::setUp();
        $this->loadParityFixture();
        Cache::flush();
    }

    private function fakeConfig(bool $enabled): void
    {
        Http::fake([
            '*/api/ticket-configurations/predictive-analytics' => Http::response([
                'key' => 'predictive_analytics',
                'enabled' => $enabled,
                'value' => ['enabled' => $enabled],
            ], 200),
        ]);
    }

    public function test_predictive_endpoints_and_etl_sync_return_403_when_disabled(): void
    {
        $this->fakeConfig(false);
        $runsBefore = ForecastJobRun::count();

        $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/insights/predictive?branch_id=all&horizon_days=7')
            ->assertStatus(403)
            ->assertJson([
                'status' => 'disabled',
                'code' => 'predictive_analytics_disabled',
            ]);

        $this->actingAs($this->parityActor('admin'))
            ->getJson('/api/predictive-metrics')
            ->assertStatus(403)
            ->assertJson([
                'status' => 'disabled',
                'code' => 'predictive_analytics_disabled',
            ]);

        $this->actingAs($this->parityActor('superadmin'))
            ->postJson('/api/etl/sync', ['full_sync' => true])
            ->assertStatus(403)
            ->assertJson([
                'status' => 'disabled',
                'code' => 'predictive_analytics_disabled',
            ]);

        $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/etl/status')
            ->assertOk()
            ->assertJsonPath('predictive_enabled', false);

        $this->assertSame($runsBefore, ForecastJobRun::count());
    }

    public function test_forecast_command_skips_cleanly_when_disabled(): void
    {
        $this->fakeConfig(false);
        $runsBefore = ForecastJobRun::count();

        $this->artisan('tickets:calculate-forecasts', ['--horizon' => 7])
            ->expectsOutputToContain('disabled')
            ->assertExitCode(0);

        $this->assertSame($runsBefore, ForecastJobRun::count());
    }
}
