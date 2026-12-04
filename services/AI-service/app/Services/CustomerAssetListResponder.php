<?php

namespace App\Services;

/**
 * Answers "what are my machines?" style questions straight from the customer's registered
 * equipment and software, without the knowledge base or Gemini.
 *
 * Troubleshooting answers must come from published knowledge base articles, so the chat escalates
 * any question no article matches. A list of the customer's own items is account data, not advice,
 * so it is answered here even when the knowledge base is empty.
 */
class CustomerAssetListResponder
{
    /** Words that name an owned item. */
    private const ASSET_NOUNS = '(?:machines?|equipments?|devices?|assets?|software(?:s)?|units?|instruments?|analy[sz]ers?|items?|products?)';

    /** Phrases asking to see or count items. */
    private const LIST_INTENT = '(?:\bwhat\b|\bwhich\b|\blist\b|\bshow\b|\bsee\b|\bview\b|\bhow many\b|\btell me\b|\bregistered\b|\bdo (?:i|we) (?:have|own)\b)';

    /** Words that mean the customer is reporting a problem, which goes through troubleshooting instead. */
    private const PROBLEM_WORDS = '(?:not working|isn\'?t working|doesn\'?t work|won\'?t|wont|can\'?t|cannot|broken|broke|error|issue|problem|fail(?:s|ed|ing)?|stuck|crash|repair|fix|leak|noise|smoke|overheat)';

    public function matches(string $query): bool
    {
        $q = mb_strtolower(trim($query));
        if ($q === '' || mb_strlen($q) > 160) {
            return false;
        }

        if (preg_match('/' . self::PROBLEM_WORDS . '/u', $q)) {
            return false;
        }

        $owned = preg_match('/\b(?:my|our|mine)\b[\w\s\-]{0,24}?\b' . self::ASSET_NOUNS . '\b/u', $q)
            || preg_match('/\b' . self::ASSET_NOUNS . '\b[\w\s\-]{0,24}?\b(?:do i|do we|i|we)\s+(?:have|own)\b/u', $q)
            || preg_match('/\b(?:registered|assigned)\s+(?:to\s+(?:me|us|my account|our account)\s+)?' . self::ASSET_NOUNS . '\b/u', $q)
            || preg_match('/\b' . self::ASSET_NOUNS . '\b[\w\s\-]{0,24}?\b(?:registered|assigned)\s+to\s+(?:me|us|my account|our account)\b/u', $q);

        return $owned && (bool) preg_match('/' . self::LIST_INTENT . '/u', $q);
    }

    /**
     * @param array|null $assets null when the list could not be read from ticket-service
     */
    public function respond(?array $assets): array
    {
        if ($assets === null) {
            $content = "I couldn't load your registered equipment and software right now. Please try again in a moment.";
        } elseif ($assets === []) {
            $content = "There is no equipment or software registered to your account yet. "
                . 'If something is missing, please contact Customer Service so they can register it.';
        } else {
            $content = $this->formatList($assets);
        }

        return [
            'content' => $content,
            'reply' => $content,
            'escalate' => false,
            'ticket_data' => null,
            'asset' => null,
            'asset_options' => [],
            'asset_status' => null,
            'rag_matched' => false,
            'rag_sources' => [],
        ];
    }

    private function formatList(array $assets): string
    {
        $groups = ['equipment' => [], 'software' => []];
        foreach ($assets as $asset) {
            $type = ($asset['asset_type'] ?? 'equipment') === 'software' ? 'software' : 'equipment';
            $line = '• ' . trim((string) ($asset['name'] ?? ''));
            $serial = trim((string) ($asset['serial_number'] ?? ''));
            if ($serial !== '') {
                $line .= " (Serial: {$serial})";
            }
            $groups[$type][] = $line;
        }

        $count = count($assets);
        $parts = [$count === 1
            ? 'You have 1 item registered to your account:'
            : "You have {$count} items registered to your account:"];

        if ($groups['equipment'] !== []) {
            $parts[] = "Equipment\n" . implode("\n", $groups['equipment']);
        }
        if ($groups['software'] !== []) {
            $parts[] = "Software\n" . implode("\n", $groups['software']);
        }

        $parts[] = 'If one of them needs help, tell me which one and what is happening.';

        return implode("\n\n", $parts);
    }
}
