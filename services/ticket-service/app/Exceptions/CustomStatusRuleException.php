<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A superadmin custom status write broke a rule (duplicate name, limit reached, bad color,
 * base change). Carries the HTTP status so the controller stays thin.
 */
class CustomStatusRuleException extends RuntimeException
{
    public function __construct(
        string $message,
        public readonly int $httpStatus = 422,
        public readonly string $errorCode = 'CUSTOM_STATUS_INVALID',
        public readonly array $errors = []
    ) {
        parent::__construct($message);
    }

    public function render($request)
    {
        $body = ['message' => $this->getMessage(), 'code' => $this->errorCode];
        if (!empty($this->errors)) {
            $body['errors'] = $this->errors;
        }

        return response()->json($body, $this->httpStatus);
    }
}
