<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A Super Admin edit or delete of a customer item was refused by a business rule. Answered with
 * $status and a machine readable code: 404 not_found; 409 item_read_only, serial_locked,
 * serial_taken, code_taken, item_has_tickets, item_on_cms_contract; 422 invalid (with $errors).
 */
class CustomerItemRuleException extends RuntimeException
{
    public function __construct(
        public readonly int $status,
        public readonly string $ruleCode,
        string $message,
        public readonly array $data = [],
        public readonly array $errors = [],
    ) {
        parent::__construct($message);
    }
}
