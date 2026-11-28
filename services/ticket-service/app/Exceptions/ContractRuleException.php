<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A contract write was refused by a business rule. Answered with $status and a machine readable
 * code: 404 not_found, 409 cms_contract_read_only / code_taken / item_on_cms_contract,
 * 422 item_not_in_hospital / invalid.
 */
class ContractRuleException extends RuntimeException
{
    public function __construct(
        public readonly int $status,
        public readonly string $ruleCode,
        string $message,
        public readonly array $errors = [],
    ) {
        parent::__construct($message);
    }
}
