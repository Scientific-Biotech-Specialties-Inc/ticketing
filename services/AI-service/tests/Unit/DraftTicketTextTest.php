<?php

namespace Tests\Unit;

use App\Services\GeminiService;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class DraftTicketTextTest extends TestCase
{
    private array $messages = [
        ['role' => 'user', 'content' => 'hello'],
        ['role' => 'user', 'content' => 'my bp monitor screen stays black even after I changed the batteries'],
        ['role' => 'ai', 'content' => 'Which of your items is this about?'],
        ['role' => 'user', 'content' => 'Omicron BP-200'],
    ];

    private function service(string $key = 'test-key'): GeminiService
    {
        config(['services.gemini.api_key' => $key]);

        return new GeminiService();
    }

    private function fakeGemini(string $text): void
    {
        Http::fake(['*:generateContent' => Http::response([
            'candidates' => [['content' => ['parts' => [['text' => $text]]], 'finishReason' => 'STOP']],
        ])]);
    }

    /** A "no Knowledge Base match" escalation after the item gate resolved the customer's item. */
    private function rulesEscalation(): array
    {
        return [
            'escalate' => true,
            'ticket_text_source' => 'rules',
            'asset' => ['machine_ID' => 25, 'name' => 'Omicron BP-200', 'asset_type' => 'equipment', 'label' => 'Omicron BP-200 (SN-123)'],
            'ticket_data' => [
                'title' => 'My bp monitor screen stays black even after I changed the',
                'description' => 'Omicron BP-200',
                'machine_ID' => 25,
                'machine' => 'Omicron BP-200',
            ],
            'ticket_title' => 'My bp monitor screen stays black even after I changed the',
            'ticket_description' => 'Omicron BP-200',
        ];
    }

    public function test_replaces_raw_title_and_description_with_the_gemini_summary(): void
    {
        $this->fakeGemini('{"title": "Display Stays Black (Omicron BP-200)", "description": "The Omicron BP-200 screen stays black. The customer already replaced the batteries."}');

        $result = $this->service()->draftTicketText($this->rulesEscalation(), $this->messages);

        $this->assertSame('Display Stays Black (Omicron BP-200)', $result['ticket_data']['title']);
        $this->assertSame('The Omicron BP-200 screen stays black. The customer already replaced the batteries.', $result['ticket_data']['description']);
        $this->assertSame($result['ticket_data']['title'], $result['ticket_title']);
        $this->assertSame($result['ticket_data']['description'], $result['ticket_description']);
        // The item the gate resolved is kept.
        $this->assertSame(25, $result['ticket_data']['machine_ID']);
    }

    public function test_sends_the_customers_problem_and_item_but_not_greetings_or_ai_turns(): void
    {
        $this->fakeGemini('{"title": "Display Stays Black (Omicron BP-200)", "description": "Screen stays black."}');

        $this->service()->draftTicketText($this->rulesEscalation(), $this->messages);

        Http::assertSent(function (HttpRequest $request) {
            if (!str_contains($request->url(), ':generateContent')) {
                return false;
            }
            $prompt = $request['contents'][0]['parts'][0]['text'];

            return str_contains($prompt, 'Omicron BP-200 (SN-123)')
                && str_contains($prompt, 'screen stays black even after I changed the batteries')
                && !str_contains($prompt, 'Which of your items')
                && !preg_match('/^hello$/m', $prompt);
        });
    }

    public function test_leaves_gemini_written_ticket_text_alone(): void
    {
        Http::fake();
        $result = $this->rulesEscalation();
        $result['ticket_text_source'] = null;

        $this->assertSame($result, $this->service()->draftTicketText($result, $this->messages));
        Http::assertNothingSent();
    }

    public function test_does_nothing_while_the_customer_is_still_picking_an_item(): void
    {
        Http::fake();
        $result = $this->rulesEscalation();
        $result['escalate'] = false;

        $this->assertSame($result, $this->service()->draftTicketText($result, $this->messages));
        Http::assertNothingSent();
    }

    public function test_gemini_failure_keeps_the_original_ticket_text(): void
    {
        Http::fake(['*:generateContent' => Http::response('boom', 500)]);

        $result = $this->service()->draftTicketText($this->rulesEscalation(), $this->messages);

        $this->assertSame($this->rulesEscalation()['ticket_data'], $result['ticket_data']);
    }

    public function test_unusable_reply_keeps_the_original_ticket_text(): void
    {
        $this->fakeGemini('Sure! Here is a title for you.');

        $result = $this->service()->draftTicketText($this->rulesEscalation(), $this->messages);

        $this->assertSame($this->rulesEscalation()['ticket_data'], $result['ticket_data']);
    }

    public function test_no_api_key_makes_no_call(): void
    {
        Http::fake();

        $result = $this->service('')->draftTicketText($this->rulesEscalation(), $this->messages);

        $this->assertSame($this->rulesEscalation(), $result);
        Http::assertNothingSent();
    }

    public function test_a_timed_out_draft_is_not_retried_and_keeps_the_raw_text(): void
    {
        $calls = 0;
        Http::fake(function () use (&$calls) {
            $calls++;
            throw new \Illuminate\Http\Client\ConnectionException('cURL error 28: Operation timed out after 3002 milliseconds');
        });

        $result = $this->service()->draftTicketText($this->rulesEscalation(), $this->messages);

        $this->assertSame($this->rulesEscalation(), $result);
        $this->assertSame(1, $calls);
    }
}
