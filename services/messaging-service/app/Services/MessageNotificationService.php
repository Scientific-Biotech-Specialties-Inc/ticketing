<?php

namespace App\Services;

use App\Events\TicketChanged;
use App\Models\Message;
use App\Services\Mail\ConfigServiceMailer;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Resolves message notification recipients and delivers in-app alerts, emails, and header
 * broadcasts for new chat messages asynchronously via the queue worker.
 */
class MessageNotificationService
{
    public function __construct(
        protected HospitalScope $hospitalScope,
        protected ConfigServiceMailer $mailer
    ) {}

    /**
     * Customer recipients of a chat message on an external ticket: the creator plus every account
     * of the creator's hospital that has posted in this chat. Inactive accounts are skipped.
     *
     * @return array<int, array{id: int, type: string}>
     */
    public function chatClientRecipients(int $ticketId, int $creatorId): array
    {
        $active = $this->hospitalScope->activeMemberIds($creatorId);

        $ids = [$creatorId];
        try {
            $posters = Message::where('ticket_id', $ticketId)
                ->where('sender_type', 'customer')
                ->whereNotNull('sender_id')
                ->get(['sender_id']);
            foreach ($posters as $poster) {
                $ids[] = (int) $poster->sender_id;
            }
        } catch (\Throwable $e) {
            Log::warning('Could not read chat posters for recipients: ' . $e->getMessage());
        }

        $recipients = [];
        foreach (array_unique($ids) as $id) {
            if ($id > 0 && in_array($id, $active, true)) {
                $recipients[] = ['id' => $id, 'type' => 'client'];
            }
        }

        return $recipients;
    }

    public function dispatchNotificationsForMessage(
        int $ticketId,
        int $senderId,
        string $senderName,
        string $senderType,
        string $senderRole,
        string $messageText,
        int $attachmentCount
    ): void {
        try {
            $ticket = DB::connection('mysql')
                ->table('tickets')
                ->where('ticket_ID', $ticketId)
                ->first();

            if (!$ticket) {
                return;
            }

            $recipients = $this->resolveRecipients($ticket, $ticketId, $senderId, $senderType);
            $channel = $this->deliveryChannel();

            $previewText = trim($messageText) !== ''
                ? Str::limit($messageText, 80)
                : ('Sent an attachment' . ($attachmentCount > 1 ? " ({$attachmentCount} files)" : ''));
            $notificationTitle = 'New Message on Ticket #' . $ticketId;
            $notificationBody = $senderName . ': ' . $previewText;

            foreach ($recipients as $recipient) {
                $this->deliverToRecipient(
                    $recipient,
                    $channel,
                    $ticketId,
                    $senderId,
                    $senderName,
                    $senderType,
                    $senderRole,
                    $notificationTitle,
                    $notificationBody,
                    $previewText
                );
            }

            event(new TicketChanged([
                'action' => 'message_sent',
                'ticket_ID' => $ticketId,
                'ticketId' => $ticketId,
                'updated_at' => now()->toISOString(),
                'customer_id' => $ticket->created_by,
                'assigned_to' => $ticket->assigned_to,
                'ticket_status_ID' => $ticket->ticket_status_ID,
            ]));
        } catch (\Throwable $ex) {
            Log::error('Error creating notification for message: ' . $ex->getMessage());
        }
    }

