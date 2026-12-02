<?php

namespace Tests\Feature;

use App\Mail\CustomerProvisionedMail;
use App\Models\Client;
use App\Models\ClientCredential;
use App\Services\AuthService;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\Concerns\CreatesCustomerTables;
use Tests\TestCase;

/**
 * The welcome email for a new customer account: SBSI layout, plain wording, and a temporary
 * password that stops working after ten minutes.
 */
class WelcomeEmailTemporaryPasswordTest extends TestCase
{
    use CreatesCustomerTables;

    private const SECRET = 'test-internal-secret-welcome';

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
        Mail::fake();
        $this->createCustomerTables();
        config(['services.internal.secret' => self::SECRET]);
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function provision(array $payload): \Illuminate\Testing\TestResponse
    {
        return $this->postJson('/api/customers/provision', $payload, ['X-Internal-Secret' => self::SECRET]);
    }

    private function credentialFor(string $email): ClientCredential
    {
        return ClientCredential::where('client_id', Client::where('email', $email)->value('id'))->firstOrFail();
    }

    public function test_an_account_with_a_welcome_email_gets_a_ten_minute_temporary_password(): void
    {
        $mailer = \Mockery::mock(ConfigServiceMailer::class);
        $mailer->shouldReceive('send')->once();
        $this->app->instance(ConfigServiceMailer::class, $mailer);

        Carbon::setTestNow('2026-12-01 09:00:00');
        $this->provision(['client_name' => 'Welcome Clinic', 'email' => 'welcome@clinic.test'])
            ->assertStatus(201)
            ->assertJsonPath('message', 'Customer account created successfully.');

        $this->assertSame('2026-12-01 09:10:00', $this->credentialFor('welcome@clinic.test')->temporary_password_expires_at->format('Y-m-d H:i:s'));
    }

    public function test_an_account_created_without_an_email_has_no_time_limit(): void
    {
        $this->provision(['client_name' => 'Silent Clinic', 'email' => 'silent@clinic.test', 'send_welcome_email' => false])
            ->assertStatus(201);

        $this->assertNull($this->credentialFor('silent@clinic.test')->temporary_password_expires_at);
    }

    public function test_the_temporary_password_is_refused_once_it_has_expired(): void
    {
        $client = Client::create(['client_name' => 'Late Clinic', 'email' => 'late@clinic.test', 'address' => '', 'contact_number' => '', 'status' => true]);
        ClientCredential::create([
            'client_id' => $client->id,
            'password_hash' => Hash::make('Temp-Pass-123'),
            'failed_login_count' => 0,
            'password_change_at' => null,
            'temporary_password_expires_at' => now()->subMinute(),
        ]);

        $result = app(AuthService::class)->login('late@clinic.test', 'Temp-Pass-123');

        $this->assertFalse($result['success']);
        $this->assertSame('temporary_password_expired', $result['code']);
        $this->assertStringContainsString('Forgot Password', $result['message']);
        $this->assertNull($result['token']);
    }

    public function test_the_limit_only_applies_while_the_temporary_password_is_still_in_use(): void
    {
        $credential = new ClientCredential([
            'password_change_at' => null,
            'temporary_password_expires_at' => now()->addMinutes(5),
        ]);
        $this->assertFalse($credential->temporaryPasswordExpired(), 'still inside the window');

        $credential->temporary_password_expires_at = now()->subMinute();
        $this->assertTrue($credential->temporaryPasswordExpired(), 'window has passed');

        $credential->password_change_at = now();
        $this->assertFalse($credential->temporaryPasswordExpired(), 'the customer has set their own password');

        $legacy = new ClientCredential(['password_change_at' => null, 'temporary_password_expires_at' => null]);
        $this->assertFalse($legacy->temporaryPasswordExpired(), 'accounts made before the limit keep working');
    }

    public function test_the_email_uses_the_sbsi_layout_plain_wording_and_states_the_ten_minute_limit(): void
    {
        config(['services.customer_portal.url' => 'https://portal.example.test/']);
        $client = new Client(['client_name' => "St. Luke's Medical Center", 'email' => 'it@stlukes.test']);

        $mail = new CustomerProvisionedMail($client, 'Temp-Pass-123', ClientCredential::TEMPORARY_PASSWORD_MINUTES);
        $html = $mail->render();

        $this->assertSame('Welcome to SBSI Enterprise Support Desk - Your Account is Ready', $mail->envelope()->subject);
        $this->assertStringContainsString('SBSI Enterprise Support Desk', $html);
        $this->assertStringContainsString('#252578', $html);
        $this->assertStringContainsString('Temp-Pass-123', $html);
        $this->assertStringContainsString('it@stlukes.test', $html);
        $this->assertStringContainsString('works for 10 minutes only', $html);
        $this->assertStringContainsString('href="https://portal.example.test/"', $html);
        $this->assertStringNotContainsStringIgnoringCase('provision', $html);
    }
}
