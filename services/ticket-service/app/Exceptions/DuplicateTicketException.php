<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A customer tried to open a ticket for a machine that already has an active ticket about the
 * same problem. The existing ticket is carried so the response can point the customer to it.
 */
class DuplicateTicketException extends RuntimeException
{
    public function __construct(
        public readonly int $existingTicketId,
        public readonly string $existingTicketNumber
    ) {
        parent::__construct(
            "You already have an active ticket ({$existingTicketNumber}) for this equipment about the same problem. Please follow up on that ticket instead of submitting a new one."
        );
    }
}
