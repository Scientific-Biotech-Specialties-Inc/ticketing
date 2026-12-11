<?php

namespace App\Services;

use App\Mail\EmailChangeCodeMail;
use App\Mail\EmailChangedNoticeMail;
use App\Models\Client;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Database\QueryException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Moves a customer to a new email address only after they prove they can read it.
 *
 * The customer's email is their sign in name and where every sign in code goes, so switching it
 * straight from the profile form would lock out anyone who mistyped it and would let anyone with
 * an open session take the account over silently. Instead the new address is held as pending,
 * a 6 digit code is emailed to it, and clients.email changes only when that code comes back.
 * The old address is then told about the change.
 *
 * One pending change per customer, kept in the cache under the client id. The code is stored as
 * an HMAC keyed with the app key, wrong guesses are counted with an atomic increment, and the
 * winning submission is claimed with an atomic add so one code cannot be used twice.
 */
class EmailChangeService
{
    public const RESULT_OK = 'ok';
    public const RESULT_INVALID = 'invalid';
    public const RESULT_EXPIRED = 'expired';
    public const RESULT_TOO_MANY_ATTEMPTS = 'too_many_attempts';
    public const RESULT_COOLDOWN = 'cooldown';
    public const RESULT_SEND_LIMIT = 'send_limit';
    public const RESULT_SEND_FAILED = 'send_failed';
    public const RESULT_EMAIL_TAKEN = 'email_taken';

    public function __construct(private ConfigServiceMailer $mailer)
    {
    }

    /**
     * Holds $newEmail as pending and emails it a code, replacing any earlier pending change.
     * The resend cooldown applies here too, so the profile form cannot be used to fire codes at
     * a string of different addresses.
     *
     * @return array{status: string, pending_email?: string, expires_in?: int, resend_in?: int, retry_after?: int}
     */
    public function start(Client $client, string $newEmail): array
    {
        $key = $this->key($client);
        $ttl = $this->ttlSeconds();

        $existing = Cache::get($key);
        if (is_array($existing)) {
            $wait = ($existing['last_sent_at'] + $this->cooldownSeconds()) - $this->now();
            if ($wait > 0) {
                return ['status' => self::RESULT_COOLDOWN, 'retry_after' => $wait];
            }
            if (($existing['sends'] ?? 0) >= $this->maxSends()) {
                return ['status' => self::RESULT_SEND_LIMIT];
            }
        }
        $otp = $this->newCode();

        $pending = $this->withFreshCode([
            'client_id' => $client->id,
            'new_email' => $newEmail,
            'nonce' => Str::random(32),
            // Replacing a pending change keeps its send count, so the limit cannot be reset by resubmitting.
            'sends' => is_array($existing) ? (int) ($existing['sends'] ?? 0) : 0,
        ], $otp);

        Cache::put($key, $pending, $ttl);
        Cache::put($this->attemptsKey($key), 0, $ttl);

        if (!$this->deliverCode($client, $newEmail, $otp)) {
            $this->forget($key);

            return ['status' => self::RESULT_SEND_FAILED];
        }

        return [
            'status' => self::RESULT_OK,
            'pending_email' => $newEmail,
            'expires_in' => $ttl,
            'resend_in' => $this->cooldownSeconds(),
        ];
    }

    /**
     * @return array{status: string, pending_email?: string, expires_in?: int, resend_in?: int, retry_after?: int}
     */
    public function resend(Client $client): array
    {
        $key = $this->key($client);
        $pending = Cache::get($key);

        if (!is_array($pending) || $pending['expires_at'] < $this->now()) {
            $this->forget($key);

            return ['status' => self::RESULT_EXPIRED];
        }

        $wait = ($pending['last_sent_at'] + $this->cooldownSeconds()) - $this->now();
        if ($wait > 0) {
            return ['status' => self::RESULT_COOLDOWN, 'retry_after' => $wait];
        }

        if ($pending['sends'] >= $this->maxSends()) {
            return ['status' => self::RESULT_SEND_LIMIT];
        }

        $otp = $this->newCode();
        $pending = $this->withFreshCode($pending, $otp);
        $ttl = $this->ttlSeconds();
        Cache::put($key, $pending, $ttl);
        Cache::put($this->attemptsKey($key), 0, $ttl);

        if (!$this->deliverCode($client, $pending['new_email'], $otp)) {
            return ['status' => self::RESULT_SEND_FAILED];
        }

        return [
            'status' => self::RESULT_OK,
            'pending_email' => $pending['new_email'],
            'expires_in' => $ttl,
            'resend_in' => $this->cooldownSeconds(),
        ];
    }

