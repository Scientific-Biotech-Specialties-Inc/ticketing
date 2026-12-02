<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * The live transition rules could not be loaded from configuration-service. Moves into custom
 * statuses need the live rules (the defaults know nothing about custom statuses), so they are
 * refused instead of being checked against a guess. Plain system moves are unaffected.
 */
class CustomStatusRulesUnavailableException extends RuntimeException
{
    public const MESSAGE = 'Custom statuses are unavailable right now. Try again later.';

    public function __construct(string $message = self::MESSAGE)
    {
        parent::__construct($message);
    }

    public function render($request)
    {
        return response()->json([
            'message' => $this->getMessage(),
            'code' => 'CUSTOM_STATUS_RULES_UNAVAILABLE',
        ], 503);
    }
}
