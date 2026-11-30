<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A request named a custom ticket status that is archived, unknown, or has the wrong base for
 * the move being made. Rendered as 422 so a stale picker gets a clear, retryable message.
 */
class CustomStatusUnavailableException extends RuntimeException
{
    public const MESSAGE = 'That status is no longer available.';

    public function __construct(string $message = self::MESSAGE)
    {
        parent::__construct($message);
    }

    public function render($request)
    {
        return response()->json([
            'message' => $this->getMessage(),
            'code' => 'CUSTOM_STATUS_UNAVAILABLE',
        ], 422);
    }
}
