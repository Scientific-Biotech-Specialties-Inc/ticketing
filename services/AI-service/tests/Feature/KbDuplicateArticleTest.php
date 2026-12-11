<?php

namespace Tests\Feature;

use App\Models\KbArticle;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * The knowledge base refuses a second article that covers the same SOP.
 */
class KbDuplicateArticleTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        Storage::fake('public');
        $this->actingAsSuperAdmin('Alice SuperAdmin');
    }

    private function create(array $fields)
    {
        return $this->postJson('/api/articles', array_merge(['category' => 'Troubleshooting Guides'], $fields));
    }

    public function test_same_title_for_same_machine_is_rejected_ignoring_case_and_punctuation(): void
    {
        $this->create(['title' => 'Paper Jam E-03', 'machine' => 'HP LaserJet', 'content' => 'Open tray 2 and remove the sheet.'])
            ->assertStatus(201);

        $res = $this->create(['title' => '  paper jam e03 ', 'machine' => 'hp laserjet', 'content' => 'Different wording entirely.']);

        $res->assertStatus(409)->assertJson(['success' => false, 'error_code' => 'DUPLICATE_ARTICLE']);
        $this->assertStringContainsString('Paper Jam E-03', $res->json('message'));
        $this->assertSame(1, KbArticle::count());
    }

    public function test_same_title_for_a_different_machine_is_allowed(): void
    {
        $this->create(['title' => 'Paper Jam', 'machine' => 'HP LaserJet', 'content' => 'Steps for the HP.'])->assertStatus(201);
        $this->create(['title' => 'Paper Jam', 'machine' => 'Canon iR', 'content' => 'Steps for the Canon.'])->assertStatus(201);

        $this->assertSame(2, KbArticle::count());
    }

    public function test_identical_content_under_another_title_is_rejected(): void
    {
        $body = 'Power cycle the unit, wait 30 seconds, then reseat the toner cartridge.';
        $this->create(['title' => 'Toner not detected', 'content' => $body])->assertStatus(201);

        $this->create(['title' => 'Cartridge error', 'content' => $body])
            ->assertStatus(409)->assertJson(['error_code' => 'DUPLICATE_ARTICLE']);
    }

    public function test_renaming_an_article_onto_another_articles_title_is_rejected(): void
    {
        $this->create(['title' => 'Fuser overheating', 'content' => 'Let it cool down.'])->assertStatus(201);
        $second = $this->create(['title' => 'Drum replacement', 'content' => 'Swap the drum unit.'])->assertStatus(201);
        $id = $second->json('data.id');

        $this->putJson("/api/articles/{$id}", ['title' => 'FUSER overheating!'])
            ->assertStatus(409)->assertJson(['error_code' => 'DUPLICATE_ARTICLE']);
        $this->assertSame('Drum replacement', KbArticle::find($id)->title);
    }

    public function test_editing_an_article_without_changing_identity_is_allowed(): void
    {
        $res = $this->create(['title' => 'Fuser overheating', 'content' => 'Let it cool down.'])->assertStatus(201);

        $this->putJson('/api/articles/' . $res->json('data.id'), ['category' => 'Maintenance', 'title' => 'Fuser overheating'])
            ->assertStatus(200);
    }

    public function test_csv_import_skips_rows_already_in_the_kb_and_repeated_in_the_file(): void
    {
        $this->create(['title' => 'Existing SOP', 'content' => 'Already here.'])->assertStatus(201);

        $csv = "Title,Category,Machine_Model,Symptoms,Steps,Warning,Tags\n"
            . "Existing SOP,Troubleshooting Guides,,Old symptom,Step one,,\n"
            . "Brand new SOP,Troubleshooting Guides,,New symptom,Step one,,\n"
            . "Another SOP,Troubleshooting Guides,,Other symptom,Step one,,\n"
            . "brand new sop!,Troubleshooting Guides,,Repeat symptom,Step two,,\n";
        $file = UploadedFile::fake()->createWithContent('kb.csv', $csv);

        $res = $this->postJson('/api/articles/import-csv', ['file' => $file]);

        $res->assertStatus(201)->assertJson(['count' => 2, 'duplicates' => 2]);
        $this->assertSame(3, KbArticle::count());
    }
}
