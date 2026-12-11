<?php

namespace Tests\Feature;

use App\Mail\LoginOtpMail;
use App\Models\Client;
use App\Models\ClientCredential;
use App\Models\RefreshToken;
use App\Services\LoginOtpService;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Mail\Mailable;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Laravel\Passport\Client as PassportClient;
use Tests\Concerns\CreatesCustomerTables;
use Tests\TestCase;

/**
 * Customer sign in now takes two steps: the password, then a 6-digit code sent by email.
 */
class CustomerLoginOtpTest extends TestCase
{
    use CreatesCustomerTables;

    private const PASSWORD = 'ValidPassword123!';

    /** @var string[] codes emailed so far, oldest first */
    private array $sentCodes = [];

    private bool $mailFails = false;

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
        Mail::fake();
        $this->createCustomerTables();
        $this->createTokenTables();

        $this->mock(ConfigServiceMailer::class, function ($mock) {
            $mock->shouldReceive('send')->andReturnUsing(function (string $to, Mailable $mail) {
                if ($this->mailFails) {
                    throw new \RuntimeException('Brevo API and SMTP backup both down');
                }
                if ($mail instanceof LoginOtpMail) {
                    $this->sentCodes[] = $mail->otp;
                }

                return true;
            });
        });
    }

    public function test_correct_password_returns_a_challenge_and_no_token(): void
    {
        $client = $this->customer('maria.santos@stlukes.test');

        $response = $this->login($client);

        $response->assertOk()
            ->assertJsonPath('otp_required', true)
            ->assertJsonPath('token', null)
            ->assertJsonPath('user', null)
            ->assertJsonPath('email_hint', 'm***s@stlukes.test')
            ->assertJsonPath('expires_in', 300);
        $this->assertNotEmpty($response->json('challenge_id'));
        $this->assertNull($this->refreshCookie($response), 'no refresh cookie before the code is verified');
        $this->assertSame(0, RefreshToken::where('client_id', $client->id)->count());
        $this->assertSame(0, DB::table('oauth_access_tokens')->where('user_id', $client->id)->count());
        $this->assertCount(1, $this->sentCodes);
        $this->assertMatchesRegularExpression('/^\d{6}$/', $this->sentCodes[0]);
    }

    public function test_wrong_password_sends_no_code(): void
    {
        $client = $this->customer('wrong@stlukes.test');

        $this->postJson('/api/login', ['email' => $client->email, 'password' => 'nope'])->assertStatus(401);

        $this->assertCount(0, $this->sentCodes);
    }

    public function test_correct_code_issues_token_and_scoped_refresh_cookie(): void
    {
        $client = $this->customer('verify@stlukes.test');
        $challenge = $this->login($client)->json('challenge_id');

        $response = $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $this->sentCodes[0]]);

        $response->assertOk()->assertJsonPath('user.id', $client->id)->assertJsonPath('is_first_login', false);
        $this->assertNotEmpty($response->json('token'));
        $cookie = $this->refreshCookie($response);
        $this->assertNotNull($cookie);
        $this->assertSame('/api/ticketing/customer', $cookie->getPath());
        $this->assertTrue($cookie->isHttpOnly());
        $this->assertSame(1, RefreshToken::where('client_id', $client->id)->count());
        $this->assertNotNull(ClientCredential::where('client_id', $client->id)->value('last_login_at'));
    }

    public function test_a_code_cannot_be_used_twice(): void
    {
        $client = $this->customer('replay@stlukes.test');
        $challenge = $this->login($client)->json('challenge_id');
        $payload = ['challenge_id' => $challenge, 'otp' => $this->sentCodes[0]];

        $this->postJson('/api/login/verify-otp', $payload)->assertOk();
        $this->postJson('/api/login/verify-otp', $payload)->assertStatus(401)->assertJsonPath('code', 'otp_expired');

        $this->assertSame(1, RefreshToken::where('client_id', $client->id)->count());
    }

    public function test_wrong_codes_count_down_then_close_the_challenge(): void
    {
        $client = $this->customer('guess@stlukes.test');
        $challenge = $this->login($client)->json('challenge_id');
        $wrong = $this->sentCodes[0] === '000000' ? '111111' : '000000';

        for ($left = 4; $left >= 1; $left--) {
            $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $wrong])
                ->assertStatus(422)->assertJsonPath('code', 'otp_invalid')->assertJsonPath('remaining_attempts', $left);
        }
        $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $wrong])
            ->assertStatus(401)->assertJsonPath('code', 'otp_too_many_attempts');

        // Even the right code is refused once the challenge is closed.
        $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $this->sentCodes[0]])
            ->assertStatus(401);
        $this->assertSame(0, RefreshToken::where('client_id', $client->id)->count());
    }

    public function test_expired_code_is_refused(): void
    {
        $client = $this->customer('late@stlukes.test');
        $challenge = $this->login($client)->json('challenge_id');

        $this->travel(6)->minutes();

        $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $this->sentCodes[0]])
            ->assertStatus(401)->assertJsonPath('code', 'otp_expired');
    }

    public function test_unknown_challenge_is_refused(): void
    {
        $this->postJson('/api/login/verify-otp', ['challenge_id' => Str::random(64), 'otp' => '123456'])
            ->assertStatus(401)->assertJsonPath('code', 'otp_expired');
    }

    public function test_resend_waits_for_cooldown_then_replaces_the_code(): void
    {
        $client = $this->customer('resend@stlukes.test');
        $challenge = $this->login($client)->json('challenge_id');

        $this->postJson('/api/login/resend-otp', ['challenge_id' => $challenge])
            ->assertStatus(429)->assertJsonPath('code', 'otp_cooldown');
        $this->assertCount(1, $this->sentCodes);

        $this->travel(61)->seconds();
        $this->postJson('/api/login/resend-otp', ['challenge_id' => $challenge])->assertOk();
        $this->assertCount(2, $this->sentCodes);

        if ($this->sentCodes[0] !== $this->sentCodes[1]) {
            $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $this->sentCodes[0]])
                ->assertStatus(422);
        }
        $this->postJson('/api/login/verify-otp', ['challenge_id' => $challenge, 'otp' => $this->sentCodes[1]])
            ->assertOk();
    }

    public function test_first_login_skips_the_challenge_because_that_flow_already_emails_a_code(): void
    {
        $client = $this->customer('first@stlukes.test', firstLogin: true);

        $response = $this->login($client);

        $response->assertOk()->assertJsonPath('is_first_login', true)->assertJsonMissingPath('otp_required');
        $this->assertNotEmpty($response->json('token'));
    }

    public function test_switching_it_off_restores_single_step_login(): void
    {
        config(['auth.customer_login_otp.enabled' => false]);
        $client = $this->customer('off@stlukes.test');

        $response = $this->login($client);

        $response->assertOk()->assertJsonMissingPath('otp_required');
        $this->assertNotEmpty($response->json('token'));
        $this->assertCount(0, $this->sentCodes);
    }

    public function test_mail_failure_returns_503_and_no_token(): void
    {
        $this->mailFails = true;
        $client = $this->customer('down@stlukes.test');

        $this->login($client)->assertStatus(503)->assertJsonPath('code', 'otp_send_failed');

        $this->assertSame(0, RefreshToken::where('client_id', $client->id)->count());
    }

    public function test_password_failures_reset_once_the_password_is_right(): void
    {
        $client = $this->customer('counter@stlukes.test');
        ClientCredential::where('client_id', $client->id)->update(['failed_login_count' => 3]);

        $this->login($client)->assertOk();

        $this->assertSame(0, (int) ClientCredential::where('client_id', $client->id)->value('failed_login_count'));
    }

    public function test_email_hint_masks_the_local_part(): void
    {
        $this->assertSame('j***e@example.com', LoginOtpService::maskEmail('jane@example.com'));
        $this->assertSame('a***@example.com', LoginOtpService::maskEmail('ab@example.com'));
        $this->assertSame('***', LoginOtpService::maskEmail('not-an-email'));
    }

    private function login(Client $client)
    {
        return $this->postJson('/api/login', ['email' => $client->email, 'password' => self::PASSWORD]);
    }

    private function customer(string $email, bool $firstLogin = false): Client
    {
        $client = Client::create([
            'client_name' => 'Maria Santos',
            'email' => $email,
            'contact_number' => '09170000000',
            'address' => 'Manila',
        ]);

        ClientCredential::create([
            'client_id' => $client->id,
            'password_hash' => Hash::make(self::PASSWORD),
            'password_change_at' => $firstLogin ? null : Carbon::now(),
        ]);

        return $client;
    }

    private function refreshCookie($response)
    {
        foreach ($response->headers->getCookies() as $cookie) {
            if ($cookie->getName() === 'refresh_token') {
                return $cookie;
            }
        }

        return null;
    }

    private function createTokenTables(): void
    {
        if (!Schema::hasTable('password_reset_otps')) {
            (require base_path('database/migrations/2026_05_18_000001_create_password_reset_otps_table.php'))->up();
        }
        if (!Schema::hasTable('refresh_tokens')) {
            Schema::create('refresh_tokens', function ($table) {
                $table->id();
                $table->unsignedBigInteger('client_id')->nullable();
                $table->unsignedBigInteger('employee_id')->nullable();
                $table->string('token_hash', 64)->unique();
                $table->boolean('is_revoked')->default(false);
                $table->timestamp('expires_at')->nullable();
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('oauth_access_tokens')) {
            Schema::create('oauth_access_tokens', function ($table) {
                $table->string('id', 100)->primary();
                $table->unsignedBigInteger('user_id')->nullable()->index();
                $table->unsignedBigInteger('client_id');
                $table->string('name')->nullable();
                $table->text('scopes')->nullable();
                $table->boolean('revoked');
                $table->timestamps();
                $table->dateTime('expires_at')->nullable();
            });
        }
        if (!Schema::hasTable('oauth_clients')) {
            Schema::create('oauth_clients', function ($table) {
                $table->id();
                $table->unsignedBigInteger('user_id')->nullable()->index();
                $table->string('name');
                $table->string('secret', 100)->nullable();
                $table->string('provider')->nullable();
                $table->text('redirect');
                $table->boolean('personal_access_client');
                $table->boolean('password_client');
                $table->boolean('revoked');
                $table->timestamps();
            });
        }
        if (!Schema::hasTable('oauth_personal_access_clients')) {
            Schema::create('oauth_personal_access_clients', function ($table) {
                $table->id();
                $table->unsignedBigInteger('client_id');
                $table->timestamps();
            });
        }
        if (DB::table('oauth_personal_access_clients')->count() === 0) {
            $passportClient = PassportClient::create([
                'name' => 'Test Personal Access Client',
                'secret' => Str::random(40),
                'redirect' => 'http://localhost',
                'personal_access_client' => true,
                'password_client' => false,
                'revoked' => false,
            ]);
            DB::table('oauth_personal_access_clients')->insert([
                'client_id' => $passportClient->id,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }
    }
}
