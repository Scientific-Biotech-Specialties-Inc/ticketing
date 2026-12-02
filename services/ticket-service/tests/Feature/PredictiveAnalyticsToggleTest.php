<?php

namespace Tests\Feature;

use App\Models\Employee;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class PredictiveAnalyticsToggleTest extends TestCase
{
    use DatabaseTransactions;

    protected Employee $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'mysql']);
        config(['database.connections.mysql.database' => 'ticketing_system_test']);
        DB::purge('mysql');
        DB::reconnect('mysql');

        Cache::flush();

        DB::table('branches')->updateOrInsert(
            ['id' => 901],
            [
                'slug' => 'alpha',
                'name' => 'Alpha Branch',
                'code' => 'ALP',
                'is_active' => 1,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );

        DB::table('employees')->where('email', 'predictive.toggle.super@example.com')->delete();
        $this->superAdmin = Employee::create([
            'emp_id' => 88901,
            'first_name' => 'Predictive',
            'last_name' => 'Super',
            'email' => 'predictive.toggle.super@example.com',
            'role' => 'superadmin',
            'department' => 'IT',
            'branch' => 'alpha',
            'branch_id' => 901,
            'is_active' => 1,
            'password_hash' => bcrypt('password'),
        ]);
    }

    public function test_predictive_risk_report_and_export_are_blocked_when_disabled_while_other_reports_work(): void
    {
        Http::fake([
            '*/api/ticket-configurations/predictive-analytics' => Http::response([
                'key' => 'predictive_analytics',
                'enabled' => false,
                'value' => ['enabled' => false],
            ], 200),
            '*' => Http::response([], 200),
        ]);

        $this->actingAs($this->superAdmin)
            ->getJson('/api/admin/reports?report_type=predictive_risk&branch_id=901')
            ->assertStatus(403)
            ->assertJson([
                'status' => 'disabled',
                'code' => 'predictive_analytics_disabled',
            ]);

        $this->actingAs($this->superAdmin)
            ->postJson('/api/admin/reports/export', [
                'report_type' => 'predictive_risk',
                'format' => 'csv',
                'filters' => ['branch_id' => 901],
            ])
            ->assertStatus(403)
            ->assertJson([
                'status' => 'disabled',
                'code' => 'predictive_analytics_disabled',
            ]);

        $this->actingAs($this->superAdmin)
            ->getJson('/api/admin/reports?report_type=ticket_volume&branch_id=901')
            ->assertOk()
            ->assertJsonPath('report_type', 'ticket_volume');
    }
}
