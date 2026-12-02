<?php

namespace App\Console\Commands;

use App\Services\LeaveHandoverService;
use Illuminate\Console\Command;

/**
 * Safety net for leave handovers: every open ticket of an employee on leave that no approver
 * decided on goes back to the department queue (or drops the leaver from an escalation) as the
 * system. Safe to run repeatedly; each ticket is handled once per leave.
 */
class ProcessLeaveHandovers extends Command
{
    protected $signature = 'leaves:process-handovers';

    protected $description = 'Hand over open tickets of employees whose approved leave has started';

    public function handle(LeaveHandoverService $handovers): int
    {
        $summary = $handovers->sweep();

        $this->info(sprintf(
            'Active leaves: %d. Tickets moved: %d. Failed: %d. Returned to CS: %d. Past leaves marked: %d.',
            $summary['leaves'],
            $summary['moved'],
            $summary['failed'],
            $summary['returned_to_cs'],
            $summary['closed_past']
        ));

        return self::SUCCESS;
    }
}
