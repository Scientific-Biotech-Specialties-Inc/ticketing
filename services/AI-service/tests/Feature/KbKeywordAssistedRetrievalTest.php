<?php

namespace Tests\Feature;

use App\Models\KbArticle;
use App\Services\RagService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * A customer who names the article's machine, a tag or its title words gets the article even when
 * the semantic score sits just under KB_MIN_SCORE, but never below KB_LEXICAL_MIN_SCORE.
 */
class KbKeywordAssistedRetrievalTest extends TestCase
{
    use RefreshDatabase;

    private RagService $rag;
    private KbArticle $article;

    protected function setUp(): void
    {
        parent::setUp();
        $this->rag = app(RagService::class);

        $this->article = KbArticle::create([
            'title' => 'Analyzer Transmission Recovery',
            'category' => 'Troubleshooting Guides',
            'machine' => 'Sysmex XN-550',
            'tags' => ['lis', 'serial'],
            'status' => 'Published',
        ]);
        $this->rag->indexArticle($this->article, "Results do not reach the LIS.\n\n1. Check the driver.\n2. Reseat the cable.");
        $this->rag->publishArticle($this->article);
    }

    /** Semantic cutoff no fake vector can reach, keyword floor that any score passes. */
    private function strictSemanticLooseKeyword(): void
    {
        config(['services.kb.min_score' => 0.99, 'services.kb.lexical_min_score' => 0.0]);
    }

    public function test_naming_the_machine_matches_below_the_semantic_cutoff(): void
    {
        $this->strictSemanticLooseKeyword();

        $result = $this->rag->retrieve('our xn550 stopped sending anything');

        $this->assertTrue($result['matched']);
        $this->assertSame($this->article->id, $result['chunks'][0]['article_id']);
    }

    public function test_a_tag_in_the_message_matches_below_the_semantic_cutoff(): void
    {
        $this->strictSemanticLooseKeyword();

        $this->assertTrue($this->rag->retrieve('nothing shows up in LIS today')['matched']);
    }

    public function test_no_keyword_evidence_keeps_the_semantic_cutoff(): void
    {
        $this->strictSemanticLooseKeyword();

        $this->assertFalse($this->rag->retrieve('the coffee machine is leaking water')['matched']);
    }

    public function test_keyword_never_pulls_in_an_article_below_the_keyword_floor(): void
    {
        config(['services.kb.min_score' => 0.99, 'services.kb.lexical_min_score' => 0.98]);

        $this->assertFalse($this->rag->retrieve('our xn550 stopped sending anything')['matched']);
    }

    public function test_keyword_floor_is_capped_at_the_semantic_cutoff(): void
    {
        config(['services.kb.min_score' => 0.5, 'services.kb.lexical_min_score' => 0.9]);

        $this->assertSame(0.5, $this->rag->lexicalMinScore());
    }

    public function test_named_machine_outranks_a_close_article_for_another_machine(): void
    {
        $other = KbArticle::create([
            'title' => 'Analyzer Transmission Recovery (older model)',
            'category' => 'Troubleshooting Guides',
            'machine' => 'Sysmex XN-1000',
            'tags' => [],
            'status' => 'Published',
        ]);
        $this->rag->indexArticle($other, "Results do not reach the LIS.\n\n1. Check the driver.\n2. Reseat the cable.");
        $this->rag->publishArticle($other);
        // Make the other machine's article the newer one, which would win a close tie on its own.
        KbArticle::whereKey($other->id)->update(['updated_at' => now()->addDay()]);

        $ranked = array_values($this->rag->rankArticles('XN-550 results do not reach the LIS'));

        $this->assertSame($this->article->id, $ranked[0]['article_id']);
        $this->assertSame(['machine', 'tag'], $ranked[0]['lexical_reasons']);
    }
}
