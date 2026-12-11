<?php

namespace Tests\Feature;

use App\Models\AiConversation;
use App\Services\CustomerAssetClient;
use App\Services\GeminiService;
use Illuminate\Auth\GenericUser;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ChatCustomerAssetListTest extends TestCase
{
    use RefreshDatabase;

    private function customer(): GenericUser
    {
        return new GenericUser(['id' => 6, 'name' => 'Customer 6']);
    }

    private function assets(?array $assets): void
    {
        $this->mock(CustomerAssetClient::class, function ($mock) use ($assets) {
            $mock->shouldReceive('forCustomer')->with(6)->andReturn($assets);
        });
    }

    public function test_machine_list_question_is_answered_without_the_knowledge_base_or_gemini(): void
    {
        $this->assets([
            ['machine_ID' => 24, 'name' => 'Hematology Analyzer', 'asset_type' => 'equipment', 'serial_number' => 'HA-143'],
            ['machine_ID' => 25, 'name' => 'Heart Monitor', 'asset_type' => 'equipment', 'serial_number' => null],
        ]);
        $this->mock(GeminiService::class, fn ($mock) => $mock->shouldNotReceive('generateResponse'));

        $res = $this->actingAs($this->customer(), 'api')
            ->postJson('/api/chat', ['messages' => [['role' => 'user', 'content' => 'what are my machines']]])
            ->assertOk()
            ->assertJsonPath('escalate', false)
            ->assertJsonPath('ticket_data', null)
            ->assertJsonPath('asset_options', []);

        $this->assertStringContainsString('Hematology Analyzer (Serial: HA-143)', $res->json('content'));
        $this->assertStringContainsString('Heart Monitor', $res->json('content'));

        $conversation = AiConversation::find($res->json('conversation_id'));
        $this->assertSame('active', $conversation->status);
        $this->assertSame(6, (int) $conversation->user_id);
    }

    public function test_problem_reports_still_go_through_the_normal_chat(): void
    {
        $this->assets([
            ['machine_ID' => 25, 'name' => 'Heart Monitor', 'asset_type' => 'equipment', 'serial_number' => null],
        ]);
        $this->mock(GeminiService::class, function ($mock) {
            $mock->shouldReceive('generateResponse')->once()->andReturn(['content' => 'Try a power cycle.', 'escalate' => false, 'ticket_data' => null]);
            $mock->shouldReceive('draftTicketText')->andReturnArg(0);
        });

        $this->actingAs($this->customer(), 'api')
            ->postJson('/api/chat', ['messages' => [['role' => 'user', 'content' => 'my heart monitor is not working']]])
            ->assertOk()
            ->assertJsonPath('content', 'Try a power cycle.');
    }
}
