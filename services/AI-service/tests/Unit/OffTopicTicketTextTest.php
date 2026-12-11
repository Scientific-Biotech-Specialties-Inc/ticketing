<?php

namespace Tests\Unit;

use App\Services\GeminiService;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * A customer who first asks something off topic ("What is 1+1?") and then reports a real problem
 * gets a ticket titled and described from the real problem, not from the refused question.
 */
class OffTopicTicketTextTest extends TestCase
{
    private array $messages = [
        ['role' => 'user', 'content' => 'What is 1+1'],
        ['role' => 'assistant', 'content' => GeminiService::OFF_TOPIC_REPLY],
        ['role' => 'user', 'content' => 'my bp monitor screen stays black even after I changed the batteries'],
    ];

    private function service(string $key = 'test-key'): GeminiService
    {
        config(['services.gemini.api_key' => $key]);

        return new GeminiService();
    }

    public function test_drops_customer_messages_refused_as_off_topic(): void
    {
        $kept = $this->service()->withoutOffTopicTurns($this->messages);

        $this->assertSame([
            ['role' => 'assistant', 'content' => GeminiService::OFF_TOPIC_REPLY],
            ['role' => 'user', 'content' => 'my bp monitor screen stays black even after I changed the batteries'],
        ], $kept);
    }

    public function test_keeps_the_latest_message_and_messages_with_a_normal_reply(): void
    {
        $messages = [
            ['role' => 'user', 'content' => 'my printer is jammed'],
            ['role' => 'ai', 'content' => 'Which of your items is this about?'],
            ['role' => 'user', 'content' => 'What is 1+1'],
        ];

        $this->assertSame($messages, $this->service()->withoutOffTopicTurns($messages));
    }

    public function test_title_is_built_from_the_real_problem(): void
    {
        $derive = new \ReflectionMethod(GeminiService::class, 'deriveTitleFromMessages');
        $derive->setAccessible(true);

        $this->assertSame(
            'My bp monitor screen stays black even after I changed the ba',
            $derive->invoke($this->service(), $this->messages)
        );
    }

    public function test_ticket_draft_prompt_leaves_out_the_off_topic_question(): void
    {
        Http::fake(['*:generateContent' => Http::response([
            'candidates' => [['content' => ['parts' => [['text' => '{"title": "Display Stays Black", "description": "The screen stays black."}']]], 'finishReason' => 'STOP']],
        ])]);

        $result = $this->service()->draftTicketText([
            'escalate' => true,
            'ticket_text_source' => 'rules',
            'ticket_data' => ['title' => 'What is 1+1', 'description' => 'What is 1+1'],
        ], $this->messages);

        $this->assertSame('Display Stays Black', $result['ticket_data']['title']);
        Http::assertSent(function (HttpRequest $request) {
            $prompt = json_encode($request->data());

            return str_contains($prompt, 'bp monitor screen stays black') && !str_contains($prompt, 'What is 1+1');
        });
    }
}
