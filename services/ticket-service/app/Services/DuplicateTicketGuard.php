<?php

namespace App\Services;

use App\Exceptions\DuplicateTicketException;
use Illuminate\Support\Facades\DB;

/**
 * Stops a customer from opening a second ticket for the same machine and the same problem while
 * the first one is still being worked.
 *
 * Every customer ticket names a machine, and its category is derived from that machine, so the
 * category alone cannot tell two problems apart. The problem is compared on the title (and the
 * description as a second signal) after normalising case, punctuation, filler words and simple
 * word endings, so "Printer not printing!" and "printer not print" count as the same problem
 * while "Screen flickering" and "Screen not turning on" do not.
 *
 * Call it inside the transaction that inserts the ticket: it locks the machine row, so two
 * submissions racing for the same machine are serialised and the second one sees the first.
 */
class DuplicateTicketGuard
{
    /** Tickets in these statuses are finished and no longer block a new ticket. */
    public const FINISHED_STATUS_IDS = [
        TicketStateMachine::STATUS_ID_RESOLVED,
        TicketStateMachine::STATUS_ID_CLOSED,
        TicketStateMachine::STATUS_ID_CANCELLED,
    ];

    /** Share of the shorter title's words that must appear in the other title. */
    public const TITLE_OVERLAP_THRESHOLD = 0.8;

    private const STOP_WORDS = [
        'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'of', 'on', 'in', 'at',
        'to', 'for', 'from', 'with', 'and', 'or', 'my', 'our', 'your', 'its', 'it', 'this', 'that',
        'please', 'help', 'issue', 'problem', 'concern', 'request', 'machine', 'equipment', 'unit',
        'has', 'have', 'had', 'keeps', 'still', 'again', 'very', 'some',
    ];

    /**
     * @throws DuplicateTicketException when an active ticket on the machine has the same problem
     */
    public function assertNotDuplicate(?int $machineId, string $title, ?string $description = null): void
    {
        $existing = $this->findDuplicate($machineId, $title, $description);
        if ($existing !== null) {
            throw new DuplicateTicketException((int) $existing->ticket_ID, (string) $existing->ticket_number);
        }
    }

    public function findDuplicate(?int $machineId, string $title, ?string $description = null): ?object
    {
        if (empty($machineId)) {
            return null;
        }

        // Serialises concurrent submissions for this machine until the surrounding transaction ends.
        DB::table('machines')->where('machine_ID', $machineId)->lockForUpdate()->first(['machine_ID']);

        $candidates = DB::table('tickets')
            ->where('machine_ID', $machineId)
            ->where('is_internal', false)
            ->whereNotIn('ticket_status_ID', self::FINISHED_STATUS_IDS)
            ->orderByDesc('ticket_ID')
            ->get(['ticket_ID', 'ticket_number', 'title', 'description']);

        foreach ($candidates as $candidate) {
            if ($this->sameProblem($title, $description, (string) $candidate->title, $candidate->description)) {
                return $candidate;
            }
        }

        return null;
    }

    public function sameProblem(string $titleA, ?string $descriptionA, string $titleB, ?string $descriptionB): bool
    {
        $normTitleA = $this->normalise($titleA);
        $normTitleB = $this->normalise($titleB);
        if ($normTitleA !== '' && $normTitleA === $normTitleB) {
            return true;
        }

        $normDescA = $this->normalise((string) $descriptionA);
        if (mb_strlen($normDescA) >= 15 && $normDescA === $this->normalise((string) $descriptionB)) {
            return true;
        }

        $wordsA = $this->keywords($titleA);
        $wordsB = $this->keywords($titleB);
        if ($wordsA === [] || $wordsB === []) {
            return false;
        }
        if ($wordsA === $wordsB) {
            return true;
        }

        $smaller = min(count($wordsA), count($wordsB));
        if ($smaller < 2) {
            return false;
        }

        $shared = count(array_intersect($wordsA, $wordsB));

        return $shared / $smaller >= self::TITLE_OVERLAP_THRESHOLD;
    }

    private function normalise(string $text): string
    {
        $text = mb_strtolower(strip_tags($text));
        $text = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $text);

        return trim(preg_replace('/\s+/', ' ', $text));
    }

    /**
     * Distinct, sorted meaningful words with plural and tense endings trimmed.
     *
     * @return string[]
     */
    private function keywords(string $text): array
    {
        $words = [];
        foreach (explode(' ', $this->normalise($text)) as $word) {
            if ($word === '' || in_array($word, self::STOP_WORDS, true)) {
                continue;
            }
            $words[] = $this->stem($word);
        }

        $words = array_values(array_unique($words));
        sort($words);

        return $words;
    }

    private function stem(string $word): string
    {
        if (mb_strlen($word) <= 3) {
            return $word;
        }
        if (str_ends_with($word, 'ss')) {
            return $word;
        }
        foreach (['ing', 'ed', 's'] as $suffix) {
            if (str_ends_with($word, $suffix) && mb_strlen($word) - mb_strlen($suffix) >= 3) {
                return mb_substr($word, 0, mb_strlen($word) - mb_strlen($suffix));
            }
        }

        return $word;
    }
}
