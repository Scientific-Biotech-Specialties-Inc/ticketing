<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A hospital deactivate, reactivate or delete was refused by a business rule. Answered with
 * $status and a machine readable code: 404 not_found, 409 cms_hospital / hospital_active /
 * hospital_in_use / hospital_has_items / hospital_has_contracts / hospital_has_tickets.
 */
class HospitalRuleException extends RuntimeException
{
    public function __construct(
        public readonly int $status,
        public readonly string $ruleCode,
        string $message,
        public readonly array $data = [],
    ) {
        parent::__construct($message);
    }
}
