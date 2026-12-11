<?php

namespace Tests\Unit;

use App\Services\KbLexicalMatcher;
use PHPUnit\Framework\TestCase;

class KbLexicalMatcherTest extends TestCase
{
    private KbLexicalMatcher $matcher;

    protected function setUp(): void
    {
        parent::setUp();
        $this->matcher = new KbLexicalMatcher();
    }

    public function test_machine_matches_regardless_of_spacing_and_punctuation(): void
    {
        foreach (['Sysmex XN-550 shows a flag', 'my sysmex xn550 is stuck', 'the XN 550 will not start', 'xn-550 printer'] as $query) {
            $result = $this->matcher->match($query, 'Sysmex XN-550', [], null);
            $this->assertTrue($result['hit'], "Expected machine hit for: {$query}");
            $this->assertContains('machine', $result['reasons']);
        }
    }

    public function test_machine_does_not_match_a_longer_model_number(): void
    {
        $this->assertFalse($this->matcher->match('our XN-5500 is down', 'Sysmex XN-550', [], null)['hit']);
    }

    public function test_brand_alone_or_bare_number_is_not_a_machine_hit(): void
    {
        $this->assertFalse($this->matcher->match('the sysmex analyzer is slow', 'Sysmex 500', [], null)['hit']);
        $this->assertFalse($this->matcher->match('server returns error 500', 'Sysmex 500', [], null)['hit']);
        $this->assertTrue($this->matcher->match('sysmex 500 not printing', 'Sysmex 500', [], null)['hit']);
    }

    public function test_tag_matches_as_whole_phrase_from_array_json_or_text(): void
    {
        $this->assertTrue($this->matcher->match('LIS link keeps dropping', null, ['lis', 'serial'], null)['hit']);
        $this->assertTrue($this->matcher->match('LIS link keeps dropping', null, '["lis"]', null)['hit']);
        $this->assertTrue($this->matcher->match('mysql timeout on login', null, 'mysql;timeout', null)['hit']);
        $this->assertFalse($this->matcher->match('the display is blank', null, ['lis'], null)['hit']);
        $this->assertFalse($this->matcher->match('english display', null, ['lis'], null)['hit']);
    }

    public function test_title_needs_two_distinctive_words_with_loose_word_endings(): void
    {
        $title = 'Resolving Printer Paper Jam';
        $this->assertTrue($this->matcher->match('paper keeps jamming in the printing tray', null, null, $title)['hit']);
        $this->assertFalse($this->matcher->match('paper tray is empty', null, null, $title)['hit']);
    }

    public function test_title_with_only_generic_words_never_matches(): void
    {
        $this->assertFalse($this->matcher->match('troubleshooting guide error', null, null, 'Troubleshooting Guide Error')['hit']);
    }

    public function test_empty_query_or_article_fields_do_not_match(): void
    {
        $this->assertFalse($this->matcher->match('', 'Sysmex XN-550', ['lis'], 'Printer Paper Jam')['hit']);
        $this->assertFalse($this->matcher->match('anything here', null, null, null)['hit']);
    }
}
