<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\ResolvesVerifiedPrincipal;
use App\Services\TicketDraftService;
use Illuminate\Http\Request;

class TicketDraftController extends Controller
{
    use ResolvesVerifiedPrincipal;

    protected TicketDraftService $draftService;

    public function __construct(TicketDraftService $draftService)
    {
        $this->draftService = $draftService;
    }

    /**
     * The draft owner is always the verified caller, never an id sent in the request. Returns a 401
     * response without a valid token, otherwise the owner id and the column that holds it.
     *
     * @return array{0:int,1:string}|\Illuminate\Http\JsonResponse
     */
    protected function resolveOwner(Request $request)
    {
        $principal = $this->verifiedPrincipal($request);
        if (!$principal) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        return [
            $principal['id'],
            $principal['type'] === 'staff' ? TicketDraftService::OWNER_EMPLOYEE : TicketDraftService::OWNER_CUSTOMER,
        ];
    }

    public function saveDraft(Request $request)
    {
        $owner = $this->resolveOwner($request);
        if ($owner instanceof \Illuminate\Http\JsonResponse) {
            return $owner;
        }
        [$ownerId, $ownerColumn] = $owner;

        $rawDraftId = $request->input('draft_id', $request->input('id'));
        $draftId = (!empty($rawDraftId) && is_numeric($rawDraftId)) ? (int) $rawDraftId : null;

        $result = $this->draftService->saveDraft($ownerId, $request->all(), $draftId, $ownerColumn);

        return response()->json($result, $result['status'] ?? 200);
    }

    public function listDrafts(Request $request)
    {
        $owner = $this->resolveOwner($request);
        if ($owner instanceof \Illuminate\Http\JsonResponse) {
            return $owner;
        }
        [$ownerId, $ownerColumn] = $owner;

        $drafts = $this->draftService->getDrafts($ownerId, $ownerColumn);

        return response()->json([
            'drafts' => $drafts,
            'total' => count($drafts),
        ], 200);
    }

    public function getDraft(Request $request, $id)
    {
        $owner = $this->resolveOwner($request);
        if ($owner instanceof \Illuminate\Http\JsonResponse) {
            return $owner;
        }
        [$ownerId, $ownerColumn] = $owner;

        $draft = $this->draftService->getDraft($ownerId, (int) $id, $ownerColumn);
        if (!$draft) {
            return response()->json([
                'error' => 'DRAFT_NOT_FOUND',
                'message' => 'Draft not found or you do not have permission to view it.',
            ], 404);
        }

        return response()->json([
            'draft' => $draft,
        ], 200);
    }

    public function deleteDraft(Request $request, $id)
    {
        $owner = $this->resolveOwner($request);
        if ($owner instanceof \Illuminate\Http\JsonResponse) {
            return $owner;
        }
        [$ownerId, $ownerColumn] = $owner;

        $success = $this->draftService->deleteDraft($ownerId, (int) $id, $ownerColumn);
        if (!$success) {
            return response()->json([
                'error' => 'DRAFT_NOT_FOUND',
                'message' => 'Draft not found or already deleted.',
            ], 404);
        }

        return response()->json([
            'message' => 'Draft deleted successfully.',
        ], 200);
    }
}