    /**
     * Checks the code and, when it matches, switches the customer to the pending address.
     *
     * @return array{status: string, client?: Client, remaining_attempts?: int}
     */
    public function verify(Client $client, string $otp): array
    {
        $key = $this->key($client);
        $pending = Cache::get($key);

        if (!is_array($pending) || $pending['expires_at'] < $this->now()) {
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

        if (!hash_equals($pending['otp_hash'], $this->hashCode($otp))) {
            if ($attempts >= $max) {
                $this->forget($key);

                return ['status' => self::RESULT_TOO_MANY_ATTEMPTS];
            }

            return ['status' => self::RESULT_INVALID, 'remaining_attempts' => $max - $attempts];
        }

        if (!Cache::add($this->usedKey($key, $pending), true, $this->ttlSeconds())) {
            return ['status' => self::RESULT_EXPIRED];
        }
        $this->forget($key);

        $newEmail = $pending['new_email'];
        $oldEmail = (string) $client->email;

        try {
            $switched = DB::transaction(function () use ($client, $newEmail) {
                // Another account may have taken the address while this code was outstanding.
                $taken = Client::where('email', $newEmail)->where('id', '!=', $client->id)->lockForUpdate()->exists();
                if ($taken) {
                    return false;
                }

                $client->email = $newEmail;
                $client->save();

                return true;
            });
        } catch (QueryException $e) {
            // The unique index on clients.email lost a race with another account.
            $switched = false;
        }

        if (!$switched) {
            return ['status' => self::RESULT_EMAIL_TAKEN];
        }

        Log::info('Customer email changed after verification', ['client_id' => $client->id]);
        $this->noticeOldAddress($client, $oldEmail, $newEmail);

        return ['status' => self::RESULT_OK, 'client' => $client];
    }

    public function cancel(Client $client): void
    {
        $this->forget($this->key($client));
    }

    /**
     * The address waiting for confirmation, if any, so the profile page can show it after a reload.
     *
     * @return array{email: string, expires_in: int}|null
     */
    public function pending(Client $client): ?array
    {
        $pending = Cache::get($this->key($client));
        if (!is_array($pending)) {
            return null;
        }

        $remaining = $pending['expires_at'] - $this->now();
        if ($remaining <= 0) {
            return null;
        }

        return ['email' => $pending['new_email'], 'expires_in' => $remaining];
    }

    private function deliverCode(Client $client, string $to, string $otp): bool
    {
        try {
            $this->mailer->send(
                $to,
                new EmailChangeCodeMail((string) $client->client_name, $otp, intdiv($this->ttlSeconds(), 60)),
                null,
                ConfigServiceMailer::CATEGORY_SECURITY
            );

            return true;
        } catch (\Throwable $e) {
            Log::error('EmailChangeService:mail_failed', [
                'client_id' => $client->id,
                'message' => $e->getMessage(),
            ]);

            return false;
        }
    }

    /**
     * Tells the previous address the account moved, so an unexpected change is noticed. A failure
     * here does not undo the change: the customer already proved they own the new address.
     */
    private function noticeOldAddress(Client $client, string $oldEmail, string $newEmail): void
    {
        if ($oldEmail === '') {
            return;
        }

        try {
            $this->mailer->send(
                $oldEmail,
                new EmailChangedNoticeMail((string) $client->client_name, LoginOtpService::maskEmail($newEmail)),
                null,
                ConfigServiceMailer::CATEGORY_SECURITY
            );
        } catch (\Throwable $e) {
            Log::warning('EmailChangeService:notice_failed', [
                'client_id' => $client->id,
                'message' => $e->getMessage(),
            ]);
        }
    }

    private function withFreshCode(array $pending, string $otp): array
    {
        $pending['otp_hash'] = $this->hashCode($otp);
        $pending['sends'] = ($pending['sends'] ?? 0) + 1;
        $pending['last_sent_at'] = $this->now();
        $pending['expires_at'] = $this->now() + $this->ttlSeconds();

        return $pending;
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

    private function key(Client $client): string
    {
        return 'email_change:client:' . $client->id;
    }

    private function attemptsKey(string $key): string
    {
        return $key . ':attempts';
    }

    /** Scoped to one pending change, so a later change for the same customer is not blocked. */
    private function usedKey(string $key, array $pending): string
    {
        return $key . ':used:' . ($pending['nonce'] ?? '');
    }

    private function ttlSeconds(): int
    {
        return max(1, (int) config('auth.customer_email_change.ttl_minutes', 15)) * 60;
    }

    private function maxAttempts(): int
    {
        return max(1, (int) config('auth.customer_email_change.max_attempts', 5));
    }

    private function maxSends(): int
    {
        return max(1, (int) config('auth.customer_email_change.max_sends', 5));
    }

    private function cooldownSeconds(): int
    {
        return max(0, (int) config('auth.customer_email_change.resend_cooldown_seconds', 60));
    }
}
