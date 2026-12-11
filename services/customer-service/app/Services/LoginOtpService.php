<?php

namespace App\Services;

use App\Mail\LoginOtpMail;
use App\Models\Client;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Email one time code that customers must enter after their password is accepted, before any
 * token is issued.
 *
 * A challenge lives only in the cache. The browser holds an opaque random challenge id; the
 * cache key is its SHA-256 so a cache dump cannot be replayed against the API. The code itself
 * is stored as an HMAC keyed with the app key. Wrong guesses are counted with an atomic
 * increment so parallel requests cannot exceed the attempt limit, and a successful
 * verification is claimed with an atomic add so one code can never open two sessions.
 */
class LoginOtpService
{
    public const RESULT_OK = 'ok';
    public const RESULT_INVALID = 'invalid';
    public const RESULT_EXPIRED = 'expired';
    public const RESULT_TOO_MANY_ATTEMPTS = 'too_many_attempts';
    public const RESULT_COOLDOWN = 'cooldown';
    public const RESULT_SEND_LIMIT = 'send_limit';
    public const RESULT_SEND_FAILED = 'send_failed';

    public function __construct(private ConfigServiceMailer $mailer)
    {
    }

    public function enabled(): bool
    {
        return (bool) config('auth.customer_login_otp.enabled', true);
    }

    /**
     * Opens a challenge for a customer whose password was just accepted and emails the code.
     *
     * @return array{status: string, challenge_id?: string, email_hint?: string, expires_in?: int, resend_in?: int}
     */
    public function start(Client $client): array
    {
        $challengeId = Str::random(64);
        $key = $this->key($challengeId);
        $ttl = $this->ttlSeconds();

        $challenge = [
            'client_id' => $client->id,
            'otp_hash' => '',
            'sends' => 0,
            'last_sent_at' => 0,
            'expires_at' => 0,
        ];

        $otp = $this->newCode();
        $challenge = $this->withFreshCode($challenge, $otp);
        Cache::put($key, $challenge, $ttl);
        Cache::put($this->attemptsKey($key), 0, $ttl);

        if (!$this->deliver($client, $otp)) {
            $this->forget($key);

            return ['status' => self::RESULT_SEND_FAILED];
        }

        return [
            'status' => self::RESULT_OK,
            'challenge_id' => $challengeId,
            'email_hint' => self::maskEmail((string) $client->email),
            'expires_in' => $ttl,
            'resend_in' => $this->cooldownSeconds(),
        ];
    }

    /**
     * Emails a new code for an open challenge, replacing the old one and restarting its expiry.
     *
     * @return array{status: string, expires_in?: int, resend_in?: int, retry_after?: int}
     */
    public function resend(string $challengeId): array
    {
        $key = $this->key($challengeId);
        $challenge = Cache::get($key);

        if (!is_array($challenge)) {
            return ['status' => self::RESULT_EXPIRED];
        }

        $wait = ($challenge['last_sent_at'] + $this->cooldownSeconds()) - $this->now();
        if ($wait > 0) {
            return ['status' => self::RESULT_COOLDOWN, 'retry_after' => $wait];
        }

        if ($challenge['sends'] >= $this->maxSends()) {
            return ['status' => self::RESULT_SEND_LIMIT];
        }

        $client = Client::find($challenge['client_id']);
        if (!$client || AuthService::isDeactivated($client)) {
            $this->forget($key);

            return ['status' => self::RESULT_EXPIRED];
        }

        $otp = $this->newCode();
        $challenge = $this->withFreshCode($challenge, $otp);
        $ttl = $this->ttlSeconds();
        Cache::put($key, $challenge, $ttl);
        // A new code gets a fresh set of attempts.
        Cache::put($this->attemptsKey($key), 0, $ttl);

        if (!$this->deliver($client, $otp)) {
            return ['status' => self::RESULT_SEND_FAILED];
        }

        return [
            'status' => self::RESULT_OK,
            'expires_in' => $ttl,
            'resend_in' => $this->cooldownSeconds(),
        ];
    }

