<?php

namespace App\Services;

/**
 * Finds plain keyword evidence that a customer's message is about a Knowledge Base article.
 *
 * Embedding scores move a few hundredths with small wording changes, and embeddings are weak at
 * exact identifiers such as model numbers ("XN-550") or short tags. This matcher checks the
 * article's machine, tags and title against the message. A hit lets retrieval accept an article
 * whose semantic score sits just under KB_MIN_SCORE, but never one below KB_LEXICAL_MIN_SCORE,
 * so a keyword alone can never pull in an unrelated article.
 */
class KbLexicalMatcher
{
    /** Title words too common in support articles to count as evidence. */
    private const STOPWORDS = [
        'the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'into', 'when', 'after', 'before',
        'how', 'what', 'not', 'does', 'cannot', 'issue', 'issues', 'problem', 'problems', 'error', 'errors',
        'guide', 'guides', 'procedure', 'steps', 'step', 'troubleshooting', 'troubleshoot', 'resolve',
        'resolving', 'fix', 'fixing', 'quick', 'official', 'manual', 'sop', 'faq', 'using', 'unable',
        'working', 'work', 'works',
    ];

    /** Words are compared by this many leading characters, so "printer" matches "printing". */
    private const STEM_LENGTH = 5;

    /**
     * @param  string             $query    the customer's message
     * @param  string|null        $machine  kb_articles.machine
     * @param  array|string|null  $tags     kb_articles.tags (array, JSON text or comma separated)
     * @param  string|null        $title    kb_articles.title
     * @return array{hit: bool, reasons: string[]}
     */
    public function match(string $query, ?string $machine, array|string|null $tags, ?string $title): array
    {
        $queryText = $this->normalize($query);
        if ($queryText === '') {
            return ['hit' => false, 'reasons' => []];
        }

        $queryTokens = explode(' ', $queryText);
        $queryCompact = str_replace(' ', '', $queryText);
        $reasons = [];

        if ($this->machineMentioned($machine, $queryTokens, $queryCompact)) {
            $reasons[] = 'machine';
        }

        if ($this->tagMentioned($tags, ' ' . $queryText . ' ')) {
            $reasons[] = 'tag';
        }

        if ($this->titleMentioned($title, $queryTokens)) {
            $reasons[] = 'title';
        }

        return ['hit' => $reasons !== [], 'reasons' => $reasons];
    }

    /**
     * Lowercase, punctuation to spaces, single spaced.
     */
    public function normalize(string $text): string
    {
        $text = mb_strtolower($text);
        $text = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $text) ?? '';

        return trim($text);
    }

    /**
     * The full machine name, ignoring spacing and punctuation ("Sysmex XN-550" matches
     * "sysmex xn550"), or its model part without the brand ("XN-550" matches "xn 550").
     * A model part must mix letters and digits and be at least 3 characters, so a bare brand,
     * a generic word or a plain number such as "500" never counts on its own.
     */
    private function machineMentioned(?string $machine, array $queryTokens, string $queryCompact): bool
    {
        $machineText = $this->normalize((string) $machine);
        if ($machineText === '') {
            return false;
        }

        $machineTokens = explode(' ', $machineText);
        $candidates = [str_replace(' ', '', $machineText)];
        if (count($machineTokens) > 1) {
            $candidates[] = implode('', array_slice($machineTokens, 1));
        }

        foreach ($candidates as $candidate) {
            if (mb_strlen($candidate) < 3) {
                continue;
            }
            $isFullName = $candidate === $candidates[0];
            if (!$isFullName && !(preg_match('/\d/', $candidate) && preg_match('/\p{L}/u', $candidate))) {
                continue;
            }
            if ($this->compactContainsWholeTokens($queryTokens, $candidate)) {
                return true;
            }
        }

        return false;
    }

    /**
     * True when $candidate equals a run of consecutive query tokens joined without spaces.
     * Matching on whole tokens keeps "xn550" from matching inside "xn5500".
     */
    private function compactContainsWholeTokens(array $queryTokens, string $candidate): bool
    {
        $count = count($queryTokens);
        for ($start = 0; $start < $count; $start++) {
            $joined = '';
            for ($end = $start; $end < $count; $end++) {
                $joined .= $queryTokens[$end];
                if ($joined === $candidate) {
                    return true;
                }
                if (mb_strlen($joined) >= mb_strlen($candidate)) {
                    break;
                }
            }
        }

        return false;
    }

    /**
     * Any tag of 3 or more characters appearing as a whole phrase in the message.
     */
    private function tagMentioned(array|string|null $tags, string $paddedQuery): bool
    {
        foreach ($this->tagList($tags) as $tag) {
            $tag = $this->normalize((string) $tag);
            if (mb_strlen($tag) < 3 || in_array($tag, self::STOPWORDS, true)) {
                continue;
            }
            if (str_contains($paddedQuery, ' ' . $tag . ' ')) {
                return true;
            }
        }

        return false;
    }

    /**
     * At least two distinctive title words appear in the message, and they make up at least
     * half of the title's distinctive words.
     */
    private function titleMentioned(?string $title, array $queryTokens): bool
    {
        $titleWords = array_values(array_unique(array_filter(
            explode(' ', $this->normalize((string) $title)),
            fn ($w) => mb_strlen($w) >= 4 && !in_array($w, self::STOPWORDS, true) && !ctype_digit($w)
        )));
        if (count($titleWords) < 2) {
            return false;
        }

        $queryStems = [];
        foreach ($queryTokens as $token) {
            if (mb_strlen($token) >= 4) {
                $queryStems[$this->stem($token)] = true;
            }
        }

        $found = 0;
        foreach ($titleWords as $word) {
            if (isset($queryStems[$this->stem($word)])) {
                $found++;
            }
        }

        return $found >= 2 && $found * 2 >= count($titleWords);
    }

    private function stem(string $word): string
    {
        return mb_substr($word, 0, self::STEM_LENGTH);
    }

    /**
     * @return string[]
     */
    private function tagList(array|string|null $tags): array
    {
        if (is_array($tags)) {
            return array_filter($tags, 'is_scalar');
        }
        $tags = trim((string) $tags);
        if ($tags === '') {
            return [];
        }
        $decoded = json_decode($tags, true);
        if (is_array($decoded)) {
            return array_filter($decoded, 'is_scalar');
        }

        return preg_split('/[;,|]/', $tags) ?: [];
    }
}
