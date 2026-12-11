<?php

namespace App\Services;

use App\Events\TicketChanged;
use App\Jobs\DispatchNotificationJob;
use App\Mail\TicketNotificationMail;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;

class TicketNotificationService
{
    private bool $dispatchingSync = false;

    /**
     * Execute notification calls directly without re-queueing (used inside queue jobs).
     */
    public function runSynchronously(callable $callback): mixed
    {
        $previous = $this->dispatchingSync;
        $this->dispatchingSync = true;
        try {
            return $callback();
        } finally {
            $this->dispatchingSync = $previous;
        }
    }

    /**
     * Queue (or defer after HTTP response when no queue worker container is enabled) a notification job.
     */
    private function dispatchAsyncMethod(string $method, array $args): void
    {
        $useQueueWorker = filter_var(env('NOTIFICATION_USE_QUEUE', false), FILTER_VALIDATE_BOOLEAN);
        if (app()->runningUnitTests() || $useQueueWorker) {
            DispatchNotificationJob::dispatch($method, $args);
            return;
        }

        DispatchNotificationJob::dispatchAfterResponse($method, $args);
    }
    /**
     * Get user ID and user type (client or employee) from the incoming request.
     */
    public function getRecipientInfo(Request $request): array
    {
        $user = $request->user();
        if (!$user) {
            return [null, null];
        }
        if ($user instanceof \App\Models\Client) {
            return [$user->id, 'client'];
        }
        return [$user->emp_id, 'employee'];
    }

    /**
     * Maps subject/title to an alert type key for channel lookup.
     */
    public function inferAlertKey(string $text): string
    {
        $normalized = strtolower($text);
        if (str_contains($normalized, 'reassign')) return 'reassignment';
        if (str_contains($normalized, 'overdue') || str_contains($normalized, 'breach') || str_contains($normalized, 'sla')) return 'overdue_sla_breach';
        if (
            str_contains($normalized, 'status') ||
            str_contains($normalized, 'hold') ||
            str_contains($normalized, 'resum') ||
            str_contains($normalized, 'cancel') ||
            str_contains($normalized, 'discard') ||
            str_contains($normalized, 'reclassif') ||
            str_contains($normalized, 'classification') ||
            str_contains($normalized, 'updat') ||
            str_contains($normalized, 'resolv') ||
            str_contains($normalized, 'close') ||
            str_contains($normalized, 'reopen') ||
            str_contains($normalized, 'reject') ||
            str_contains($normalized, 'approv') ||
            str_contains($normalized, 'complet') ||
            str_contains($normalized, 'proof') ||
            // Progress on an existing ticket. Without these, "Ticket Accepted" or "New Remark Added"
            // fell through to the New Ticket channel and was emailed even with Status Update set to in-app only.
            str_contains($normalized, 'accept') ||
            str_contains($normalized, 'progress') ||
            str_contains($normalized, 'pending') ||
            str_contains($normalized, 'remark') ||
            str_contains($normalized, 'internal note')
        ) return 'status_update';
        if (str_contains($normalized, 'escalat') || str_contains($normalized, 'delegat') || str_contains($normalized, 'assign') || str_contains($normalized, 'rout') || str_contains($normalized, 'returned to cs')) return 'escalation_delegation';
        if (str_contains($normalized, 'message') || str_contains($normalized, 'chat')) return 'new_message';
        if (str_contains($normalized, 'system') || str_contains($normalized, 'critical')) return 'system_alert';
        if (str_contains($normalized, 'creat') || str_contains($normalized, 'new')) return 'new_ticket';
        return 'new_ticket';
    }

    /**
     * Maps email template event key to delivery channel alert key.
     */
    public function mapEventKeyToAlertKey(?string $eventKey): ?string
    {
        if (!$eventKey) return null;
        return match ($eventKey) {
            'ticket_created' => 'new_ticket',
            'ticket_assigned', 'ticket_escalated', 'ticket_department_routed' => 'escalation_delegation',
            'ticket_status_changed', 'ticket_resolved', 'ticket_closed' => 'status_update',
            'new_message' => 'new_message',
            'sla_breach_warning', 'overdue_sla_breach' => 'overdue_sla_breach',
            'reassignment' => 'reassignment',
            'system_alert' => 'system_alert',
            default => null,
        };
    }

