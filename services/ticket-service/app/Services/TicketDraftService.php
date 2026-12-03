<?php

namespace App\Services;

use App\Models\TicketDraft;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Database\Schema\Blueprint;

class TicketDraftService
{
    const MAX_DRAFTS_PER_CUSTOMER = 10;

    // Customer and employee ids overlap, so each kind of owner has its own column.
    const OWNER_CUSTOMER = 'client_id';
    const OWNER_EMPLOYEE = 'emp_id';

    protected function ensureTable(): void
    {
        // Table schema is strictly governed and created by database migrations
    }

    public function saveDraft(int $ownerId, array $data, ?int $draftId = null, string $ownerColumn = self::OWNER_CUSTOMER): array
    {
        $this->ensureTable();

        if ($draftId) {
            $draft = TicketDraft::where('id', $draftId)->where($ownerColumn, $ownerId)->first();
            if (!$draft) {
                return [
                    'success' => false,
                    'status' => 404,
                    'error' => 'DRAFT_NOT_FOUND',
                    'message' => 'Draft not found or you do not have permission to edit it.',
                ];
            }
        } else {
            $count = TicketDraft::where($ownerColumn, $ownerId)->count();
            if ($count >= self::MAX_DRAFTS_PER_CUSTOMER) {
                return [
                    'success' => false,
                    'status' => 422,
                    'error' => 'LIMIT_EXCEEDED',
                    'message' => 'You have reached the maximum allowed limit of ' . self::MAX_DRAFTS_PER_CUSTOMER . ' drafts. Please submit or delete an existing draft.',
                ];
            }
            $draft = new TicketDraft();
            $draft->{$ownerColumn} = $ownerId;
        }

        if (array_key_exists('title', $data)) {
            $draft->title = $data['title'];
        }
        if (array_key_exists('description', $data)) {
            $draft->description = $data['description'];
        }
        if (array_key_exists('machine_ID', $data)) {
            $draft->machine_ID = !empty($data['machine_ID']) ? (int) $data['machine_ID'] : null;
        }
        if (array_key_exists('equipment_name', $data)) {
            // Free-text equipment / software name on staff drafts.
            $name = mb_substr(trim(strip_tags((string) ($data['equipment_name'] ?? ''))), 0, 150);
            $draft->equipment_name = $name !== '' ? $name : null;
        }
        if (array_key_exists('problem_category_ID', $data)) {
            $draft->problem_category_ID = !empty($data['problem_category_ID']) ? (int) $data['problem_category_ID'] : null;
        }
        if (array_key_exists('priority_ID', $data)) {
            $draft->priority_ID = !empty($data['priority_ID']) ? (int) $data['priority_ID'] : null;
        }
        if (array_key_exists('attachments', $data)) {
            $draft->attachments = is_array($data['attachments']) ? $data['attachments'] : [];
        }

        $draft->save();

        Log::info("Ticket draft saved for {$ownerColumn} {$ownerId}", [
            'draft_id' => $draft->id,
            $ownerColumn => $ownerId,
        ]);

        return [
            'success' => true,
            'status' => 200,
            'message' => 'Draft saved successfully.',
            'draft' => $this->formatDraft($draft),
        ];
    }

    public function getDrafts(int $ownerId, string $ownerColumn = self::OWNER_CUSTOMER): array
    {
        $this->ensureTable();

        $drafts = TicketDraft::where($ownerColumn, $ownerId)
            ->orderByDesc('updated_at')
            ->get();

        return $drafts->map(fn($d) => $this->formatDraft($d))->all();
    }

    public function getDraft(int $ownerId, int $draftId, string $ownerColumn = self::OWNER_CUSTOMER): ?array
    {
        $this->ensureTable();

        $draft = TicketDraft::where('id', $draftId)->where($ownerColumn, $ownerId)->first();
        if (!$draft) {
            return null;
        }

        return $this->formatDraft($draft);
    }

    public function deleteDraft(int $ownerId, int $draftId, string $ownerColumn = self::OWNER_CUSTOMER): bool
    {
        $this->ensureTable();

        $deleted = TicketDraft::where('id', $draftId)->where($ownerColumn, $ownerId)->delete();

        if ($deleted) {
            Log::info("Ticket draft {$draftId} deleted by {$ownerColumn} {$ownerId}");
        }

        return (bool) $deleted;
    }

    protected function formatDraft(TicketDraft $draft): array
    {
        $title = trim($draft->title ?? '');
        return [
            'id' => $draft->id,
            'draft_id' => $draft->id,
            'title' => $title !== '' ? $title : 'Untitled draft',
            'raw_title' => $draft->title,
            'description' => $draft->description ?? '',
            'machine_ID' => $draft->machine_ID,
            'equipment_name' => $draft->equipment_name,
            'problem_category_ID' => $draft->problem_category_ID,
            'priority_ID' => $draft->priority_ID,
            'attachments' => $draft->attachments ?? [],
            'created_at' => optional($draft->created_at)->toIso8601String(),
            'updated_at' => optional($draft->updated_at)->toIso8601String(),
            'last_saved_at' => optional($draft->updated_at)->toIso8601String(),
        ];
    }
}
