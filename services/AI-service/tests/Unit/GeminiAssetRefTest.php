<?php

namespace Tests\Unit;

use App\Services\GeminiService;
use App\Services\RagService;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * The customer's items reach Gemini as per chat reference numbers, never database ids, and
 * customer facing replies never carry internal record ids.
 */
class GeminiAssetRefTest extends TestCase
{
    private array $assets = [
        ['machine_ID' => 24, 'name' => 'Hematology Analyzer', 'asset_type' => 'equipment', 'serial_number' => 'Shell 143'],
        ['machine_ID' => 25, 'name' => 'Heart Monitor', 'asset_type' => 'equipment', 'serial_number' => 'she 143'],
    ];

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

    private function fakeGemini(string $text): void
    {
        Http::fake(['*' => Http::response([
            'candidates' => [['content' => ['parts' => [['text' => $text]]]]],
        ])]);
    }

    private function ask(GeminiService $service, ?array $knownAsset = null): array
    {
        return $service->generateResponse(
            [['role' => 'user', 'content' => 'My heart monitor screen stays black']],
            null,
            $this->assets,
            $knownAsset
        );
    }

    public function test_prompt_lists_reference_numbers_not_database_ids(): void
    {
        $this->fakeGemini('Try a power cycle.');
        $this->ask($this->service(), $this->assets[1]);

        Http::assertSent(function (Request $request) {
            $prompt = $request->data()['systemInstruction']['parts'][0]['text'];

            return str_contains($prompt, "1: Hematology Analyzer")
                && str_contains($prompt, "2: Heart Monitor")
                && str_contains($prompt, 'Use asset_id 2')
                && !preg_match('/\b2[45]\b/', $prompt);
        });
    }

    public function test_reference_numbers_map_back_to_machine_ids(): void
    {
        $this->fakeGemini("A technician is needed.\n```json\n{\"escalate\": true, \"ticket_title\": \"Monitor blank screen\", \"asset_id\": 2, \"asset_candidates\": [1, 2, 9]}\n```");
        $result = $this->ask($this->service());

        $this->assertSame(25, $result['asset_hints']['asset_id']);
        $this->assertSame([24, 25], $result['asset_hints']['asset_candidates']);
    }

    public function test_unknown_reference_resolves_to_null(): void
    {
        $this->fakeGemini("```json\n{\"escalate\": false, \"asset_id\": 7}\n```");
        $result = $this->ask($this->service());

        $this->assertNull($result['asset_hints']['asset_id']);
    }

    public function test_record_ids_are_stripped_from_the_reply(): void
    {
        $this->fakeGemini("Your registered equipment includes:\n\nHeart Monitor (ID: 25, Serial: she 143)\nHematology Analyzer (ID: 24)\nItem ref #2 is ready.");
        $result = $this->ask($this->service());

        $this->assertStringContainsString('Heart Monitor (Serial: she 143)', $result['content']);
        $this->assertStringContainsString('Hematology Analyzer', $result['content']);
        $this->assertDoesNotMatchRegularExpression('/\bID\s*:\s*\d+/i', $result['content']);
        $this->assertStringNotContainsString('(ID: 24)', $result['content']);
    }
}
