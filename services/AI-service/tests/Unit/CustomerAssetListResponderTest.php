<?php

namespace Tests\Unit;

use App\Services\CustomerAssetListResponder;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class CustomerAssetListResponderTest extends TestCase
{
    public static function listQuestions(): array
    {
        return [
            ['what are my machines'],
            ['What are my machines?'],
            ['list my equipment'],
            ['show me my devices please'],
            ['Which software do I have?'],
            ['how many machines do we have'],
            ['what machines do I own'],
            ['can I see our registered equipment'],
            ['what equipment is registered to my account'],
            ['which of my machines are registered'],
        ];
    }

    public static function otherQuestions(): array
    {
        return [
            ['my machine is not working'],
            ['what is wrong with my analyzer, it shows an error'],
            ['my printer is broken, which part should I check'],
            ['how do I reset the heart monitor'],
            ['hello'],
            ['what is your return policy'],
            ['machines'],
            [''],
        ];
    }

    #[DataProvider('listQuestions')]
    public function test_matches_questions_asking_for_the_customers_items(string $question): void
    {
        $this->assertTrue((new CustomerAssetListResponder())->matches($question), $question);
    }

    #[DataProvider('otherQuestions')]
    public function test_ignores_problem_reports_and_unrelated_questions(string $question): void
    {
        $this->assertFalse((new CustomerAssetListResponder())->matches($question), $question);
    }

    public function test_lists_equipment_and_software_with_serials(): void
    {
        $result = (new CustomerAssetListResponder())->respond([
            ['machine_ID' => 24, 'name' => 'Hematology Analyzer', 'asset_type' => 'equipment', 'serial_number' => 'HA-143'],
            ['machine_ID' => 25, 'name' => 'Lab Suite', 'asset_type' => 'software', 'serial_number' => null],
        ]);

        $this->assertFalse($result['escalate']);
        $this->assertNull($result['ticket_data']);
        $this->assertStringContainsString('You have 2 items registered to your account', $result['content']);
        $this->assertStringContainsString("Equipment\n• Hematology Analyzer (Serial: HA-143)", $result['content']);
        $this->assertStringContainsString("Software\n• Lab Suite", $result['content']);
        $this->assertStringNotContainsString('24', $result['content']);
    }

    public function test_says_so_when_nothing_is_registered(): void
    {
        $result = (new CustomerAssetListResponder())->respond([]);

        $this->assertFalse($result['escalate']);
        $this->assertStringContainsString('no equipment or software registered', $result['content']);
    }

    public function test_says_so_when_the_list_cannot_be_loaded(): void
    {
        $result = (new CustomerAssetListResponder())->respond(null);

        $this->assertFalse($result['escalate']);
        $this->assertStringContainsString("couldn't load", $result['content']);
    }
}
