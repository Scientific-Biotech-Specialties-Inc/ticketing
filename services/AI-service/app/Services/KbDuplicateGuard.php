<?php

namespace App\Services;

use App\Models\KbArticle;

/**
 * Keeps the knowledge base free of duplicate articles. Two copies of one SOP split retrieval
 * scores and let the assistant quote an outdated version, so a new or edited article is refused
 * when another article already covers it.
 *
 * An article is a duplicate when either:
 *  - its title matches another article's title for the same machine, ignoring case, spacing and
 *    punctuation (the same title for a different machine is a different SOP), or
 *  - its body text is identical to another article's indexed text.
 *
 * Archived articles count too: restoring or editing the existing article is the way to bring it back.
 */
class KbDuplicateGuard
{
    public function findDuplicate(string $title, ?string $machine, ?string $content, ?int $ignoreId = null): ?KbArticle
    {
        $normTitle = $this->normalise($title);
        $normMachine = $this->normalise((string) $machine);
        $trimmedContent = trim((string) $content);
        $contentHash = $trimmedContent !== '' ? hash('sha256', $trimmedContent) : null;

        $query = KbArticle::query()->select(['id', 'title', 'machine', 'status', 'content_hash']);
        if ($ignoreId !== null) {
            $query->where('id', '!=', $ignoreId);
        }

        foreach ($query->cursor() as $article) {
            if ($normTitle !== ''
                && $this->normalise((string) $article->title) === $normTitle
                && $this->normalise((string) $article->machine) === $normMachine) {
                return $article;
            }
            if ($contentHash !== null && $article->content_hash !== null && hash_equals((string) $article->content_hash, $contentHash)) {
                return $article;
            }
        }

        return null;
    }

    public function message(KbArticle $existing): string
    {
        return "A knowledge base article already covers this: \"{$existing->title}\" ({$existing->status}). Edit that article instead of adding a duplicate.";
    }

    /** Identity key used to catch duplicates inside one CSV import. */
    public function titleKey(string $title, ?string $machine): string
    {
        return $this->normalise($title) . '|' . $this->normalise((string) $machine);
    }

    private function normalise(string $text): string
    {
        // Spacing and punctuation are dropped entirely so "E-03", "E 03" and "E03" compare equal.
        return preg_replace('/[^\p{L}\p{N}]+/u', '', mb_strtolower($text));
    }
}
