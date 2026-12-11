<?php

namespace Tests\Feature;

use App\Mail\EmailChangeCodeMail;
use App\Mail\EmailChangedNoticeMail;
use App\Models\Client;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Mail\Mailable;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Tests\Concerns\CreatesCustomerTables;
use Tests\TestCase;

class CustomerEmailChangeTest extends TestCase
{
    use CreatesCustomerTables;
    use DatabaseTransactions;

    /** @var array<int, array{to: string, mail: Mailable}> */
    private array $sent = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->createCustomerTables();
        Cache::flush();

        $test = $this;
        $this->app->instance(ConfigServiceMailer::class, new class($test) extends ConfigServiceMailer {
            public function __construct(private $test)
            {
            }

            public function send(string $to, Mailable $mailable, ?string $alertKey = null, ?string $category = null): bool
            {
                $this->test->recordSent($to, $mailable);

                return true;
            }
        });
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function recordSent(string $to, Mailable $mailable): void
    {
        $this->sent[] = ['to' => $to, 'mail' => $mailable];
    }

    private function customer(string $email = null): Client
    {
        return Client::create([
            'client_name' => 'Email Changer',
            'email' => $email ?? 'old_' . uniqid() . '@example.com',
            'contact_number' => '1234567890',
            'address' => '1 Old Road',
        ]);
    }

    private function requestChange(Client $client, string $newEmail)
    {
        return $this->actingAs($client, 'api')->putJson('/api/profile', [
            'email' => $newEmail,
            'phone' => '1234567890',
            'address' => '1 Old Road',
        ]);
    }

    private function lastCodeSentTo(string $email): string
    {
        foreach (array_reverse($this->sent) as $sent) {
            if ($sent['to'] === $email && $sent['mail'] instanceof EmailChangeCodeMail) {
                return $sent['mail']->otp;
            }
        }
        $this->fail("No email change code was sent to {$email}");
    }

    public function test_new_email_is_pending_until_the_code_is_entered(): void
    {
        $client = $this->customer();
        $oldEmail = $client->email;
        $newEmail = 'new_' . uniqid() . '@example.com';

        $this->requestChange($client, $newEmail)
            ->assertOk()
            ->assertJsonPath('user.email', $oldEmail)
            ->assertJsonPath('email_change.pending_email', $newEmail);

        $this->assertSame($oldEmail, $client->fresh()->email);

        $this->actingAs($client, 'api')->getJson('/api/profile')
            ->assertOk()
            ->assertJsonPath('email_change.email', $newEmail);

        $code = $this->lastCodeSentTo($newEmail);

        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $code])
            ->assertOk()
            ->assertJsonPath('email', $newEmail);

        $this->assertSame($newEmail, $client->fresh()->email);

        // The old address is told, with the new one masked.
        $notice = collect($this->sent)->first(fn ($s) => $s['mail'] instanceof EmailChangedNoticeMail);
        $this->assertNotNull($notice);
        $this->assertSame($oldEmail, $notice['to']);
        $this->assertStringNotContainsString($newEmail, $notice['mail']->maskedNewEmail);

        // The code cannot be used a second time.
        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $code])
            ->assertStatus(410);
    }

    public function test_wrong_codes_are_counted_and_lock_out_the_change(): void
    {
        $client = $this->customer();
        $oldEmail = $client->email;
        $newEmail = 'new_' . uniqid() . '@example.com';
        $this->requestChange($client, $newEmail)->assertOk();
        $code = $this->lastCodeSentTo($newEmail);
        $wrong = $code === '000000' ? '111111' : '000000';

        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $wrong])
            ->assertStatus(422)
            ->assertJsonPath('error', 'INVALID_CODE')
            ->assertJsonPath('remaining_attempts', 4);

        for ($i = 0; $i < 3; $i++) {
            $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $wrong])->assertStatus(422);
        }
        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $wrong])
            ->assertStatus(429)
            ->assertJsonPath('error', 'TOO_MANY_ATTEMPTS');

        // Even the right code no longer works.
        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $code])
            ->assertStatus(410);
        $this->assertSame($oldEmail, $client->fresh()->email);
    }

    public function test_address_taken_by_another_account_before_verifying_is_refused(): void
    {
        $client = $this->customer();
        $oldEmail = $client->email;
        $newEmail = 'race_' . uniqid() . '@example.com';
        $this->requestChange($client, $newEmail)->assertOk();
        $code = $this->lastCodeSentTo($newEmail);

        $this->customer($newEmail);

        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $code])
            ->assertStatus(409)
            ->assertJsonPath('error', 'EMAIL_ALREADY_EXISTS');
        $this->assertSame($oldEmail, $client->fresh()->email);
    }

    public function test_resend_and_new_requests_respect_the_cooldown(): void
    {
        Carbon::setTestNow(now());
        $client = $this->customer();
        $first = 'first_' . uniqid() . '@example.com';
        $this->requestChange($client, $first)->assertOk();

        $this->actingAs($client, 'api')->postJson('/api/profile/email/resend')
            ->assertStatus(429)
            ->assertJsonPath('error', 'RESEND_COOLDOWN');

        // Asking for a different address straight away is held to the same cooldown.
        $this->requestChange($client, 'second_' . uniqid() . '@example.com')
            ->assertStatus(429)
            ->assertJsonPath('error', 'RESEND_COOLDOWN');

        Carbon::setTestNow(now()->addSeconds(61));
        $this->actingAs($client, 'api')->postJson('/api/profile/email/resend')
            ->assertOk()
            ->assertJsonPath('email_change.pending_email', $first);

        // Only the newest code works.
        $codes = collect($this->sent)->filter(fn ($s) => $s['to'] === $first)->map(fn ($s) => $s['mail']->otp)->values();
        $this->assertCount(2, $codes);
        if ($codes[0] !== $codes[1]) {
            $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $codes[0]])->assertStatus(422);
        }
        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $codes[1]])->assertOk();
        $this->assertSame($first, $client->fresh()->email);
    }

    public function test_cancel_drops_the_pending_change(): void
    {
        $client = $this->customer();
        $newEmail = 'cancel_' . uniqid() . '@example.com';
        $this->requestChange($client, $newEmail)->assertOk();
        $code = $this->lastCodeSentTo($newEmail);

        $this->actingAs($client, 'api')->deleteJson('/api/profile/email')->assertOk();

        $this->actingAs($client, 'api')->getJson('/api/profile')->assertJsonPath('email_change', null);
        $this->actingAs($client, 'api')->postJson('/api/profile/email/verify', ['code' => $code])->assertStatus(410);
    }

    public function test_nothing_is_saved_when_the_code_cannot_be_sent(): void
    {
        $this->app->instance(ConfigServiceMailer::class, new class extends ConfigServiceMailer {
            public function send(string $to, Mailable $mailable, ?string $alertKey = null, ?string $category = null): bool
            {
                throw new \RuntimeException('mail down');
            }
        });

        $client = $this->customer();
        $this->actingAs($client, 'api')->putJson('/api/profile', [
            'email' => 'unreachable_' . uniqid() . '@example.com',
            'phone' => '5550001111',
            'address' => '9 New Street',
        ])->assertStatus(502)->assertJsonPath('error', 'EMAIL_CHANGE_SEND_FAILED');

        $this->assertSame('1234567890', $client->fresh()->contact_number);
    }
}
