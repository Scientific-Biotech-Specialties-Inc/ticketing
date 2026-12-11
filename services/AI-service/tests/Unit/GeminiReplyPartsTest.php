<?php

namespace Tests\Unit;

use App\Services\GeminiService;
use App\Services\RagService;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Gemini can split one answer across several parts. The customer must see the whole answer,
 * never just the first fragment ("Step").
 */
class GeminiReplyPartsTest extends TestCase
{
    private function service(): GeminiService
    {
        config(['services.gemini.api_key' => 'test-key']);
        $rag = $this->createMock(RagService::class);
        $rag->method('retrieve')->willReturn([
            'chunks' => [[
                'article_title' => 'Monitor reset', 'article_category' => 'Hardware',
                'article_machine' => null, 'content' => 'Power cycle the unit.', 'score' => 0.9,
            ]],
            'duration_ms' => 1.0,
            'matched' => true,
        ]);

        return new GeminiService($rag);
    }

    private function reply(array $parts, string $finishReason = 'STOP'): array
    {
        return [
            'candidates' => [[
                'content' => ['role' => 'model', 'parts' => $parts],
                'finishReason' => $finishReason,
            ]],
        ];
    }

    private function ask(GeminiService $service): array
    {
        return $service->generateResponse([['role' => 'user', 'content' => 'My heart monitor screen stays black']]);
    }

    public function test_a_reply_split_across_parts_is_joined(): void
    {
        Http::fake(['*' => Http::response($this->reply([
            ['text' => 'Step'],
            ['text' => ' 1: **Power cycle** — Turn the monitor off for 30 seconds, then on again.'],
        ]))]);

        $result = $this->ask($this->service());

        $this->assertSame('Step 1: **Power cycle** — Turn the monitor off for 30 seconds, then on again.', $result['content']);
        Http::assertSentCount(1);
    }

    public function test_thought_parts_are_left_out_of_the_reply(): void
    {
        Http::fake(['*' => Http::response($this->reply([
            ['text' => 'The user has a black screen, so suggest a power cycle.', 'thought' => true],
            ['text' => 'Step 1: **Power cycle** — Turn the monitor off and on again.'],
        ]))]);

        $result = $this->ask($this->service());

        $this->assertSame('Step 1: **Power cycle** — Turn the monitor off and on again.', $result['content']);
    }

    public function test_a_one_word_reply_is_retried_once_and_the_full_answer_is_kept(): void
    {
        Http::fakeSequence()
            ->push($this->reply([['text' => 'Step']]))
            ->push($this->reply([['text' => 'Step 1: **Check the cable** — Reseat the power cable firmly.']]));

        $result = $this->ask($this->service());

        $this->assertSame('Step 1: **Check the cable** — Reseat the power cable firmly.', $result['content']);
        Http::assertSentCount(2);
    }

    public function test_a_reply_stopped_at_the_token_limit_is_retried(): void
    {
        Http::fakeSequence()
            ->push($this->reply([['text' => 'Step 1: **Check the cable** — Reseat']], 'MAX_TOKENS'))
            ->push($this->reply([['text' => 'Step 1: **Check the cable** — Reseat the power cable firmly, then power on.']]));

        $result = $this->ask($this->service());

        $this->assertSame('Step 1: **Check the cable** — Reseat the power cable firmly, then power on.', $result['content']);
        Http::assertSentCount(2);
    }

    public function test_a_failed_retry_keeps_the_first_reply(): void
    {
        Http::fakeSequence()
            ->push($this->reply([['text' => 'Step']]))
            ->push('boom', 500);

        $result = $this->ask($this->service());

        $this->assertSame('Step', $result['content']);
        Http::assertSentCount(2);
    }

    public function test_a_normal_reply_is_not_retried(): void
    {
        Http::fake(['*' => Http::response($this->reply([
            ['text' => 'Step 1: **Power cycle** — Turn the monitor off and on again.'],
        ]))]);

        $this->ask($this->service());

        Http::assertSentCount(1);
    }

    public function test_category_classification_reads_json_split_across_parts(): void
    {
        config(['services.gemini.api_key' => 'test-key']);
        Http::fake(['*' => Http::response($this->reply([
            ['text' => '{"category_id": 3, '],
            ['text' => '"confidence": 0.95, "reasoning": "Display hardware."}'],
        ]))]);

        $result = (new GeminiService())->classifyCategory(
            'Monitor screen black',
            'The bedside monitor shows nothing',
            [['id' => 3, 'name' => 'Hardware'], ['id' => 4, 'name' => 'Software']]
        );

        $this->assertSame(3, $result['category_id'] ?? null);
    }
}