    /**
     * Checks a submitted code. On success the challenge is consumed and the client returned.
     *
     * @return array{status: string, client?: Client, remaining_attempts?: int}
     */
    public function verify(string $challengeId, string $otp): array
    {
        $key = $this->key($challengeId);
        $challenge = Cache::get($key);

        if (!is_array($challenge) || $challenge['expires_at'] < $this->now()) {
            $this->forget($key);

            return ['status' => self::RESULT_EXPIRED];
        }

        // Count the attempt before comparing, so concurrent guesses all consume an attempt.
        $attempts = (int) Cache::increment($this->attemptsKey($key));
        $max = $this->maxAttempts();

        if ($attempts > $max) {
            $this->forget($key);

            return ['status' => self::RESULT_TOO_MANY_ATTEMPTS];
        }

        if (!hash_equals($challenge['otp_hash'], $this->hashCode($otp))) {
            if ($attempts >= $max) {
                $this->forget($key);

                return ['status' => self::RESULT_TOO_MANY_ATTEMPTS];
            }

            return ['status' => self::RESULT_INVALID, 'remaining_attempts' => $max - $attempts];
        }

        // Only the first correct submission wins; a replay of the same code gets "expired".
        if (!Cache::add($this->usedKey($key), true, $this->ttlSeconds())) {
            return ['status' => self::RESULT_EXPIRED];
        }
        $this->forget($key);

        $client = Client::with('credential')->find($challenge['client_id']);
        if (!$client || !$client->credential || AuthService::isDeactivated($client)) {
            return ['status' => self::RESULT_EXPIRED];
        }

        return ['status' => self::RESULT_OK, 'client' => $client];
    }

    /**
     * Shows enough of the address for the customer to recognise it: "j***e@example.com".
     */
    public static function maskEmail(string $email): string
    {
        $at = strrpos($email, '@');
        if ($at === false || $at === 0) {
            return '***';
        }

        $local = substr($email, 0, $at);
        $domain = substr($email, $at + 1);
        $masked = strlen($local) <= 2
            ? substr($local, 0, 1) . '***'
            : substr($local, 0, 1) . '***' . substr($local, -1);

        return $masked . '@' . $domain;
    }

    private function deliver(Client $client, string $otp): bool
    {
        try {
            $this->mailer->send(
                (string) $client->email,
                new LoginOtpMail((string) $client->client_name, $otp, intdiv($this->ttlSeconds(), 60)),
                null,
                ConfigServiceMailer::CATEGORY_SECURITY
            );

            return true;
        } catch (\Throwable $e) {
            Log::error('LoginOtpService:mail_failed', [
                'client_id' => $client->id,
                'message' => $e->getMessage(),
            ]);

            return false;
        }
    }

    private function withFreshCode(array $challenge, string $otp): array
    {
        $challenge['otp_hash'] = $this->hashCode($otp);
        $challenge['sends'] = ($challenge['sends'] ?? 0) + 1;
        $challenge['last_sent_at'] = $this->now();
        $challenge['expires_at'] = $this->now() + $this->ttlSeconds();

        return $challenge;
    }

    private function now(): int
    {
        return Carbon::now()->getTimestamp();
    }

    private function newCode(): string
    {
        return str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
    }

    private function hashCode(string $otp): string
    {
        return hash_hmac('sha256', $otp, (string) config('app.key'));
    }

    private function forget(string $key): void
    {
        Cache::forget($key);
        Cache::forget($this->attemptsKey($key));
    }

    private function key(string $challengeId): string
    {
        return 'login_otp:' . hash('sha256', $challengeId);
    }

    private function attemptsKey(string $key): string
    {
        return $key . ':attempts';
    }

    private function usedKey(string $key): string
    {
        return $key . ':used';
    }

    private function ttlSeconds(): int
    {
        return max(1, (int) config('auth.customer_login_otp.ttl_minutes', 5)) * 60;
    }

    private function maxAttempts(): int
    {
        return max(1, (int) config('auth.customer_login_otp.max_attempts', 5));
    }

    private function maxSends(): int
    {
        return max(1, (int) config('auth.customer_login_otp.max_sends', 5));
    }

    private function cooldownSeconds(): int
    {
        return max(0, (int) config('auth.customer_login_otp.resend_cooldown_seconds', 60));
    }
}