    /**
     * @return array<int, array{id: int, type: string}>
     */
    private function resolveRecipients(object $ticket, int $ticketId, int $senderId, string $senderType): array
    {
        $recipients = [];
        $senderIsRequester = $senderType === 'customer'
            || (!empty($ticket->is_internal) && !empty($ticket->requested_by) && (int) $ticket->requested_by === $senderId && $senderType === 'employee');

        if (!empty($ticket->is_internal) && !empty($ticket->requested_by)) {
            $recipients[] = ['id' => (int) $ticket->requested_by, 'type' => 'employee'];
        } elseif (!empty($ticket->created_by)) {
            array_push($recipients, ...$this->chatClientRecipients($ticketId, (int) $ticket->created_by));
        }

        $assignedEmpIds = [];
        if (!empty($ticket->assigned_to)) {
            $assignedEmpIds[] = (int) $ticket->assigned_to;
        }
        $dbAssigned = DB::connection('mysql')
            ->table('ticket_assignments')
            ->where('ticket_ID', $ticketId)
            ->pluck('employee_ID')
            ->map(fn ($id) => (int) $id)
            ->all();
        $assignedEmpIds = array_unique(array_merge($assignedEmpIds, $dbAssigned));

        foreach ($assignedEmpIds as $empId) {
            $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
        }

        try {
            $historicalStaffSenders = Message::where('ticket_id', $ticketId)
                ->whereIn('sender_type', ['cs', 'employee'])
                ->whereNotNull('sender_id')
                ->get(['sender_id']);

            foreach ($historicalStaffSenders as $hSender) {
                $hId = (int) $hSender->sender_id;
                if ($hId > 0) {
                    $recipients[] = ['id' => $hId, 'type' => 'employee'];
                }
            }
        } catch (\Throwable $thSenders) {
            Log::warning('Could not fetch historical message senders: ' . $thSenders->getMessage());
        }

        foreach ($this->routingTokens() as $token) {
            if ($token === 'contextual_assigned') {
                if ($senderIsRequester && empty($assignedEmpIds)) {
                    foreach ($this->csEmployeeIds() as $empId) {
                        $recipients[] = ['id' => $empId, 'type' => 'employee'];
                    }
                }
            } elseif ($token === 'contextual_requester') {
                if (!empty($ticket->is_internal) && !empty($ticket->requested_by)) {
                    $recipients[] = ['id' => (int) $ticket->requested_by, 'type' => 'employee'];
                } elseif (!empty($ticket->created_by)) {
                    array_push($recipients, ...$this->chatClientRecipients($ticketId, (int) $ticket->created_by));
                }
            } elseif ($token === 'role_cs') {
                foreach ($this->csEmployeeIds() as $empId) {
                    $recipients[] = ['id' => $empId, 'type' => 'employee'];
                }
            } elseif ($token === 'role_service') {
                $svcIds = DB::connection('mysql')
                    ->table('employees')
                    ->whereIn('role', ['service', 'service engineer', 'technician'])
                    ->pluck('emp_id');
                foreach ($svcIds as $empId) {
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            } elseif ($token === 'role_it_admin') {
                $itIds = DB::connection('mysql')
                    ->table('employees')
                    ->whereIn('role', ['it admin', 'it_admin', 'it administrator'])
                    ->pluck('emp_id');
                foreach ($itIds as $empId) {
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            } elseif ($token === 'role_superadmin') {
                $adminIds = DB::connection('mysql')
                    ->table('employees')
                    ->whereRaw('LOWER(REPLACE(role, " ", "")) = ?', ['superadmin'])
                    ->pluck('emp_id');
                foreach ($adminIds as $empId) {
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            } elseif (str_starts_with($token, 'dept_')) {
                $deptId = (int) substr($token, 5);
                $deptEmpIds = DB::connection('mysql')
                    ->table('employees')
                    ->where('department_id', $deptId)
                    ->pluck('emp_id');
                foreach ($deptEmpIds as $empId) {
                    $recipients[] = ['id' => (int) $empId, 'type' => 'employee'];
                }
            }
        }

        if (!$senderIsRequester && empty($recipients)) {
            if (!empty($ticket->is_internal) && !empty($ticket->requested_by)) {
                $recipients[] = ['id' => (int) $ticket->requested_by, 'type' => 'employee'];
            } elseif (!empty($ticket->created_by)) {
                array_push($recipients, ...$this->chatClientRecipients($ticketId, (int) $ticket->created_by));
            }
        }

        if ($senderIsRequester && empty($recipients)) {
            foreach ($this->csEmployeeIds() as $empId) {
                $recipients[] = ['id' => $empId, 'type' => 'employee'];
            }
        }

        $scoped = [];
        foreach ($recipients as $r) {
            $rId = (int) ($r['id'] ?? 0);
            $rType = $r['type'] ?? 'employee';

            if (!empty($ticket->is_internal) && $rType === 'client') {
                continue;
            }
            if ($senderType === 'customer' && $rType === 'client' && $rId === $senderId) {
                continue;
            }
            if ($senderType !== 'customer' && $rType === 'employee' && $rId === $senderId) {
                continue;
            }

            if ($rId > 0) {
                $scoped["{$rType}:{$rId}"] = ['id' => $rId, 'type' => $rType];
            }
        }

        return array_values($scoped);
    }

    /** @return string[] */
    private function routingTokens(): array
    {
        try {
            $row = DB::connection('mysql')
                ->table('ticket_configurations')
                ->where('key', 'routing')
                ->value('value');
            if ($row) {
                $parsed = is_string($row) ? json_decode($row, true) : $row;
                if (is_array($parsed) && !empty($parsed['new_message'])) {
                    return $parsed['new_message'];
                }
            }
        } catch (\Throwable $e) {
        }

        return ['contextual_assigned'];
    }

    /** @return int[] */
    private function csEmployeeIds(): array
    {
        return DB::connection('mysql')
            ->table('employees')
            ->whereRaw('LOWER(role) IN (?, ?, ?, ?, ?)', [
                'customer service',
                'cs',
                'customer support',
                'head of cs',
                'head of customer service',
            ])
            ->pluck('emp_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    private function deliveryChannel(): string
    {
        try {
            $chVal = DB::connection('mysql')
                ->table('notification_channels')
                ->where('alert_key', 'new_message')
                ->value('channel');
            if ($chVal && in_array($chVal, ['email', 'in_app', 'both'], true)) {
                return $chVal;
            }
        } catch (\Throwable $e) {
        }

        return 'both';
    }

    private function deliverToRecipient(
        array $recipient,
        string $channel,
        int $ticketId,
        int $senderId,
        string $senderName,
        string $senderType,
        string $senderRole,
        string $notificationTitle,
        string $notificationBody,
        string $previewText
    ): void {
        $inAppAllowed = ($channel !== 'email');
        $emailAllowed = ($channel !== 'in_app');

        if ($recipient['type'] === 'client') {
            $clientPrefs = $this->getCachedValue("client:notification_preferences:{$recipient['id']}");
            if (is_array($clientPrefs)) {
                if (isset($clientPrefs['in_app']) && $clientPrefs['in_app'] === false) {
                    $inAppAllowed = false;
                }
                if (isset($clientPrefs['email']) && $clientPrefs['email'] === false) {
                    $emailAllowed = false;
                }
            }
        }

        $isViewingLive = false;
        if ($inAppAllowed) {
            $presenceKeys = ($recipient['type'] === 'client')
                ? ["ticket:presence:{$ticketId}:customer:{$recipient['id']}", "ticket:presence:{$ticketId}:client:{$recipient['id']}"]
                : ["ticket:presence:{$ticketId}:employee:{$recipient['id']}", "ticket:presence:{$ticketId}:cs:{$recipient['id']}"];
            foreach ($presenceKeys as $pkey) {
                if ($this->hasCachedKey($pkey)) {
                    $isViewingLive = true;
                    break;
                }
            }
        }

        $deepLink = $this->resolveDeepLink($recipient, $ticketId);

        if ($inAppAllowed && !$isViewingLive) {
            try {
                DB::connection('mysql')
                    ->table('notifications')
                    ->insert([
                        'recipient_id' => $recipient['id'],
                        'recipient_type' => $recipient['type'],
                        'title' => $notificationTitle,
                        'message' => $notificationBody,
                        'ticket_id' => $ticketId,
                        'data' => json_encode([
                            'type' => 'new_message',
                            'ticket_id' => $ticketId,
                            'ticketId' => $ticketId,
                            'sender_id' => $senderId,
                            'sender_name' => $senderName,
                            'sender_type' => $senderType,
                            'sender_role' => $senderRole,
                            'message_preview' => $previewText,
                            'link' => $deepLink,
                        ]),
                        'is_read' => false,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
            } catch (\Throwable $insertErr) {
                Log::warning("Failed to insert notification for recipient {$recipient['type']}:{$recipient['id']}: " . $insertErr->getMessage());
            }
        }

        if ($emailAllowed) {
            try {
                $recipientEmail = $recipient['type'] === 'client'
                    ? DB::connection('mysql')->table('clients')->where('id', $recipient['id'])->value('email')
                    : DB::connection('mysql')->table('employees')->where('emp_id', $recipient['id'])->value('email');

                if ($recipientEmail) {
                    $this->mailer->sendHtml(
                        $recipientEmail,
                        $notificationTitle,
                        "<p><strong>{$senderName}</strong> ({$senderRole}) posted a new message on ticket #{$ticketId}:</p><blockquote>" . e($previewText) . "</blockquote><p><a href=\"" . url($deepLink) . "\">View ticket conversation</a></p>",
                        'new_message',
                        ConfigServiceMailer::CATEGORY_NOTIFICATION,
                        'new_message'
                    );
                }
            } catch (\Throwable $mailEx) {
                Log::warning("Email notification dispatch for recipient {$recipient['type']}:{$recipient['id']} failed: " . $mailEx->getMessage());
            }
        }
    }

    private function resolveDeepLink(array $recipient, int $ticketId): string
    {
        if ($recipient['type'] === 'client') {
            return '/messages?selectedTicketId=' . $ticketId;
        }

        $empRole = '';
        try {
            $empRow = DB::connection('mysql')
                ->table('employees')
                ->where('emp_id', $recipient['id'])
                ->first();
            $dept = strtolower($empRow->department ?? '');
            $role = strtolower($empRow->role ?? '');
            if (str_contains($dept, 'customer service') || str_contains($dept, 'support') || $dept === 'cs' || str_contains($role, 'cs')) {
                $empRole = 'cs';
            }
        } catch (\Throwable $e) {
        }

        return ($empRole === 'cs')
            ? ('/cs/messages?selectedTicketId=' . $ticketId)
            : ('/employee/messages?selectedTicketId=' . $ticketId);
    }

    private function getCachedValue(string $key): mixed
    {
        try {
            $val = Cache::store('redis')->get($key);
            if ($val !== null) {
                return $val;
            }
        } catch (\Throwable $e) {
        }
        try {
            return Cache::get($key);
        } catch (\Throwable $e) {
            return null;
        }
    }

    private function hasCachedKey(string $key): bool
    {
        try {
            if (Cache::store('redis')->has($key)) {
                return true;
            }
        } catch (\Throwable $e) {
        }
        try {
            return Cache::has($key);
        } catch (\Throwable $e) {
            return false;
        }
    }
}
