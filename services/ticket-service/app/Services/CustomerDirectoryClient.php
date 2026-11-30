<?php

namespace App\Services;

use App\Exceptions\CustomerServiceUnavailableException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * REST calls to customer-service for hospitals and customer accounts.
 *
 * ticket-service never reads or writes the clients or customer_organizations tables itself; it
 * asks customer-service over the internal network with the shared X-Internal-Secret header.
 * Any network error or non 2xx answer becomes CustomerServiceUnavailableException.
 */
class CustomerDirectoryClient
{
    /** @return array<int, array{id:int, name:string, account_count:int}> */
    public function searchOrganizations(string $search, int $limit = 20): array
    {
        return (array) $this->get('/api/internal/organizations', ['search' => $search, 'limit' => $limit])->json('data', []);
    }

    /**
     * The account owning this email and the chosen or typed hospital with its logins.
     *
     * @return array{email_match: ?array, organization: ?array, organization_accounts: array}
     */
    public function lookup(string $email, ?int $organizationId, ?string $organizationName): array
    {
        $query = array_filter([
            'email' => $email,
            'organization_id' => $organizationId,
            'organization_name' => $organizationId ? null : $organizationName,
        ], fn ($v) => $v !== null && $v !== '');

        $body = $this->get('/api/internal/customers/lookup', $query)->json();

        return [
            'email_match' => $body['email_match'] ?? null,
            'organization' => $body['organization'] ?? null,
            'organization_accounts' => $body['organization_accounts'] ?? [],
        ];
    }

    /**
     * Account email and hospital for these client ids, keyed by client id.
     *
     * @param  array<int, int>  $ids
     * @return array<int, array{client_id:int, email:string, client_name:string, organization_id:?int, organization_name:?string}>
     */
    public function accountsByIds(array $ids): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if ($ids === []) {
            return [];
        }

        $rows = (array) $this->get('/api/internal/customers/by-ids', ['ids' => implode(',', $ids)])->json('data', []);

        $byId = [];
        foreach ($rows as $row) {
            $byId[(int) $row['client_id']] = $row;
        }

