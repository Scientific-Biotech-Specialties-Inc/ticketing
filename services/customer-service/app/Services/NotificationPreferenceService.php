<?php

namespace App\Services;

use App\Models\Client;
use App\Models\Employee;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Ticketing\Auth\Dto\AuthenticatedUserDto;

/**
 * Reads and saves the email and in-app channel choices shown on the profile page.
 *
 * Customers: stored on their clients row (notify_email, notify_in_app). The services that send
 * customer notifications read those columns, so the choice survives a Redis restart.
 *
 * Staff: kept in Redis under employee:notification_preferences:{emp_id}, the key ticket-service
 * checks before notifying an employee. Staff ids and client ids are separate sequences, so staff
 * must never be written under the client key, or one person's choice would silence another.
 */
class NotificationPreferenceService
{
    private const DEFAULTS = ['in_app' => true, 'email' => true];

    /**
     * @return array{in_app: bool, email: bool}
     */
    public function get(object $user): array
    {
        $user = $this->resolveCustomer($user);

        if ($user instanceof Client) {
            return [
                'in_app' => $user->notify_in_app ?? true,
                'email' => $user->notify_email ?? true,
            ];
        }

        $key = $this->staffKey($user);
        if ($key === null) {
            return self::DEFAULTS;
        }

        $stored = $this->readCache($key);

        return [
            'in_app' => (bool) ($stored['in_app'] ?? true),
            'email' => (bool) ($stored['email'] ?? true),
        ];
    }

    /**
     * @return array{in_app: bool, email: bool}
     */
    public function save(object $user, bool $inApp, bool $email): array
    {
        $user = $this->resolveCustomer($user);

        if ($user instanceof Client) {
            $user->notify_in_app = $inApp;
            $user->notify_email = $email;
            $user->save();

            return ['in_app' => $inApp, 'email' => $email];
        }

        $key = $this->staffKey($user);
        if ($key !== null) {
            $value = ['in_app' => $inApp, 'email' => $email, 'updated_at' => now()->toISOString()];
            try {
                Cache::store('redis')->forever($key, $value);
            } catch (\Throwable $e) {
                Log::warning('Could not save staff notification preferences to Redis', ['message' => $e->getMessage()]);
                Cache::forever($key, $value);
            }
        }

        return ['in_app' => $inApp, 'email' => $email];
    }

    /**
     * A token that carries a client id and no staff id belongs to a customer: use their row.
     */
    private function resolveCustomer(object $user): object
    {
        if ($user instanceof AuthenticatedUserDto && !$user->emp_id) {
            $clientId = $user->client_id ?? $user->client_ID;
            if ($clientId) {
                return Client::find($clientId) ?? $user;
            }
        }

        return $user;
    }

    private function staffKey(object $user): ?string
    {
        if ($user instanceof Employee) {
            $id = $user->emp_id;
        } elseif ($user instanceof AuthenticatedUserDto) {
            $id = $user->emp_id ?? $user->id;
        } else {
            return null;
        }

        return $id ? "employee:notification_preferences:{$id}" : null;
    }

    private function readCache(string $key): ?array
    {
        try {
            $value = Cache::store('redis')->get($key);
        } catch (\Throwable $e) {
            $value = Cache::get($key);
        }

        return is_array($value) ? $value : null;
    }
}
