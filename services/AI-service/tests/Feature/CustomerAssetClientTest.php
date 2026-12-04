<?php

namespace Tests\Feature;

use App\Services\CustomerAssetClient;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class CustomerAssetClientTest extends TestCase
{
    /** @dataProvider ticketServiceUrls */
    public function test_calls_the_api_route_however_the_ticket_service_url_is_written(string $url): void
    {
        Cache::flush();
        config(['services.ticket_service.url' => $url]);
        Http::fake([
            'http://ticket-service/api/internal/customers/6/assets' => Http::response(['data' => [['machine_ID' => 24, 'name' => 'Analyzer']]]),
            '*' => Http::response(['message' => 'Not found'], 404),
        ]);

        $this->assertSame([['machine_ID' => 24, 'name' => 'Analyzer']], app(CustomerAssetClient::class)->forCustomer(6));
    }

    public static function ticketServiceUrls(): array
    {
        return [['http://ticket-service'], ['http://ticket-service/'], ['http://ticket-service/api'], ['http://ticket-service/api/']];
    }
}
