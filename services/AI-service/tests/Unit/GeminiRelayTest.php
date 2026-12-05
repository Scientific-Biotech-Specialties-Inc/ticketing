<?php

namespace Tests\Unit;

use App\Services\EmbeddingClient;
use App\Services\GeminiService;
use App\Services\RagService;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class GeminiRelayTest extends TestCase
{
    private const RELAY = 'https://relay.example.test/v1beta/models';
    private const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/models';

    private function chatService(): GeminiService
    {
        $rag = $this->createMock(RagService::class);
        $rag->method('retrieve')->willReturn([
            'chunks' => [[
                'article_title' => 'Printer reset', 'article_category' => 'Hardware',
                'article_machine' => null, 'content' => 'Power cycle the printer.', 'score' => 0.9,
            ]],
            'duration_ms' => 1.0,
            'matched' => true,
        ]);

        return new GeminiService($rag);
    }

    private function chat(): void
    {
        Http::fake(['*' => Http::response([
            'candidates' => [['content' => ['parts' => [['text' => 'Try a power cycle.']]]]],
        ])]);

        $this->chatService()->generateResponse([['role' => 'user', 'content' => 'Printer not working']]);
    }

    private function embed(): void
    {
        config(['services.kb.embedding_dims' => 3]);
        Http::fake(['*' => Http::response(['embeddings' => [['values' => [0.1, 0.2, 0.3]]]])]);

        (new EmbeddingClient())->embedOne('printer not working');
    }

    public function test_chat_uses_relay_url_and_token_when_configured(): void
    {
        config([
            'services.gemini.api_key' => 'test-key',
            'services.gemini.base_url' => self::RELAY,
            'services.gemini.relay_token' => 'relay-secret',
        ]);

        $this->chat();

        Http::assertSent(fn (Request $request) => str_starts_with($request->url(), self::RELAY . '/')
            && $request->hasHeader('X-Relay-Token', 'relay-secret')
            && $request->hasHeader('x-goog-api-key', 'test-key'));
    }

    public function test_chat_calls_google_directly_without_relay_header_by_default(): void
    {
        config([
            'services.gemini.api_key' => 'test-key',
            'services.gemini.base_url' => self::GOOGLE,
            'services.gemini.relay_token' => '',
        ]);

        $this->chat();

        Http::assertSent(fn (Request $request) => str_starts_with($request->url(), self::GOOGLE . '/')
            && ! $request->hasHeader('X-Relay-Token'));
    }

    public function test_embeddings_use_relay_url_and_token_when_configured(): void
    {
        config([
            'services.gemini.api_key' => 'test-key',
            'services.gemini.base_url' => self::RELAY,
            'services.gemini.relay_token' => 'relay-secret',
        ]);

        $this->embed();

        Http::assertSent(fn (Request $request) => $request->url() === self::RELAY . '/gemini-embedding-001:batchEmbedContents'
            && $request->hasHeader('X-Relay-Token', 'relay-secret'));
    }

    public function test_embeddings_call_google_directly_without_relay_header_by_default(): void
    {
        config([
            'services.gemini.api_key' => 'test-key',
            'services.gemini.base_url' => self::GOOGLE,
            'services.gemini.relay_token' => '',
        ]);

        $this->embed();

        Http::assertSent(fn (Request $request) => str_starts_with($request->url(), self::GOOGLE . '/')
            && ! $request->hasHeader('X-Relay-Token'));
    }
}
