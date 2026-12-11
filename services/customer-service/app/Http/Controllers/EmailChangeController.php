<?php

namespace App\Http\Controllers;

use App\Models\Client;
use App\Services\EmailChangeService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Finishes, resends or cancels a customer's pending email change started from the profile form.
 */
class EmailChangeController extends Controller
{
    public function __construct(private EmailChangeService $emailChange)
    {
    }

    public function verify(Request $request): JsonResponse
    {
        $client = $this->customer($request);
        if (!$client) {
            return $this->customersOnly();
        }

        $request->validate([
            'code' => 'required|string|size:6',
        ]);

        $result = $this->emailChange->verify($client, (string) $request->input('code'));

        return match ($result['status']) {
            EmailChangeService::RESULT_OK => response()->json([
                'message' => 'Your email address has been changed. Use it the next time you sign in.',
                'email' => $result['client']->email,
            ]),
            EmailChangeService::RESULT_INVALID => response()->json([
                'error' => 'INVALID_CODE',
                'message' => 'That code is not correct.',
                'remaining_attempts' => $result['remaining_attempts'],
            ], 422),
            EmailChangeService::RESULT_TOO_MANY_ATTEMPTS => response()->json([
                'error' => 'TOO_MANY_ATTEMPTS',
                'message' => 'Too many wrong codes. Save your new email address again to get a new code.',
            ], 429),
            EmailChangeService::RESULT_EMAIL_TAKEN => response()->json([
                'error' => 'EMAIL_ALREADY_EXISTS',
                'message' => 'This email address is already associated with another account.',
            ], 409),
            default => response()->json([
                'error' => 'CODE_EXPIRED',
                'message' => 'This code has expired. Save your new email address again to get a new code.',
            ], 410),
        };
    }

    public function resend(Request $request): JsonResponse
    {
        $client = $this->customer($request);
        if (!$client) {
            return $this->customersOnly();
        }

        $result = $this->emailChange->resend($client);

        return match ($result['status']) {
            EmailChangeService::RESULT_OK => response()->json([
                'message' => 'A new code has been sent.',
                'email_change' => [
                    'pending_email' => $result['pending_email'],
                    'expires_in' => $result['expires_in'],
                    'resend_in' => $result['resend_in'],
                ],
            ]),
            EmailChangeService::RESULT_COOLDOWN => response()->json([
                'error' => 'RESEND_COOLDOWN',
                'message' => 'Please wait before asking for another code.',
                'retry_after' => $result['retry_after'],
            ], 429),
            EmailChangeService::RESULT_SEND_LIMIT => response()->json([
                'error' => 'SEND_LIMIT',
                'message' => 'Too many codes sent. Save your new email address again later.',
            ], 429),
            EmailChangeService::RESULT_SEND_FAILED => response()->json([
                'error' => 'EMAIL_CHANGE_SEND_FAILED',
                'message' => 'We could not send a new code. Please try again.',
            ], 502),
            default => response()->json([
                'error' => 'CODE_EXPIRED',
                'message' => 'There is no email change waiting. Save your new email address again.',
            ], 410),
        };
    }

    public function cancel(Request $request): JsonResponse
    {
        $client = $this->customer($request);
        if (!$client) {
            return $this->customersOnly();
        }

        $this->emailChange->cancel($client);

        return response()->json(['message' => 'Email change cancelled.']);
    }

    private function customer(Request $request): ?Client
    {
        $user = $request->user();

        return $user instanceof Client ? $user : null;
    }

    private function customersOnly(): JsonResponse
    {
        return response()->json(['message' => 'Only customer accounts can change their email here.'], 403);
    }
}
