<?php

namespace Tests\Unit;

use App\Services\GeminiService;
use App\Services\RagService;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Sleep;
use Tests\TestCase;

/**
 * Google answers 503 "high demand" during spikes, and the relay can stall. One busy moment
 * must not drop the customer straight to "AI unavailable".
 */
class GeminiChatRetryTest extends TestCase
{
    private const OVERLOADED = ['error' => ['code' => 503, 'message' => 'This model is currently experiencing high demand.', 'status' => 'UNAVAILABLE']];

    private function service(string $model = 'gemini-main-lite', string $backup = 'gemini-backup'): GeminiService
    {
        config([
            'services.gemini.api_key' => 'test-key',
            'services.gemini.model' => $model,
            'services.gemini.backup_model' => $backup,
        ]);
        $rag = $this->createMock(RagService::class);
        $rag->method('retrieve')->willReturn([
            'chunks' => [[
                'article_title' => 'Sysmex XN results not sent to LIS', 'article_category' => 'Software',
                'article_machine' => 'Sysmex XN-1000', 'content' => 'Step 1: Check the LIS link.', 'score' => 0.8,
            ]],
            'duration_ms' => 1.0,
            'matched' => true,
        ]);

        return new GeminiService($rag);
    }

    private function answer(string $text = 'Step 1: **Check the LIS link** — Confirm the host connection icon is green.'): array
    {
        return ['candidates' => [['content' => ['role' => 'model', 'parts' => [['text' => $text]]], 'finishReason' => 'STOP']]];
    }

    private function ask(GeminiService $service): array
    {
        return $service->generateResponse([['role' => 'user', 'content' => 'The sysmex is not sending results to the LIS']]);
    }

    private function chatUrls(): array
    {
        return array_values(array_map(
            fn ($pair) => $pair[0]->url(),
            Http::recorded(fn (HttpRequest $r) => str_contains($r->url(), ':generateContent'))->all()
        ));
    }

    public function test_an_overloaded_main_model_is_answered_by_the_backup_model(): void
    {
        Http::fakeSequence()
            ->push(self::OVERLOADED, 503)
            ->push($this->answer());

        $result = $this->ask($this->service());

        $this->assertStringContainsString('Check the LIS link', $result['content']);
        $this->assertEmpty($result['ai_unavailable'] ?? null);
        $urls = $this->chatUrls();
        $this->assertCount(2, $urls);
        $this->assertStringContainsString('/gemini-main-lite:generateContent', $urls[0]);
        $this->assertStringContainsString('/gemini-backup:generateContent', $urls[1]);
        Sleep::assertNeverSlept();
    }

    public function test_thinking_is_set_per_model(): void
    {
        Http::fakeSequence()
            ->push(self::OVERLOADED, 503)
            ->push($this->answer());

        $this->ask($this->service());

        $sent = array_values(Http::recorded(fn (HttpRequest $r) => str_contains($r->url(), ':generateContent'))->all());
        // Lite models reject thinkingBudget 0; full models need it.
        $this->assertArrayNotHasKey('thinkingConfig', $sent[0][0]['generationConfig']);
        $this->assertSame(['thinkingBudget' => 0], $sent[1][0]['generationConfig']['thinkingConfig']);
    }

    public function test_with_no_backup_the_main_model_is_retried_after_a_pause(): void
    {
        Http::fakeSequence()
            ->push(self::OVERLOADED, 503)
            ->push($this->answer());

        $result = $this->ask($this->service('gemini-main-lite', ''));

        $this->assertStringContainsString('Check the LIS link', $result['content']);
        $urls = $this->chatUrls();
        $this->assertCount(2, $urls);
        $this->assertSame($urls[0], $urls[1]);
        Sleep::assertSleptTimes(1);
    }

    public function test_a_stalled_connection_is_retried_on_the_backup_model(): void
    {
        $calls = 0;
        Http::fake(['*:generateContent' => function () use (&$calls) {
            if ($calls++ === 0) {
                throw new ConnectionException('cURL error 28: Operation timed out after 12000 milliseconds with 0 bytes received');
            }

            return Http::response($this->answer());
        }]);

        $result = $this->ask($this->service());

        $this->assertStringContainsString('Check the LIS link', $result['content']);
        $this->assertSame(2, $calls);
    }

    public function test_when_both_attempts_are_overloaded_the_customer_gets_the_manual_ticket(): void
    {
        Http::fake(['*:generateContent' => Http::response(self::OVERLOADED, 503)]);

        $result = $this->ask($this->service());

        $this->assertTrue($result['ai_unavailable']);
        $this->assertTrue($result['escalate']);
        $this->assertCount(2, $this->chatUrls());
    }

    public function test_an_error_a_retry_cannot_fix_is_not_retried(): void
    {
        Http::fake(['*:generateContent' => Http::response(['error' => ['code' => 400, 'status' => 'INVALID_ARGUMENT']], 400)]);

        $result = $this->ask($this->service());

        $this->assertTrue($result['ai_unavailable']);
        $this->assertCount(1, $this->chatUrls());
    }
}