        return $byId;
    }

    /**
     * Client ids whose email, account name or hospital matches the search (up to 500).
     *
     * @return array<int, int>
     */
    public function searchClientIds(string $search): array
    {
        $rows = (array) $this->get('/api/internal/customers/by-ids', ['search' => $search])->json('data', []);

        return array_map(fn ($row) => (int) $row['client_id'], $rows);
    }

    /**
     * Create (or find) the customer account through customer-service's normal provisioning path,
     * which sends the welcome email with the temporary password for a new account.
     *
     * @return array{id:int, status:string, organization_id:?int, welcome_email_sent:bool}
     */
    public function provision(string $clientName, string $email, ?int $organizationId): array
    {
        $payload = ['client_name' => $clientName, 'email' => $email];
        if ($organizationId) {
            $payload['organization_id'] = $organizationId;
        }

        $response = $this->send(fn (PendingRequest $http) => $http->post($this->url('/api/customers/provision'), $payload));

        $id = (int) $response->json('id', 0);
        if ($id <= 0) {
            throw new CustomerServiceUnavailableException('Customer provisioning returned no account id.');
        }

        $status = (string) $response->json('status', 'exists');

        return [
            'id' => $id,
            'status' => $status,
            'organization_id' => $response->json('organization_id'),
            'welcome_email_sent' => $status === 'created' && $response->json('welcome_email_sent', true) !== false,
        ];
    }

    /**
     * The hospital of one account with every member (active and inactive). Unlinked accounts
     * come back with null ids and no members.
     *
     * @return array{organization_id:?int, organization_name:?string, members:array<int, array{client_id:int, email:string, status:bool, created_at:?string}>}
     */
    public function hospitalOf(int $clientId): array
    {
        $body = (array) $this->get("/api/internal/customers/{$clientId}/hospital", [])->json();

        return [
            'organization_id' => isset($body['organization_id']) ? (int) $body['organization_id'] : null,
            'organization_name' => $body['organization_name'] ?? null,
            'members' => array_values((array) ($body['members'] ?? [])),
        ];
    }

    /**
     * Hospital id per client id (null when the account has no hospital).
     *
     * @param  array<int, int>  $clientIds
     * @return array<int, ?int>
     */
    public function organizationsForClients(array $clientIds): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $clientIds))));
        if ($ids === []) {
            return [];
        }

        $rows = (array) $this->send(fn (PendingRequest $http) => $http->post(
            $this->url('/api/internal/organizations/for-clients'),
            ['client_ids' => $ids]
        ))->json('data', []);

        $map = [];
        foreach ($rows as $row) {
            $map[(int) $row['client_id']] = isset($row['organization_id']) ? (int) $row['organization_id'] : null;
        }

        return $map;
    }

    /**
     * One page of hospitals sorted by name; ids (when not null) limits the page to those hospitals.
     *
     * status (active, inactive, all) narrows by soft delete state; customer-service defaults to all
     * for an ids lookup and to active otherwise.
     *
     * @param  array<int, int>|null  $ids
     * @return array{data:array<int, array{id:int, name:string, primary_email:?string, user_count:int, client_ids:array<int,int>, is_active?:bool, deactivated_at?:?string}>, meta:array}
     */
    public function hospitalDirectory(?string $search, ?array $ids, int $page, int $perPage, ?string $status = null, ?string $sort = null): array
    {
        $payload = array_filter([
            'search' => $search !== null && trim($search) !== '' ? trim($search) : null,
            'page' => $page,
            'per_page' => $perPage,
            'status' => $status,
            'sort' => $sort,
        ], fn ($v) => $v !== null);
        if ($ids !== null) {
            $payload['ids'] = array_values(array_map('intval', $ids));
        }

        $body = (array) $this->send(fn (PendingRequest $http) => $http->post(
            $this->url('/api/internal/organizations/directory'),
            $payload
        ))->json();

        return ['data' => (array) ($body['data'] ?? []), 'meta' => (array) ($body['meta'] ?? [])];
    }

    /**
     * Activates or deactivates one account; deactivating also revokes its tokens.
     *
     * @return array{client_id:int, status:bool, organization_id:?int, is_last_active:bool}|null  null when the account does not exist
     */
    public function setAccountStatus(int $clientId, bool $active): ?array
    {
        $http = Http::acceptJson()
            ->timeout((int) config('services.customer.timeout', 10))
            ->withHeaders(['X-Internal-Secret' => (string) config('services.internal.secret', '')]);

        try {
            $response = $http->patch($this->url("/api/internal/customers/{$clientId}/status"), ['active' => $active]);
        } catch (\Throwable $e) {
            Log::error('customer-service unreachable', ['error' => $e->getMessage()]);
            throw new CustomerServiceUnavailableException('Customer service is unreachable.', 0, $e);
        }

        if ($response->status() === 404) {
            return null;
        }
        if (!$response->successful()) {
            Log::error('customer-service request failed', ['status' => $response->status(), 'body' => mb_substr($response->body(), 0, 500)]);
            throw new CustomerServiceUnavailableException('Customer service request failed.', $response->status());
        }

        return [
            'client_id' => (int) $response->json('client_id'),
            'status' => (bool) $response->json('status'),
            'organization_id' => $response->json('organization_id') !== null ? (int) $response->json('organization_id') : null,
            'is_last_active' => (bool) $response->json('is_last_active'),
        ];
    }

    /**
     * Soft deletes (active=false) or restores a hospital.
     *
     * @return array{id:int, is_active:bool, deactivated_at:?string}|null  null when the hospital does not exist
     */
    public function setOrganizationStatus(int $organizationId, bool $active): ?array
    {
        $response = $this->sendAllowing(
            fn (PendingRequest $http) => $http->patch($this->url("/api/internal/organizations/{$organizationId}/status"), ['active' => $active]),
            [404]
        );
        if ($response->status() === 404) {
            return null;
        }

        return [
            'id' => (int) $response->json('id'),
            'is_active' => (bool) $response->json('is_active'),
            'deactivated_at' => $response->json('deactivated_at'),
        ];
    }

    /**
     * Permanently removes a deactivated hospital and its accounts.
     *
     * @return array{status:string, deleted_accounts:int}  status: deleted, not_found, hospital_active, hospital_in_use
     */
    public function deleteOrganization(int $organizationId): array
    {
        $response = $this->sendAllowing(
            fn (PendingRequest $http) => $http->delete($this->url("/api/internal/organizations/{$organizationId}")),
            [404, 409]
        );

        return match ($response->status()) {
            404 => ['status' => 'not_found', 'deleted_accounts' => 0],
            409 => ['status' => (string) $response->json('code', 'hospital_in_use'), 'deleted_accounts' => 0],
            default => ['status' => 'deleted', 'deleted_accounts' => (int) $response->json('deleted_accounts', 0)],
        };
    }

    /** Like send(), but the listed statuses come back to the caller instead of failing. */
    private function sendAllowing(callable $call, array $allowedStatuses): Response
    {
        $http = Http::acceptJson()
            ->timeout((int) config('services.customer.timeout', 10))
            ->withHeaders(['X-Internal-Secret' => (string) config('services.internal.secret', '')]);

        try {
            $response = $call($http);
        } catch (\Throwable $e) {
            Log::error('customer-service unreachable', ['error' => $e->getMessage()]);
            throw new CustomerServiceUnavailableException('Customer service is unreachable.', 0, $e);
        }

        if (!$response->successful() && !in_array($response->status(), $allowedStatuses, true)) {
            Log::error('customer-service request failed', ['status' => $response->status(), 'body' => mb_substr($response->body(), 0, 500)]);
            throw new CustomerServiceUnavailableException('Customer service request failed.', $response->status());
        }

        return $response;
    }

    private function get(string $path, array $query): Response
    {
        return $this->send(fn (PendingRequest $http) => $http->get($this->url($path), $query));
    }

    private function send(callable $call): Response
    {
        $http = Http::acceptJson()
            ->timeout((int) config('services.customer.timeout', 10))
            ->withHeaders(['X-Internal-Secret' => (string) config('services.internal.secret', '')]);

        try {
            $response = $call($http);
        } catch (\Throwable $e) {
            Log::error('customer-service unreachable', ['error' => $e->getMessage()]);
            throw new CustomerServiceUnavailableException('Customer service is unreachable.', 0, $e);
        }

        if (!$response->successful()) {
            Log::error('customer-service request failed', [
                'status' => $response->status(),
                'body' => mb_substr($response->body(), 0, 500),
            ]);
            throw new CustomerServiceUnavailableException('Customer service request failed.', $response->status());
        }

        return $response;
    }

    private function url(string $path): string
    {
        return rtrim((string) config('services.customer.url'), '/') . $path;
    }
}
