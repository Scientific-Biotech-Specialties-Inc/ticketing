<?php

namespace App\Http\Controllers;

use App\Events\TicketChanged;
use App\Helpers\RoleHelper;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Ticketing\Auth\Triage\TicketTriageLockStore;

class TicketTriageLockController extends Controller
{
    public function __construct(protected TicketTriageLockStore $locks)
    {
    }

    /**
     * Acquire or renew a short-lived triage lease on a ticket for the signed-in CS agent.
     */
    public function acquire(Request $request, int $ticketId)
    {
        $user = $request->user();
        if (!RoleHelper::isCsOrAdmin($user)) {
            return response()->json([
                'message' => 'Only Customer Service or Administrators can acquire a triage lock.',
                'code' => 'FORBIDDEN',
            ], 403);
        }

        $empId = (int) ($user->emp_id ?? 0);
        if ($empId <= 0) {
            return response()->json(['message' => 'Employee identity not found.', 'code' => 'FORBIDDEN'], 403);
        }

        $empName = $this->resolveActorName($user, $empId);
        $previous = $this->locks->activeLockFor($ticketId);
        $result = $this->locks->acquire($ticketId, $empId, $empName);

        if ($result['acquired'] && (!$previous || (int) $previous['emp_id'] !== $empId)) {
            $this->broadcastLockChange($ticketId, $result['lock']);
        }

        $payload = [
            'message' => $result['message'],
            'triage_lock' => $result['lock'],
        ];
        if (!empty($result['code'])) {
            $payload['code'] = $result['code'];
        }

        return response()->json($payload, $result['status']);
    }

    /**
     * Release an active triage lease held by the signed-in CS agent.
     */
    public function release(Request $request, int $ticketId)
    {
        $user = $request->user();
        if (!RoleHelper::isCsOrAdmin($user)) {
            return response()->json([
                'message' => 'Only Customer Service or Administrators can release a triage lock.',
                'code' => 'FORBIDDEN',
            ], 403);
        }

        $empId = (int) ($user->emp_id ?? 0);
        if ($empId <= 0) {
            return response()->json(['message' => 'Employee identity not found.', 'code' => 'FORBIDDEN'], 403);
        }

        $result = $this->locks->release($ticketId, $empId);
        if ($result['released']) {
            $this->broadcastLockChange($ticketId, null);
        }

        return response()->json([
            'released' => $result['released'],
            'triage_lock' => null,
        ]);
    }

    private function resolveActorName(object $user, int $empId): string
    {
        $first = trim((string) ($user->first_name ?? ''));
        $last = trim((string) ($user->last_name ?? ''));
        $full = trim("{$first} {$last}");
        if ($full !== '') {
            return $full;
        }

        $row = DB::table('employees')->where('emp_id', $empId)->first(['first_name', 'last_name', 'email']);
        if ($row) {
            $fromDb = trim(trim((string) ($row->first_name ?? '')) . ' ' . trim((string) ($row->last_name ?? '')));
            if ($fromDb !== '') {
                return $fromDb;
            }
            if (!empty($row->email)) {
                return (string) $row->email;
            }
        }

        return (string) ($user->name ?? $user->email ?? ('CS #' . $empId));
    }

    private function broadcastLockChange(int $ticketId, ?array $lock): void
    {
        try {
            event(new TicketChanged([
                'action' => 'triage_lock_changed',
                'ticket' => ['id' => $ticketId, 'ticket_ID' => $ticketId],
                'ticket_id' => $ticketId,
                'triage_lock' => $lock,
            ]));
        } catch (\Throwable $e) {
            Log::warning('Failed to broadcast triage lock change: ' . $e->getMessage());
        }
    }
}