    /**
     * Looks up the configured delivery channel ('email', 'in_app', 'both') for an alert key.
     */
    public function getDeliveryChannel(?string $alertKey): string
    {
        if (!$alertKey) {
            return 'both';
        }

        try {
            $channel = DB::table('notification_channels')->where('alert_key', $alertKey)->value('channel');
            if ($channel && in_array($channel, ['email', 'in_app', 'both'], true)) {
                return $channel;
            }
        } catch (\Throwable $e) {
            // Default to 'both' if table is unavailable
        }

        return 'both';
    }

    /**
     * Persist an in-app notification in the database.
     * Respects the configured delivery channel; skips insertion if channel is 'email' only.
     */
    /**
     * Whether a customer allows a channel. customer-service stores the choice on the clients row
     * (notify_email, notify_in_app); this only reads it. A missing row or column means the
     * customer never opted out, so the channel stays on.
     */
    private function clientAllows(int $clientId, string $column): bool
    {
        try {
            $row = DB::table('clients')->where('id', $clientId)->first();
        } catch (\Throwable $e) {
            return true;
        }

        return !$row || !isset($row->{$column}) || (bool) $row->{$column};
    }

    public function notifyRecipient(
        int $recipientId,
        string $recipientType,
        string $title,
        string $message,
        ?int $ticketId = null,
        ?array $data = null,
        ?string $alertKey = null,
        bool $forceInApp = false
    ): void {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$recipientId, $recipientType, $title, $message, $ticketId, $data, $alertKey, $forceInApp]);
            return;
        }

        $key = $alertKey ?? $this->inferAlertKey($title);
        $channel = $this->getDeliveryChannel($key);

        // If configured as 'email' only, skip in-app notification insertion.
        // $forceInApp overrides this for notices staff must act on (e.g. a reassignment
        // request awaiting the CS decision), which must always reach the in-app bell.
        if ($channel === 'email' && !$forceInApp) {
            Log::info("In-app notification for alert [{$key}] skipped due to 'email only' delivery channel setting.");
            return;
        }

        if ($recipientType === 'client' && !$this->clientAllows($recipientId, 'notify_in_app')) {
            Log::info("In-app notification for client [{$recipientId}] skipped due to customer preferences.");
            return;
        }

        // notifications.type is generated from data->type, so every row carries one: a caller's
        // specific event type wins, otherwise the alert key this notification was routed under.
        $data = $data ?? [];
        $data['type'] = $data['type'] ?? $key;

        DB::table('notifications')->insert([
            'recipient_id'   => $recipientId,
            'recipient_type' => $recipientType,
            'title'          => $title,
            'message'        => $message,
            'ticket_id'      => $ticketId,
            'data'           => json_encode($data),
            'is_read'        => false,
            'created_at'     => now(),
            'updated_at'     => now(),
        ]);
    }

    /**
     * Notify all customer service employees.
     */
    public function notifyCS(string $title, string $message, ?int $ticketId = null, ?array $data = null, ?int $excludeUserId = null, ?string $alertKey = null, bool $forceInApp = false): void
    {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$title, $message, $ticketId, $data, $excludeUserId, $alertKey, $forceInApp]);
            return;
        }

        $csUsers = DB::table('employees')
            ->where(function ($q) {
                $q->whereRaw('LOWER(role) IN (?, ?, ?, ?, ?, ?)', [
                    'customer service',
                    'cs',
                    'customer support',
                    'head of cs',
                    'head of customer service',
                    'cs_manager'
                ])
                ->orWhereRaw('LOWER(department) IN (?, ?)', [
                    'customer service',
                    'customer support'
                ]);
            })
            ->pluck('emp_id');

        foreach ($csUsers as $csEmpId) {
            if ($excludeUserId !== null && (int) $csEmpId === $excludeUserId) {
                continue;
            }
            $this->notifyRecipient((int)$csEmpId, 'employee', $title, $message, $ticketId, $data, $alertKey ?? 'reassignment', $forceInApp);
        }
    }

    /**
     * Notify customer (and requested_by employee if internal).
     */
    public function notifyCustomer(int $customerId, string $title, string $message, ?int $ticketId = null, ?array $data = null, ?string $alertKey = null): void
    {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$customerId, $title, $message, $ticketId, $data, $alertKey]);
            return;
        }

        $ticket = $ticketId
            ? DB::table('tickets')->where('ticket_ID', $ticketId)->first(['requested_by', 'is_internal'])
            : null;

        // Internal tickets store a placeholder client in created_by; the real requester is requested_by.
        if (!$ticket || empty($ticket->is_internal)) {
            $this->notifyRecipient($customerId, 'client', $title, $message, $ticketId, $data, $alertKey);
        }

        if ($ticket && $ticket->requested_by) {
            $this->notifyRecipient((int)$ticket->requested_by, 'employee', $title, $message, $ticketId, $data, $alertKey);
        }
    }

    /**
     * Maps subject/action to an event template key.
     */
    protected function inferEventKey(string $subject): ?string
    {
        $normalized = strtolower($subject);
        if (str_contains($normalized, 'created')) return 'ticket_created';
        if (str_contains($normalized, 'escalat')) return 'ticket_escalated';
        if (str_contains($normalized, 'resolved')) return 'ticket_resolved';
        if (str_contains($normalized, 'closed')) return 'ticket_closed';
        if (
            str_contains($normalized, 'status') ||
            str_contains($normalized, 'hold') ||
            str_contains($normalized, 'resum') ||
            str_contains($normalized, 'cancel') ||
            str_contains($normalized, 'discard') ||
            str_contains($normalized, 'reopen') ||
            str_contains($normalized, 'reclassif') ||
            str_contains($normalized, 'classification') ||
            str_contains($normalized, 'updat') ||
            str_contains($normalized, 'reject') ||
            str_contains($normalized, 'approv')
        ) return 'ticket_status_changed';
        if (str_contains($normalized, 'assign')) return 'ticket_assigned';
        if (str_contains($normalized, 'message')) return 'new_message';
        if (str_contains($normalized, 'sla') || str_contains($normalized, 'overdue') || str_contains($normalized, 'breach')) return 'sla_breach_warning';
        return null;
    }


    /**
     * Fills ticket_status / previous_status for status templates when the caller did not pass them,
     * so the email never shows a guessed status. The new status comes from the change message
     * ("from \"X\" to \"Y\"" or "updated to \"Y\"") or the ticket's current row.
     */
    protected function withStatusData(int $ticketId, string $message, array $data): array
    {
        if (preg_match('/from\s+"([^"]+)"\s+to\s+"([^"]+)"/i', $message, $m)) {
            $data['previous_status'] = $data['previous_status'] ?? $m[1];
            $data['ticket_status'] = $data['ticket_status'] ?? $m[2];
        } elseif (preg_match('/updated to\s+"([^"]+)"/i', $message, $m)) {
            $data['ticket_status'] = $data['ticket_status'] ?? $m[1];
        }

        if (empty($data['ticket_status'])) {
            $current = DB::table('tickets')
                ->join('ticket_statuses', 'ticket_statuses.ticket_status_ID', '=', 'tickets.ticket_status_ID')
                ->where('tickets.ticket_ID', $ticketId)
                ->value('ticket_statuses.status_name');
            if ($current) {
                $data['ticket_status'] = $current;
            }
        }

        return $data;
    }

    /**
     * Dispatches a template-driven email via configuration-service.
     */
    public function dispatchTemplateEmail(string $recipientEmail, ?string $eventKey, array $data = []): bool
    {
        if (!$eventKey) {
            return false;
        }

        $alertKey = $this->mapEventKeyToAlertKey($eventKey);
        $channel = $this->getDeliveryChannel($alertKey);
        if ($channel === 'in_app') {
            Log::info("Template email dispatch [{$eventKey}] skipped due to 'in_app only' delivery channel setting.");
            return true;
        }

        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $response = Http::timeout(6)->withHeaders(['X-Internal-Token' => (string) env('INTERNAL_TOKEN', '')])->post("{$configUrl}/api/email/dispatch-event", [
                'eventKey' => $eventKey,
                'to'       => $recipientEmail,
                'data'     => $data,
            ]);

            if ($response->successful()) {
                $status = $response->json('status');
                if ($status === 'success' || $status === 'skipped') {
                    Log::info("Event email [{$eventKey}] handled by configuration-service for {$recipientEmail} (status: {$status})");
                    return true;
                }
            }
        } catch (\Throwable $e) {
            Log::warning("Configuration-service template dispatch-event failed, trying direct dispatch then SMTP backup: {$e->getMessage()}");
        }

        return false;
    }

    /**
     * Dispatch email notification to an assigned employee.
     */
    public function sendTicketEmail(
        int $empId,
        string $subject,
        string $message,
        int $ticketId,
        string $ticketTitle,
        string $category,
        string $priority,
        ?string $eventKey = null,
        array $extraData = []
    ): void {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [
                $empId,
                $subject,
                $message,
                $ticketId,
                $ticketTitle,
                $category,
                $priority,
                $eventKey,
                $extraData,
            ]);
            return;
        }

        $employee = DB::table('employees')->where('emp_id', $empId)->first();
        if (!$employee || !$employee->email) {
            return;
        }

        $alertKey = $this->mapEventKeyToAlertKey($eventKey) ?? $this->inferAlertKey($subject);
        $channel = $this->getDeliveryChannel($alertKey);

        // If configured as 'in_app' only, skip email dispatch
        if ($channel === 'in_app') {
            Log::info("Email notification for alert [{$alertKey}] skipped due to 'in_app only' delivery channel setting.");
            return;
        }

        $ticketRef = DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_number')
            ?: ('TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT));
        $employeeBaseUrl = env('EMPLOYEE_PORTAL_URL', env('EMPLOYEE_FRONTEND_URL', 'http://localhost:5006/ticketing'));
        $ticketLink = rtrim($employeeBaseUrl, '/') . '/machine';

        $inferredKey = $eventKey ?? $this->inferEventKey($subject);
        $templateDispatched = $this->dispatchTemplateEmail($employee->email, $inferredKey, array_merge([
            'customer_name'   => ($employee->first_name ?? '') . ' ' . ($employee->last_name ?? ''),
            'agent_name'      => ($employee->first_name ?? '') . ' ' . ($employee->last_name ?? ''),
            'ticket_number'   => $ticketRef,
            'ticket_subject'  => $ticketTitle,
            'ticket_priority' => $priority,
            'ticket_category' => $category,
            'ticket_link'     => $ticketLink,
            'message_preview' => $message,
        ], $this->withStatusData($ticketId, $message, $extraData)));

        if ($templateDispatched) {
            return;
        }

        try {
            // Spec 0040: configuration-service (Brevo API) first, Brevo SMTP relay as backup.
            app(ConfigServiceMailer::class)->send($employee->email, new TicketNotificationMail(
                $subject,
                $message,
                $ticketRef,
                $ticketTitle,
                $category,
                $priority,
                $ticketLink,
                trim(($employee->first_name ?? '') . ' ' . ($employee->last_name ?? ''))
            ), $alertKey, ConfigServiceMailer::CATEGORY_NOTIFICATION);
        } catch (\Throwable $e) {
            Log::warning("Failed to send ticket email to employee {$empId}: {$e->getMessage()}");
        }
    }

    /**
     * Dispatch email notification to a customer.
     */
    public function sendCustomerEmail(
        int $customerId,
        string $subject,
        string $message,
        int $ticketId,
        string $ticketTitle,
        string $category,
        string $priority,
        ?string $eventKey = null,
        array $extraData = []
    ): void {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [
                $customerId,
                $subject,
                $message,
                $ticketId,
                $ticketTitle,
                $category,
                $priority,
                $eventKey,
                $extraData,
            ]);
            return;
        }

        // Internal tickets: email the employee who filed it, never the placeholder client in created_by.
        $internal = DB::table('tickets')->where('ticket_ID', $ticketId)->first(['is_internal', 'requested_by']);
        if ($internal && !empty($internal->is_internal)) {
            if (!empty($internal->requested_by)) {
                $this->sendTicketEmail((int) $internal->requested_by, $subject, $message, $ticketId, $ticketTitle, $category, $priority, $eventKey, $extraData);
            }
            return;
        }

        $client = DB::table('clients')->where('id', $customerId)->first();
        if (!$client || !$client->email) {
            return;
        }

        $alertKey = $this->mapEventKeyToAlertKey($eventKey) ?? $this->inferAlertKey($subject);
        $channel = $this->getDeliveryChannel($alertKey);

        // If configured as 'in_app' only, skip email dispatch
        if ($channel === 'in_app') {
            Log::info("Email notification for alert [{$alertKey}] skipped due to 'in_app only' delivery channel setting.");
            return;
        }

        if (isset($client->notify_email) && !$client->notify_email) {
            Log::info("Customer email notification for client [{$customerId}] skipped due to customer preferences.");
            return;
        }

        $ticketRef = DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_number')
            ?: ('TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT));
        $customerBaseUrl = env('CUSTOMER_PORTAL_URL', env('CUSTOMER_FRONTEND_URL', 'http://localhost:5006'));
        $ticketLink = rtrim($customerBaseUrl, '/') . "/my-tickets?ticketId={$ticketId}";

        $inferredKey = $eventKey ?? $this->inferEventKey($subject);
        $templateDispatched = $this->dispatchTemplateEmail($client->email, $inferredKey, array_merge([
            'customer_name'   => $client->client_name ?? 'Valued Customer',
            'ticket_number'   => $ticketRef,
            'ticket_subject'  => $ticketTitle,
            'ticket_priority' => $priority,
            'ticket_category' => $category,
            'ticket_link'     => $ticketLink,
            'message_preview' => $message,
        ], $this->withStatusData($ticketId, $message, $extraData)));

        if ($templateDispatched) {
            return;
        }

        try {
            // Spec 0040: configuration-service (Brevo API) first, Brevo SMTP relay as backup.
            app(ConfigServiceMailer::class)->send($client->email, new TicketNotificationMail(
                $subject,
                $message,
                $ticketRef,
                $ticketTitle,
                $category,
                $priority,
                $ticketLink,
                (string) ($client->client_name ?? '')
            ), $alertKey, ConfigServiceMailer::CATEGORY_NOTIFICATION);
        } catch (\Throwable $e) {
            Log::warning("Failed to send customer email to client {$customerId}: {$e->getMessage()}");
        }
    }

    /**
     * Broadcast ticket lifecycle changes over Laravel Reverb WebSockets.
     */
    public function broadcastTicketChange(string $action, int $ticketId, array $payload = []): void
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();

        // employee-service has no TicketService; listeners refetch GET /tickets/{id} on this event instead.
        $fullTicket = $payload['ticket'] ?? null;

        $assignedEmpIds = [];
        if ($ticketId > 0) {
            $assignedEmpIds = DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->where('assignment_status', '!=', DepartmentRoutingService::CLOSED_STATUS)
                ->pluck('employee_ID')
                ->map(fn($id) => (int)$id)
                ->all();
        }

        try {
            event(new TicketChanged(array_merge([
                'action' => $action,
                'ticket_ID' => $ticketId,
                'ticketId' => $ticketId,
                'updated_at' => now()->toISOString(),
                'customer_id' => $ticket?->created_by,
                'assigned_to' => $ticket?->assigned_to,
                'employee_ids' => $assignedEmpIds,
                'ticket_status_ID' => $ticket?->ticket_status_ID,
                'ticket' => $fullTicket,
            ], $payload)));
        } catch (\Throwable $e) {
            Log::warning("Failed to broadcast TicketChanged event: " . $e->getMessage());
        }
    }
}
