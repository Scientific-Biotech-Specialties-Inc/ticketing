<?php

namespace Tests\Feature;

use App\Models\ForecastJobRun;
use App\Services\ReportCacheService;
use Tests\Concerns\ComparesParityGolden;
use Tests\RefreshReportingDatabase;
use Tests\TestCase;
use Ticketing\Auth\Dto\AuthenticatedUserDto;

/**
 * POST /etl/sync: the branch rules, messages and response shape of ticket-service's
 * old etl/trigger, with a 7 day horizon, clearing only analytics' report caches.
 */
class EtlSyncTest extends TestCase
{
    use RefreshReportingDatabase;
    use ComparesParityGolden;

    protected function setUp(): void
    {
        parent::setUp();
        $this->loadParityFixture();
    }

    private function staff(string $role, int $branchId = 1): AuthenticatedUserDto
    {
        return new AuthenticatedUserDto(['emp_id' => 7000, 'role' => $role, 'branch' => 'Main Branch', 'branch_id' => $branchId]);
    }

    /** Branch ids of the job runs a sync logged (the seed's own runs are ids 1 and 2). */
    private function syncedBranches(): array
    {
        $ids = ForecastJobRun::where('id', '>', 2)->pluck('branch_id')->map(fn ($id) => (int) $id)->sort()->values()->all();

        return $ids;
    }

    public function test_superadmin_recalculates_every_branch_for_full_sync_empty_or_all(): void
    {
        foreach ([['full_sync' => true, 'branch_id' => 2], [], ['branch_id' => 'all']] as $payload) {
            ForecastJobRun::where('id', '>', 2)->delete();

            $response = $this->actingAs($this->parityActor('superadmin'))
                ->postJson('/api/etl/sync', $payload)
                ->assertOk()
                ->assertJson(['status' => 'success', 'message' => 'ETL synchronization completed successfully.']);

            $this->assertSame(['status', 'message', 'records_processed', 'duration_ms', 'timestamp'], array_keys($response->json()));
            $this->assertSame([1, 2], $this->syncedBranches(), 'payload ' . json_encode($payload));
        }
    }

    public function test_superadmin_naming_one_branch_recalculates_only_that_branch(): void
    {
        $this->actingAs($this->parityActor('superadmin'))->postJson('/api/etl/sync', ['branch_id' => 2])->assertOk();

        $this->assertSame([2], $this->syncedBranches());
    }

    public function test_admin_recalculates_only_their_own_branch(): void
    {
        foreach ([[], ['branch_id' => 1], ['branch_id' => 'current'], ['branch_id' => 'assigned'], ['full_sync' => true]] as $payload) {
            ForecastJobRun::where('id', '>', 2)->delete();

            $this->actingAs($this->parityActor('admin'))->postJson('/api/etl/sync', $payload)->assertOk();

            $this->assertSame([1], $this->syncedBranches(), 'payload ' . json_encode($payload));
        }
    }

    public function test_records_processed_sums_the_branch_results_with_a_seven_day_horizon(): void
    {
        $response = $this->actingAs($this->parityActor('superadmin'))->postJson('/api/etl/sync', ['full_sync' => true])->assertOk();

        $this->assertSame((int) ForecastJobRun::where('id', '>', 2)->where('status', 'success')->sum('records_processed'), $response->json('records_processed'));
        $this->assertSame(7, \App\Models\BranchTicketForecast::where('branch_id', 2)->where('forecast_date', '>=', '2026-11-20')->count());
    }

    public function test_access_rules_and_messages_match_the_old_trigger(): void
    {
        $this->postJson('/api/etl/sync')->assertStatus(401);

        $this->actingAs($this->parityActor('admin'))
            ->postJson('/api/etl/sync', ['branch_id' => 2])
            ->assertStatus(403)
            ->assertExactJson(['message' => 'Access denied: You are restricted to your assigned branch scope.']);

        foreach (['employee', 'manager', 'branch admin', 'itadmin', 'customer'] as $role) {
            $this->actingAs($this->staff($role))
                ->postJson('/api/etl/sync')
                ->assertStatus(403)
                ->assertExactJson(['message' => 'Access denied: Admin or SuperAdmin role required.']);
        }

        $this->assertSame([], $this->syncedBranches(), 'a refused sync calculates nothing');
    }

    private function logRun(string $status, \Carbon\Carbon $completedAt, ?string $error = null): void
    {
        ForecastJobRun::create([
            'job_name' => 'tickets:calculate-forecasts',
            'branch_id' => 1,
            'status' => $status,
            'records_processed' => 10,
            'duration_ms' => 5,
            'error_message' => $error,
            'completed_at' => $completedAt,
        ]);
    }

    public function test_status_is_healthy_after_a_recent_good_run(): void
    {
        ForecastJobRun::query()->delete();
        $this->logRun('success', now()->subHours(3));

        $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/etl/status')
            ->assertOk()
            ->assertJson(['state' => 'healthy', 'last_error' => null, 'expected_interval_hours' => 24])
            ->assertJsonPath('last_synced_at', fn ($v) => is_string($v) && $v !== '');
    }

    public function test_status_is_stale_when_the_last_good_run_is_older_than_the_interval_or_missing(): void
    {
        ForecastJobRun::query()->delete();
        $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/etl/status')
            ->assertOk()
            ->assertJson(['state' => 'stale', 'last_synced_at' => null]);

        $this->logRun('success', now()->subHours(30));
        $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/etl/status')
            ->assertJson(['state' => 'stale']);
    }

    public function test_status_is_failed_when_the_newest_run_failed_and_keeps_the_last_good_time(): void
    {
        ForecastJobRun::query()->delete();
        $this->logRun('success', now()->subHours(5));
        $this->logRun('failed', now()->subHour(), 'Connection refused');

        $response = $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/etl/status')
            ->assertOk()
            ->assertJson(['state' => 'failed', 'last_error' => 'Connection refused']);
        $this->assertNotNull($response->json('last_synced_at'));

        // A good run after the failure clears it.
        $this->logRun('success', now());
        $this->actingAs($this->parityActor('superadmin'))
            ->getJson('/api/etl/status')
            ->assertJson(['state' => 'healthy', 'last_error' => null]);
    }

    public function test_status_access_rules_match_the_sync(): void
    {
        $this->getJson('/api/etl/status')->assertStatus(401);

        $this->actingAs($this->staff('employee'))
            ->getJson('/api/etl/status')
            ->assertStatus(403);
    }

    public function test_sync_clears_the_analytics_report_caches(): void
    {
        $this->mock(ReportCacheService::class)->shouldReceive('clearReportCaches')->once();

        $this->actingAs($this->parityActor('admin'))->postJson('/api/etl/sync')->assertOk();
    }
}
