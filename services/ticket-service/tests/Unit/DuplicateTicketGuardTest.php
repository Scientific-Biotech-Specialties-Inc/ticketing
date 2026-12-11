<?php

namespace Tests\Unit;

use App\Services\DuplicateTicketGuard;
use PHPUnit\Framework\TestCase;

/**
 * How the duplicate ticket guard decides two tickets on one machine describe the same problem.
 */
class DuplicateTicketGuardTest extends TestCase
{
    private DuplicateTicketGuard $guard;

    protected function setUp(): void
    {
        parent::setUp();
        $this->guard = new DuplicateTicketGuard();
    }

    public function test_titles_that_differ_only_in_case_spacing_and_punctuation_match(): void
    {
        $this->assertTrue($this->guard->sameProblem('Printer not printing!', null, '  printer NOT printing ', null));
    }

    public function test_word_endings_and_filler_words_are_ignored(): void
    {
        $this->assertTrue($this->guard->sameProblem('Paper jams in tray 2', null, 'Paper jam on tray 2 issue', null));
    }

    public function test_a_longer_title_containing_the_same_problem_matches(): void
    {
        $this->assertTrue($this->guard->sameProblem('Display error', null, 'Display error code after update', null));
    }

    public function test_different_problems_on_the_same_machine_do_not_match(): void
    {
        $this->assertFalse($this->guard->sameProblem('Screen flickering', null, 'Screen not turning on', null));
        $this->assertFalse($this->guard->sameProblem('Paper jam', null, 'Toner low warning', null));
    }

    public function test_one_shared_word_is_not_enough(): void
    {
        $this->assertFalse($this->guard->sameProblem('Printer', null, 'Printer overheating', null));
    }

    public function test_identical_descriptions_match_even_with_different_titles(): void
    {
        $description = 'The machine stops halfway through every print job and shows E-05.';
        $this->assertTrue($this->guard->sameProblem('Stops mid job', $description, 'E-05 shown', $description));
    }

    public function test_tickets_without_a_machine_are_never_flagged(): void
    {
        $this->assertNull($this->guard->findDuplicate(null, 'Printer not printing'));
    }
}
