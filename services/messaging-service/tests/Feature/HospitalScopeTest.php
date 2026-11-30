<?php

namespace Tests\Feature;

use App\Services\HospitalScope;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Hospital scope for chat: siblings share access, inactive accounts get no messages, answers are
 * cached for 60 seconds, and a customer-service outage scopes the caller to themself uncached.
 */
class HospitalScopeTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        config([
            'cache.default' => 'array',
            'services.customer.url' => 'http://customer-service.test',
            'services.internal.secret' => 'test-secret',
        ]);
        Cache::flush();
    }

    private function fakeHospital(): void
    {
        Http::fake(['customer-service.test/api/internal/customers/*/hospital' => Http::response([
            'organization_id' => 7,
            'organization_name' => "St. Luke's",
            'members' => [
                ['client_id' => 11, 'email' => 'one@stlukes.test', 'status' => true],
                ['client_id' => 12, 'email' => 'two@stlukes.test', 'status' => true],
                ['client_id' => 13, 'email' => 'gone@stlukes.test', 'status' => false],
            ],
        ], 200)]);
    }

    public function test_siblings_share_access_and_inactive_accounts_are_not_active(): void
    {
        $this->fakeHospital();
        $scope = new HospitalScope();

        $this->assertTrue($scope->sharesHospital(12, 11));
        $this->assertTrue($scope->sharesHospital(12, 13), 'an inactive colleague still counts for visibility');
        $this->assertFalse($scope->sharesHospital(12, 99));
        $this->assertSame([11, 12], $scope->activeMemberIds(12));

        Http::assertSent(fn ($r) => $r->hasHeader('X-Internal-Secret', 'test-secret'));
    }

    public function test_the_answer_is_cached(): void
    {
        $this->fakeHospital();

        (new HospitalScope())->memberIds(11);
        (new HospitalScope())->memberIds(11);

        Http::assertSentCount(1);
        $this->assertNotNull(Cache::get(HospitalScope::CACHE_PREFIX . '11'));
    }

    public function test_customer_service_down_scopes_to_self_and_is_not_cached(): void
    {
        Http::fake(['customer-service.test/*' => Http::response(['message' => 'down'], 503)]);
        $scope = new HospitalScope();

        $this->assertSame([12], $scope->memberIds(12));
        $this->assertFalse($scope->sharesHospital(12, 11));
        $this->assertNull(Cache::get(HospitalScope::CACHE_PREFIX . '12'));
    }
}
