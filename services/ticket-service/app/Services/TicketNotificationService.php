<?php

namespace App\Services;

use App\Events\TicketChanged;
use App\Jobs\DispatchNotificationJob;
use App\Mail\TicketNotificationMail;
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
     * Execute a deferred status notification via CustomerStatusNotifier inside the queue worker.
     */
    public function dispatchStatusNotification(
        int $ticketId,
        string $label,
        string $startedAt,
        int $actorId = 0,
        ?string $previousLabel = null
    ): void {
        app(CustomerStatusNotifier::class)->send($ticketId, $label, $startedAt, $actorId, $previousLabel);
    }

    /**
     * Queue (or run immediately when already inside a worker) a ticket reminder in-app + email.
     */
    public function sendReminderNotification(
        int $empId,
        int $ticketId,
        string $ticketTitle,
        string $notificationTitle,
        string $notificationDesc,
        array $notificationData,
        string $slaStatus,
        ?string $dueAt,
        string $customMessage
    ): void {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, func_get_args());
            return;
        }

        $now = now();
        try {
            DB::table('notifications')->insert([
                'recipient_id'   => $empId,
                'recipient_type' => 'employee',
                'title'          => $notificationTitle,
                'message'        => $notificationDesc,
                'ticket_id'      => $ticketId,
                'data'           => json_encode($notificationData),
                'is_read'        => false,
                'created_at'     => $now,
                'updated_at'     => $now,
            ]);
        } catch (\Throwable $e) {
            Log::warning("Failed to insert in-app reminder notification for employee {$empId}: " . $e->getMessage());
        }

        try {
            $assignedEmp = DB::table('employees')->where('emp_id', $empId)->first();
            if ($assignedEmp && !empty($assignedEmp->email)) {
                $configServiceUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
                $portalUrl = rtrim((string) env('EMPLOYEE_PORTAL_URL', env('EMPLOYEE_FRONTEND_URL', 'http://localhost:5006/ticketing')), '/');
                Http::timeout(5)
                    ->withHeaders(['X-Internal-Token' => (string) env('INTERNAL_TOKEN', '')])
                    ->post("{$configServiceUrl}/api/email/dispatch", [
                        'to' => $assignedEmp->email,
                        'subject' => "[Reminder] Action Pending: Ticket #{$ticketId} - {$ticketTitle}",
                        'html' => "<p>Hello {$assignedEmp->first_name},</p><p>Customer Service has sent a reminder regarding <strong>Ticket #{$ticketId}: {$ticketTitle}</strong>.</p><p><strong>Current SLA Status:</strong> {$slaStatus}</p>"
                            . ($dueAt ? "<p><strong>Due Date:</strong> {$dueAt}</p>" : '')
                            . ($customMessage !== '' ? "<p><strong>Message:</strong> \"{$customMessage}\"</p>" : '')
                            . "<p><a href=\"{$portalUrl}/employee/history/{$ticketId}\">Click here to view the ticket</a>.</p>",
                    ]);
            }
        } catch (\Throwable $e) {
            Log::info('Email reminder dispatch bypassed or failed: ' . $e->getMessage());
        }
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
            'ticket_assigned', 'ticket_escalated', 'escalation_step_up_reminder', 'escalation_stepped_up' => 'escalation_delegation',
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
     * Read directly from the database so updates in configuration-service take effect immediately
     * across services without waiting on mismatched cache prefixes.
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

    /**
     * Check whether in-app notifications are enabled in user preferences.
     */
    private function isInAppEnabledFor(int $recipientId, string $recipientType): bool
    {
        if ($recipientType === 'client') {
            return $this->clientAllows($recipientId, 'notify_in_app');
        }

        $prefKey = $recipientType === 'employee' ? "employee:notification_preferences:{$recipientId}" : null;

        if (!$prefKey) {
            return true;
        }

        try {
            $prefs = \Illuminate\Support\Facades\Cache::store('redis')->get($prefKey);
        } catch (\Throwable $e) {
            $prefs = null;
        }
        if (!$prefs) {
            $prefs = \Illuminate\Support\Facades\Cache::get($prefKey);
        }

        if ($prefs && isset($prefs['in_app']) && $prefs['in_app'] === false) {
            return false;
        }

        return true;
    }

    /**
     * Bulk-insert in-app notifications for multiple recipients in a single query.
     *
     * @param array<int, array{id: int, type: string}> $recipients
     */
    public function notifyRecipientsBulk(
        array $recipients,
        string $title,
        string $message,
        ?int $ticketId = null,
        ?array $data = null,
        ?string $alertKey = null
    ): void {
        if (empty($recipients)) {
            return;
        }

        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$recipients, $title, $message, $ticketId, $data, $alertKey]);
            return;
        }

        $key = $alertKey ?? $this->inferAlertKey($title);
        $channel = $this->getDeliveryChannel($key);

        if ($channel === 'email') {
            Log::info("In-app notifications for alert [{$key}] skipped due to 'email only' delivery channel setting.");
            return;
        }

        $payloadData = $data ?? [];
        $payloadData['type'] = $payloadData['type'] ?? $key;
        $encodedData = json_encode($payloadData);
        $now = now();

        $rows = [];
        foreach ($recipients as $r) {
            $recipientId = (int) $r['id'];
            $recipientType = (string) $r['type'];
            if (!$this->isInAppEnabledFor($recipientId, $recipientType)) {
                continue;
            }
            $rows[] = [
                'recipient_id'   => $recipientId,
                'recipient_type' => $recipientType,
                'title'          => $title,
                'message'        => $message,
                'ticket_id'      => $ticketId,
                'data'           => $encodedData,
                'is_read'        => false,
                'created_at'     => $now,
                'updated_at'     => $now,
            ];
        }

        if (!empty($rows)) {
            DB::table('notifications')->insert($rows);
        }
    }

    /**
     * Persist an in-app notification in the database.
     * Respects the configured delivery channel; skips insertion if channel is 'email' only.
     */
    public function notifyRecipient(
        int $recipientId,
        string $recipientType,
        string $title,
        string $message,
        ?int $ticketId = null,
        ?array $data = null,
        ?string $alertKey = null
    ): void {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$recipientId, $recipientType, $title, $message, $ticketId, $data, $alertKey]);
            return;
        }

        $key = $alertKey ?? $this->inferAlertKey($title);
        $channel = $this->getDeliveryChannel($key);

        // If configured as 'email' only, skip in-app notification insertion
        if ($channel === 'email') {
            Log::info("In-app notification for alert [{$key}] skipped due to 'email only' delivery channel setting.");
            return;
        }

        // TS005: If recipient is a client, verify that in-app alerts are enabled in customer preferences
        if ($recipientType === 'client' && !$this->clientAllows($recipientId, 'notify_in_app')) {
            Log::info("In-app notification for client [{$recipientId}] skipped due to customer preferences.");
            return;
        }

        // Check employee notification preferences if recipient is an employee
        if ($recipientType === 'employee') {
            try {
                $empPrefs = \Illuminate\Support\Facades\Cache::store('redis')->get("employee:notification_preferences:{$recipientId}");
            } catch (\Throwable $e) {
                $empPrefs = null;
            }
            if (!$empPrefs) {
                $empPrefs = \Illuminate\Support\Facades\Cache::get("employee:notification_preferences:{$recipientId}");
            }
            if ($empPrefs && isset($empPrefs['in_app']) && $empPrefs['in_app'] === false) {
                Log::info("In-app notification for employee [{$recipientId}] skipped due to employee preferences.");
                return;
            }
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
     * Resolves concrete recipients for a given alert event at send time.
     * Evaluates active routing configuration from TicketConfigurationService (cached in Redis).
     *
     * HARD-CODED INVARIANT: system_alert is explicitly locked to Super Admin
     * and will NEVER route to other roles or configurable scopes.
     */
    public function resolveRecipientsForAlert(string $alertKey, ?int $ticketId = null, array $context = []): array
    {
        // 1. HARD-CODED DISPATCH: system_alert ALWAYS and ONLY routes to Super Admin
        if ($alertKey === 'system_alert') {
            $superAdminIds = DB::table('employees')
                ->whereRaw('LOWER(REPLACE(role, " ", "")) = ?', ['superadmin'])
                ->pluck('emp_id')
                ->all();

            return array_map(fn($id) => ['id' => (int) $id, 'type' => 'employee'], $superAdminIds);
        }

        // 2. Fetch routing configuration from configuration-service / Redis
        $routing = TicketConfigurationService::getRoutingConfig();
        $tokens = $routing[$alertKey] ?? (TicketConfigurationService::DEFAULT_ROUTING[$alertKey] ?? ['role_cs']);

        $recipients = [];
        $excludeUserId = $context['exclude_user_id'] ?? null;
        $excludeUserType = $context['exclude_user_type'] ?? 'employee';

        $ticket = null;
        if ($ticketId) {
            $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        }

        foreach ($tokens as $token) {
            // Dynamic Contextual: Assigned Employee(s)
            if ($token === 'contextual_assigned' && $ticketId) {
                $assignedIds = DB::table('ticket_assignments')
                    ->where('ticket_ID', $ticketId)
                    ->where('assignment_status', '!=', 'department_closed')
                    ->pluck('employee_ID')
                    ->map(fn($id) => (int) $id)
                    ->all();

                if (!empty($ticket?->assigned_to)) {
                    $assignedIds[] = (int) $ticket->assigned_to;
                }

                foreach (array_unique($assignedIds) as $empId) {
                    if ($excludeUserId && $excludeUserType === 'employee' && (int) $empId === (int) $excludeUserId) {
                        continue;
                    }
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }

            // Dynamic Contextual: Requester / Creator
            elseif ($token === 'contextual_requester' && $ticket) {
                if (!empty($ticket->is_internal) && !empty($ticket->requested_by)) {
                    $reqId = (int) $ticket->requested_by;
                    if (!($excludeUserId && $excludeUserType === 'employee' && $reqId === (int) $excludeUserId)) {
                        $recipients[] = ['id' => $reqId, 'type' => 'employee'];
                    }
                } elseif (!empty($ticket->created_by)) {
                    $actorClientId = ($excludeUserId && $excludeUserType === 'client') ? (int) $excludeUserId : null;
                    foreach ($this->customerRecipientIds((int) $ticket->ticket_ID, (int) $ticket->created_by, $actorClientId) as $cId) {
                        if ($cId !== $actorClientId) {
                            $recipients[] = ['id' => $cId, 'type' => 'client'];
                        }
                    }
                }
            }

            // Static Role: Customer Service
            elseif ($token === 'role_cs') {
                $csIds = DB::table('employees')
                    ->whereRaw('LOWER(role) IN (?, ?, ?, ?, ?)', ['customer service', 'cs', 'customer support', 'head of cs', 'head of customer service'])
                    ->pluck('emp_id')
                    ->all();

                foreach ($csIds as $empId) {
                    if ($excludeUserId && $excludeUserType === 'employee' && (int) $empId === (int) $excludeUserId) {
                        continue;
                    }
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }

            // Static Role: Service Engineers / Technicians
            elseif ($token === 'role_service') {
                $serviceIds = DB::table('employees')
                    ->whereRaw('LOWER(role) IN (?, ?, ?)', ['service', 'service engineer', 'technician'])
                    ->pluck('emp_id')
                    ->all();

                foreach ($serviceIds as $empId) {
                    if ($excludeUserId && $excludeUserType === 'employee' && (int) $empId === (int) $excludeUserId) {
                        continue;
                    }
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }

            // Static Role: IT Admin
            elseif ($token === 'role_it_admin') {
                $itIds = DB::table('employees')
                    ->whereRaw('LOWER(role) IN (?, ?, ?)', ['it admin', 'it_admin', 'it administrator'])
                    ->pluck('emp_id')
                    ->all();

                foreach ($itIds as $empId) {
                    if ($excludeUserId && $excludeUserType === 'employee' && (int) $empId === (int) $excludeUserId) {
                        continue;
                    }
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }

            // Static Role: Super Admin
            elseif ($token === 'role_superadmin') {
                $adminIds = DB::table('employees')
                    ->whereRaw('LOWER(REPLACE(role, " ", "")) = ?', ['superadmin'])
                    ->pluck('emp_id')
                    ->all();

                foreach ($adminIds as $empId) {
                    if ($excludeUserId && $excludeUserType === 'employee' && (int) $empId === (int) $excludeUserId) {
                        continue;
                    }
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }

            // Dynamic Department: dept_{id}
            elseif (str_starts_with($token, 'dept_')) {
                $deptId = (int) substr($token, 5);
                $deptEmpIds = DB::table('employees')
                    ->where('department_id', $deptId)
                    ->pluck('emp_id')
                    ->all();

                foreach ($deptEmpIds as $empId) {
                    if ($excludeUserId && $excludeUserType === 'employee' && (int) $empId === (int) $excludeUserId) {
                        continue;
                    }
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }
        }

        // Deduplicate recipients by type + id
        $unique = [];
        foreach ($recipients as $r) {
            $key = $r['type'] . ':' . $r['id'];
            $unique[$key] = $r;
        }

        return array_values($unique);
    }

    /**
     * Dispatch alert notifications across configured channels to resolved recipients at send time.
     */
    public function dispatchAlert(
        string $alertKey,
        string $title,
        string $message,
        ?int $ticketId = null,
        array $data = [],
        array $context = []
    ): void {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$alertKey, $title, $message, $ticketId, $data, $context]);
            return;
        }

        $recipients = $this->resolveRecipientsForAlert($alertKey, $ticketId, $context);
        if (empty($recipients)) {
            return;
        }

        // 1. In-app notifications in a single bulk insert
        $this->notifyRecipientsBulk(
            $recipients,
            $title,
            $message,
            $ticketId,
            $data,
            $alertKey
        );

        // 2. Email notifications (skip if delivery channel is in_app only)
        if (!$ticketId || $this->getDeliveryChannel($alertKey) === 'in_app') {
            return;
        }

        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();
        $ticketTitle = $ticket->title ?? '';
        $ticketNumber = $ticket->ticket_number ?? null;
        $categoryName = $ticket && $ticket->problem_category_ID
            ? (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '')
            : '';
        $priorityName = $ticket
            ? (DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '')
            : '';

        $empIds = array_values(array_unique(array_map(
            fn ($r) => (int) $r['id'],
            array_filter($recipients, fn ($r) => $r['type'] === 'employee')
        )));
        $employeesById = !empty($empIds)
            ? DB::table('employees')->whereIn('emp_id', $empIds)->get()->keyBy('emp_id')
            : collect();

        foreach ($recipients as $r) {
            if ($r['type'] === 'employee') {
                $this->sendTicketEmail(
                    (int) $r['id'],
                    $title,
                    $message,
                    $ticketId,
                    $ticketTitle,
                    $categoryName,
                    $priorityName,
                    $alertKey,
                    $data,
                    $employeesById->get((int) $r['id']),
                    $ticketNumber
                );
            } else {
                $this->sendCustomerEmail(
                    (int) $r['id'],
                    $title,
                    $message,
                    $ticketId,
                    $ticketTitle,
                    $categoryName,
                    $priorityName,
                    $alertKey,
                    $data
                );
            }
        }
    }

    /**
     * Notify all customer service employees.
     */
    public function notifyCS(string $title, string $message, ?int $ticketId = null, ?array $data = null, ?int $excludeUserId = null, ?string $alertKey = null): void
    {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$title, $message, $ticketId, $data, $excludeUserId, $alertKey]);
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
            $this->notifyRecipient((int)$csEmpId, 'employee', $title, $message, $ticketId, $data, $alertKey ?? 'reassignment');
        }
    }

    /**
     * Notify Super Administrators (for critical background failures or system alerts).
     */
    public function notifySuperAdmin(string $title, string $message, ?array $data = null): void
    {
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$title, $message, $data]);
            return;
        }

        $admins = DB::table('employees')
            ->whereRaw('LOWER(role) IN (?, ?, ?, ?)', ['super admin', 'superadmin', 'admin', 'administrator'])
            ->pluck('emp_id');

        foreach ($admins as $empId) {
            $this->notifyRecipient((int) $empId, 'employee', $title, $message, null, $data, 'system_alert');
        }
    }

    /**
     * The hospital accounts a customer notification about this ticket goes to: the addressed
     * customer (normally the creator) plus every account of the creator's hospital with a customer
     * event on the ticket. Inactive accounts are skipped, and so is the acting account, except the
     * addressed customer, who is notified as before. When the hospital lookup fails only the
     * addressed customer is notified.
     *
     * @return array<int, int>
     */
    public function customerRecipientIds(int $ticketId, int $customerId, ?int $actorClientId = null): array
    {
        $active = app(HospitalScope::class)->activeMemberIds($customerId);

        $ids = in_array($customerId, $active, true) ? [$customerId] : [];

        $participants = DB::table('ticket_audit_logs')
            ->where('ticket_ID', $ticketId)
            ->whereIn('actor_type', ['customer', 'client'])
            ->where('action_by_ID', '>', 0)
            ->distinct()
            ->pluck('action_by_ID');

        foreach ($participants as $id) {
            $id = (int) $id;
            if ($id !== $customerId && $id !== $actorClientId && in_array($id, $active, true)) {
                $ids[] = $id;
            }
        }

        return array_values(array_unique($ids));
    }

    /** The authenticated customer making this request, if any, so they are not notified of their own action. */
    private function actingClientId(): ?int
    {
        try {
            $user = request()?->user();
        } catch (\Throwable $e) {
            return null;
        }

        return $user instanceof \App\Models\Client ? (int) $user->id : null;
    }

    /**
     * Notify customer (and requested_by employee if internal).
     */
    public function notifyCustomer(int $customerId, string $title, string $message, ?int $ticketId = null, ?array $data = null, ?string $alertKey = null, ?int $actorClientId = null): void
    {
        $actorClientId = $actorClientId ?? $this->actingClientId();
        if (!$this->dispatchingSync) {
            $this->dispatchAsyncMethod(__FUNCTION__, [$customerId, $title, $message, $ticketId, $data, $alertKey, $actorClientId]);
            return;
        }

        $ticket = $ticketId
            ? DB::table('tickets')->where('ticket_ID', $ticketId)->first(['requested_by', 'is_internal'])
            : null;

        // Internal tickets store a placeholder client in created_by; the real requester is requested_by.
        if (!$ticket || empty($ticket->is_internal)) {
            $actingId = $actorClientId ?? $this->actingClientId();
            $clientIds = $ticketId
                ? $this->customerRecipientIds($ticketId, $customerId, $actingId)
                : [$customerId];
            $recipients = array_map(fn ($id) => ['id' => (int) $id, 'type' => 'client'], $clientIds);
            $this->notifyRecipientsBulk($recipients, $title, $message, $ticketId, $data, $alertKey);
        }

        if ($ticket && $ticket->requested_by) {
            $this->notifyRecipient((int)$ticket->requested_by, 'employee', $title, $message, $ticketId, $data, $alertKey);
        }
    }

    /**
     * Load category and priority display names for a ticket's email templates.
     *
     * @return array{category: string, priority: string}
     */
    public function ticketEmailContext(object $ticket): array
    {
        $category = !empty($ticket->problem_category_ID)
            ? (string) (DB::table('problem_categories')->where('problem_category_ID', $ticket->problem_category_ID)->value('category_name') ?? '')
            : '';
        $priority = (string) (DB::table('ticket_priorities')->where('priority_ID', $ticket->priority_ID ?? 1)->value('priority_name') ?? '');

        return ['category' => $category, 'priority' => $priority];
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
            Log::warning("Configuration-service template dispatch-event failed: {$e->getMessage()}");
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
        array $extraData = [],
        ?object $prefetchedEmployee = null,
        ?string $prefetchedTicketNumber = null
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
                null,
                $prefetchedTicketNumber,
            ]);
            return;
        }

        $employee = $prefetchedEmployee ?? DB::table('employees')->where('emp_id', $empId)->first();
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

        // Check employee notification preferences
        try {
            $empPrefs = \Illuminate\Support\Facades\Cache::store('redis')->get("employee:notification_preferences:{$empId}");
        } catch (\Throwable $e) {
            $empPrefs = null;
        }
        if (!$empPrefs) {
            $empPrefs = \Illuminate\Support\Facades\Cache::get("employee:notification_preferences:{$empId}");
        }
        if ($empPrefs && isset($empPrefs['email']) && $empPrefs['email'] === false) {
            Log::info("Employee email notification for employee [{$empId}] skipped due to employee preferences.");
            return;
        }

        $savedNumber = $prefetchedTicketNumber ?? DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_number');
        $ticketRef = $savedNumber ?: ('TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT));
        $employeeBaseUrl = env('EMPLOYEE_PORTAL_URL', env('EMPLOYEE_FRONTEND_URL', 'http://localhost:5006/ticketing'));
        $ticketLink = rtrim($employeeBaseUrl, '/') . "/machine";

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
            $mailable = new TicketNotificationMail(
                $subject,
                $message,
                $ticketRef,
                $ticketTitle,
                $category,
                $priority,
                $ticketLink,
                trim(($employee->first_name ?? '') . ' ' . ($employee->last_name ?? ''))
            );
            $this->dispatchEmail($employee->email, $mailable, $alertKey);
        } catch (\Exception $e) {
            Log::warning("Failed to send ticket email to {$employee->email}: {$e->getMessage()}");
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
        array $extraData = [],
        ?int $actorClientId = null
    ): void {
        $actorClientId = $actorClientId ?? $this->actingClientId();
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
                $actorClientId,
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

        foreach ($this->customerRecipientIds($ticketId, $customerId, $actorClientId ?? $this->actingClientId()) as $clientId) {
            $this->sendCustomerEmailTo($clientId, $subject, $message, $ticketId, $ticketTitle, $category, $priority, $eventKey, $extraData);
        }
    }

    /** Emails one customer account about a ticket, honoring its delivery channel and preferences. */
    private function sendCustomerEmailTo(
        int $customerId,
        string $subject,
        string $message,
        int $ticketId,
        string $ticketTitle,
        string $category,
        string $priority,
        ?string $eventKey,
        array $extraData
    ): void {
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

        // TS005: Verify customer has not disabled email notifications in preferences
        if (isset($client->notify_email) && !$client->notify_email) {
            Log::info("Customer email notification for client [{$customerId}] skipped due to customer preferences.");
            return;
        }

        $savedNumber = DB::table('tickets')->where('ticket_ID', $ticketId)->value('ticket_number');
        $ticketRef = $savedNumber ?: ('TKT-' . str_pad((string) $ticketId, 4, '0', STR_PAD_LEFT));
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
            $mailable = new TicketNotificationMail(
                $subject,
                $message,
                $ticketRef,
                $ticketTitle,
                $category,
                $priority,
                $ticketLink,
                (string) ($client->client_name ?? '')
            );
            $this->dispatchEmail($client->email, $mailable, $alertKey);
        } catch (\Exception $e) {
            Log::warning("Failed to send customer email to {$client->email}: {$e->getMessage()}");
        }
    }

    /**
     * Dispatches email via configuration-service (Brevo API), falling back to the Brevo SMTP
     * relay (Laravel Mail) on timeout, connection error, non 2xx, or a 2xx with status=error (spec 0040).
     */
    protected function dispatchEmail(string $recipientEmail, TicketNotificationMail $mailable, ?string $alertKey = null): void
    {
        $key = $alertKey ?? $this->inferAlertKey($mailable->subject ?? '');
        $channel = $this->getDeliveryChannel($key);
        if ($channel === 'in_app') {
            Log::info("Ticket notification email [{$key}] skipped due to 'in_app only' delivery channel setting.");
            return;
        }

        try {
            $configUrl = env('CONFIGURATION_SERVICE_URL', 'http://configuration-service:8000');
            $response = Http::timeout(6)->withHeaders(['X-Internal-Token' => (string) env('INTERNAL_TOKEN', '')])->retry(3, 100, null, false)->post("{$configUrl}/api/email/dispatch", [
                'to' => $recipientEmail,
                'subject' => $mailable->subject ?? 'Ticket Notification',
                'html' => $mailable->render(),
                'alert_key' => $key,
                'category' => 'notification',
            ]);

            if ($response->successful() && $response->json('status') !== 'error') {
                Log::info("Ticket notification email [{$key}] handled by configuration-service (status: " . ($response->json('status') ?? 'success') . ')');
                return;
            }

            $reason = 'HTTP ' . $response->status() . ($response->json('error') ? ': ' . $response->json('error') : '');
        } catch (\Throwable $e) {
            $reason = class_basename($e) . ': ' . $e->getMessage();
        }

        $at = strrpos($recipientEmail, '@');
        Log::warning('Email sent through SMTP backup because configuration-service failed', [
            'service' => 'ticket-service',
            'recipient_domain' => $at === false ? 'unknown' : strtolower(substr($recipientEmail, $at + 1)),
            'category' => 'notification',
            'reason' => $reason,
        ]);

        Mail::to($recipientEmail)->send($mailable);
    }

    /**
     * Broadcast ticket lifecycle changes over Laravel Reverb WebSockets.
     */
    public function broadcastTicketChange(string $action, int $ticketId, array $payload = []): void
    {
        $ticket = DB::table('tickets')->where('ticket_ID', $ticketId)->first();

        $fullTicket = null;
        if ($ticketId > 0) {
            if (isset($payload['ticket'])) {
                $fullTicket = $payload['ticket'];
            } else {
                try {
                    $fullTicket = app(TicketService::class)->getFullTicketDetails($ticketId);
                } catch (\Throwable $e) {
                    $fullTicket = null;
                }
            }
        }

        $assignedEmpIds = [];
        if ($ticketId > 0) {
            $assignedEmpIds = DB::table('ticket_assignments')
                ->where('ticket_ID', $ticketId)
                ->where('assignment_status', '!=', 'department_closed')
                ->pluck('employee_ID')
                ->map(fn($id) => (int)$id)
                ->all();
        }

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
    }
}
