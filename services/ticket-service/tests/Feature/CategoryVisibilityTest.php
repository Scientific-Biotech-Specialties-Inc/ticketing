<?php

namespace Tests\Feature;

use App\Models\Employee;
use App\Services\CategoryVisibilityService;
use App\Services\TicketCacheService;
use App\Services\TicketNumberGeneratorService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Category branch visibility: a category with no problem_category_branches rows is visible to
 * every branch; one with rows only to those branches. The intake payload carries the set, and
 * every create and reclassify path enforces it on the server.
 */
class CategoryVisibilityTest extends TestCase
{
    use DatabaseTransactions;

    private const PRS_SECRET = 'test-prs-secret';

    private object $makati;
    private object $cebu;
    private string $uid;
    private int $scopedCategory;
    private ?array $numberFormat = null;

    protected function setUp(): void
    {
        parent::setUp();
        Event::fake();

        $this->uid = substr(uniqid(), -8);
        $this->makati = $this->branch('mkt', 'MKT' . substr($this->uid, -4));
        $this->cebu = $this->branch('ceb', 'CEB' . substr($this->uid, -4));
        config([
            'services.tickets.default_branch' => $this->makati->slug,
            'services.prs.secret' => self::PRS_SECRET,
            'services.prs.ticket_url_base' => 'https://ts.test',
        ]);

        if (!DB::table('ticket_types')->where('type_name', 'Internal')->exists()) {
            DB::table('ticket_types')->insert(['type_name' => 'Internal', 'created_at' => now(), 'updated_at' => now()]);
        }

        $this->scopedCategory = $this->category("Makati Only {$this->uid}", [$this->makati->slug]);

        Http::fake([
            '*/api/ticket-configurations/number_format*' => fn () => $this->numberFormat === null
                ? Http::response([], 503)
                : Http::response(['value' => $this->numberFormat], 200),
            '*/ticket-configurations/limits' => Http::response(['value' => ['isUnlimited' => true, 'limit' => 100]], 200),
            '*' => Http::response(['ok' => true, 'attachments' => []], 200),
        ]);
        Cache::forget('ticket:config:number_format');
        app(TicketCacheService::class)->forgetFormOptions();
    }

    private function branch(string $tag, string $code): object
    {
        $id = DB::table('branches')->insertGetId([
            'slug' => "vis-{$tag}-{$this->uid}",
            'name' => "Visibility {$tag} {$this->uid}",
            'code' => $code,
            'is_active' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        return DB::table('branches')->where('id', $id)->first();
    }

    private function category(string $name, array $slugs = [], bool $systemDefault = false): int
    {
        $id = DB::table('problem_categories')->insertGetId([
            'category_name' => $name,
            'is_active' => 1,
            'is_system_default' => $systemDefault,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        app(CategoryVisibilityService::class)->replace($id, $slugs);

        return $id;
    }

    private function employee(object $branch, string $role = 'service'): Employee
    {
        return Employee::create([
            'emp_id' => random_int(810000, 819999),
            'first_name' => 'Visibility',
            'last_name' => 'Tester',
            'email' => 'vis.' . uniqid() . '@branch.test',
            'role' => $role,
            'department' => 'Service',
            'position_level' => 'Employee',
            'branch_id' => $branch->id,
            'branch' => $branch->name,
            'is_active' => 1,
            'password_hash' => bcrypt('password'),
        ]);
    }

    private function superAdmin(): Employee
    {
        return $this->employee($this->makati, 'superadmin');
    }

    private function createInternal(Employee $user, int $categoryId)
    {
        return $this->actingAs($user)->postJson('/api/tickets/internal', [
            'problem_category_ID' => $categoryId,
            'equipment_name' => 'Infusion Pump',
            'title' => 'Pump Alarm Keeps Sounding',
            'description' => 'The pump alarm sounds every few minutes.',
        ]);
    }

    private function ticket(int $categoryId, string $branchSlug): int
    {
        return DB::table('tickets')->insertGetId([
            'ticket_number' => "VIS-{$this->uid}-" . random_int(1000, 9999),
            'title' => 'Existing Ticket',
            'problem_category_ID' => $categoryId,
            'branch_id' => $branchSlug,
            'created_by' => DB::table('clients')->value('id') ?? 1,
            'ticket_type_ID' => 1,
            'ticket_status_ID' => 1,
            'priority_ID' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_form_options_carry_branch_ids_and_the_effective_branch(): void
    {
        $res = $this->actingAs($this->employee($this->cebu))->getJson('/api/ticket-form-options')->assertOk();

        $row = collect($res->json('problem_categories'))->firstWhere('problem_category_ID', $this->scopedCategory);
        $this->assertSame([$this->makati->slug], $row['branch_ids']);
        $option = collect($res->json('category_options'))->firstWhere('value', $this->scopedCategory);
        $this->assertSame([$this->makati->slug], $option['branch_ids']);

        $this->assertSame($this->makati->slug, $res->json('default_branch_id'));
        $this->assertSame($this->cebu->slug, $res->json('effective_branch_id'));
    }

    public function test_internal_ticket_is_accepted_only_for_a_branch_that_sees_the_category(): void
    {
        $this->createInternal($this->employee($this->makati), $this->scopedCategory)->assertSuccessful();

        $this->createInternal($this->employee($this->cebu), $this->scopedCategory)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['problem_category_ID' => CategoryVisibilityService::NOT_AVAILABLE_MESSAGE]);
    }

    public function test_a_category_without_rows_is_visible_to_every_branch(): void
    {
        $everyone = $this->category("Everyone {$this->uid}");

        $this->createInternal($this->employee($this->cebu), $everyone)->assertSuccessful();
    }

    public function test_prs_gets_category_not_available(): void
    {
        $requester = $this->employee($this->cebu);

        $this->withHeaders(['X-Internal-Secret' => self::PRS_SECRET])->post('/api/internal/prs/tickets', [
            'prs_request_id' => 'PRS-VIS-' . uniqid(),
            'prs_equipment_id' => 'PRS-EQ-1',
            'equipment_name' => 'Ultrasound Scanner',
            'email' => $requester->email,
            'title' => 'Scanner probe not reading',
            'category' => "Makati Only {$this->uid}",
            'branch' => $this->cebu->slug,
            'description' => 'No image.',
        ])->assertStatus(422)->assertJson(['code' => 'CATEGORY_NOT_AVAILABLE']);
    }

    public function test_system_default_categories_reject_branch_ids_and_stay_visible(): void
    {
        $system = $this->category("System Default {$this->uid}", [], true);

        $this->actingAs($this->superAdmin())
            ->putJson("/api/superadmin/ticket-categories/{$system}", [
                'name' => "System Default {$this->uid}",
                'branch_ids' => [$this->makati->slug],
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['branch_ids' => CategoryVisibilityService::SYSTEM_CATEGORY_MESSAGE]);

        $this->assertTrue(app(CategoryVisibilityService::class)->visibleTo($system, $this->cebu->slug));
    }

    public function test_reclassify_to_a_category_hidden_from_the_ticket_branch_is_rejected(): void
    {
        $everyone = $this->category("Reclass Source {$this->uid}");
        $ticketId = $this->ticket($everyone, $this->cebu->slug);

        $this->actingAs($this->employee($this->cebu, 'customer service'))
            ->patchJson("/api/tickets/{$ticketId}/classification", ['problem_category_ID' => $this->scopedCategory])
            ->assertStatus(422)
            ->assertJsonPath('errors.problem_category_ID.0', CategoryVisibilityService::NOT_AVAILABLE_MESSAGE);

        $this->assertSame($everyone, (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('problem_category_ID'));
    }

    public function test_narrowing_never_touches_existing_tickets(): void
    {
        $category = $this->category("Narrowed {$this->uid}");
        $ticketId = $this->ticket($category, $this->cebu->slug);

        app(CategoryVisibilityService::class)->replace($category, [$this->makati->slug]);

        $this->assertSame($category, (int) DB::table('tickets')->where('ticket_ID', $ticketId)->value('problem_category_ID'));
        $this->assertSame(1, DB::table('tickets')->where('problem_category_ID', $category)->where('branch_id', $this->cebu->slug)->count());
    }

    public function test_rescoping_shows_on_the_next_form_options_request(): void
    {
        $category = $this->category("Cache Check {$this->uid}");
        $this->getJson('/api/ticket-form-options')->assertOk();

        $this->actingAs($this->superAdmin())
            ->putJson("/api/superadmin/ticket-categories/{$category}", [
                'name' => "Cache Check {$this->uid}",
                'branch_ids' => [$this->cebu->slug],
            ])
            ->assertOk()
            ->assertJsonPath('category.branch_ids', [$this->cebu->slug]);

        $row = collect($this->getJson('/api/ticket-form-options')->json('category_options'))->firstWhere('value', $category);
        $this->assertSame([$this->cebu->slug], $row['branch_ids']);
    }

    public function test_superadmin_create_defaults_to_all_branches_and_rejects_duplicates(): void
    {
        $res = $this->actingAs($this->superAdmin())
            ->postJson('/api/superadmin/ticket-categories', ['name' => "Fresh Global {$this->uid}"])
            ->assertStatus(201);
        $this->assertSame([], $res->json('category.branch_ids'));

        $this->actingAs($this->superAdmin())
            ->postJson('/api/superadmin/ticket-categories', ['name' => strtoupper("Makati Only {$this->uid}")])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['category_name' => CategoryVisibilityService::DUPLICATE_NAME_MESSAGE]);
    }

    private function slaOverride(int $categoryId, string $categoryName): void
    {
        DB::table('branch_sla_policies')->insert([
            'branch_id' => $this->makati->slug,
            'category_id' => $categoryId,
            'category_name' => $categoryName,
            'priority' => 'High',
            'resolution_time_limit' => 120,
            'response_time_limit' => 30,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_superadmin_rename_carries_over_to_branch_sla_overrides(): void
    {
        $this->slaOverride($this->scopedCategory, "Makati Only {$this->uid}");

        $this->actingAs($this->superAdmin())
            ->putJson("/api/superadmin/ticket-categories/{$this->scopedCategory}", ['name' => "Renamed {$this->uid}"])
            ->assertOk();

        $this->assertSame(
            "Renamed {$this->uid}",
            DB::table('branch_sla_policies')->where('category_id', $this->scopedCategory)->value('category_name')
        );
    }

    public function test_superadmin_delete_is_blocked_while_open_tickets_use_the_category(): void
    {
        $this->ticket($this->scopedCategory, $this->makati->slug);

        $this->actingAs($this->superAdmin())
            ->deleteJson("/api/superadmin/ticket-categories/{$this->scopedCategory}")
            ->assertStatus(409)
            ->assertJson(['code' => 'CATEGORY_IN_USE_OPEN_TICKETS', 'open_ticket_count' => 1]);

        $this->assertTrue((bool) DB::table('problem_categories')
            ->where('problem_category_ID', $this->scopedCategory)
            ->value('is_active'));
    }

    public function test_superadmin_delete_deactivates_a_category_with_only_closed_tickets(): void
    {
        $ticketId = $this->ticket($this->scopedCategory, $this->makati->slug);
        DB::table('tickets')->where('ticket_ID', $ticketId)->update(['ticket_status_ID' => 4]);

        $this->actingAs($this->superAdmin())
            ->deleteJson("/api/superadmin/ticket-categories/{$this->scopedCategory}")
            ->assertOk()
            ->assertJson(['deleted' => false]);

        $this->assertFalse((bool) DB::table('problem_categories')
            ->where('problem_category_ID', $this->scopedCategory)
            ->value('is_active'));
    }

    public function test_superadmin_delete_removes_an_unused_category_and_its_sla_overrides(): void
    {
        $this->slaOverride($this->scopedCategory, "Makati Only {$this->uid}");

        $this->actingAs($this->superAdmin())
            ->deleteJson("/api/superadmin/ticket-categories/{$this->scopedCategory}")
            ->assertOk()
            ->assertJson(['deleted' => true]);

        $this->assertFalse(DB::table('problem_categories')->where('problem_category_ID', $this->scopedCategory)->exists());
        $this->assertFalse(DB::table('branch_sla_policies')->where('category_name', "Makati Only {$this->uid}")->exists());
    }

    public function test_superadmin_config_reports_ticket_counts_per_category(): void
    {
        $this->ticket($this->scopedCategory, $this->makati->slug);

        $rows = $this->actingAs($this->superAdmin())
            ->getJson('/api/superadmin/config')
            ->assertOk()
            ->json('ticket_categories');

        $row = collect($rows)->firstWhere('id', $this->scopedCategory);
        $this->assertSame(1, $row['ticket_count']);
        $this->assertSame(1, $row['open_ticket_count']);
    }

    public function test_non_superadmin_cannot_scope_a_category(): void
    {
        $this->actingAs($this->employee($this->makati))
            ->postJson('/api/superadmin/ticket-categories', [
                'name' => "Forbidden {$this->uid}",
                'branch_ids' => [$this->makati->slug],
            ])
            ->assertStatus(403);
    }

    public function test_ticket_number_carries_the_resolved_branch_code_when_enabled(): void
    {
        $generator = app(TicketNumberGeneratorService::class);

        $this->numberFormat = ['prefix' => 'TKT', 'includeBranchCode' => true, 'includeDeptCode' => true, 'dateSegment' => 'none', 'digitLength' => 4];
        Cache::forget('ticket:config:number_format');
        $withBoth = $generator->generateNextTicketNumber('SVC', null, $generator->branchCodeFor($this->makati->slug));
        $this->assertMatchesRegularExpression('/^TKT-' . preg_quote(strtoupper($this->makati->code), '/') . '-SVC-\d{4,}$/', $withBoth);

        $noCode = $generator->generateNextTicketNumber('SVC', null, null);
        $this->assertMatchesRegularExpression('/^TKT-SVC-\d{4,}$/', $noCode);

        $this->numberFormat['includeBranchCode'] = false;
        Cache::forget('ticket:config:number_format');
        $off = $generator->generateNextTicketNumber('SVC', null, $generator->branchCodeFor($this->makati->slug));
        $this->assertMatchesRegularExpression('/^TKT-SVC-\d{4,}$/', $off);
    }

    public function test_internal_ticket_number_uses_the_requesters_resolved_branch(): void
    {
        $this->numberFormat = ['prefix' => 'TKT', 'includeBranchCode' => true, 'includeDeptCode' => false, 'dateSegment' => 'none', 'digitLength' => 4];
        Cache::forget('ticket:config:number_format');
        $everyone = $this->category("Number Branch {$this->uid}");

        $res = $this->createInternal($this->employee($this->cebu), $everyone)->assertSuccessful();

        $number = DB::table('tickets')->where('ticket_ID', $res->json('ticket.ticket_ID'))->value('ticket_number');
        $this->assertStringStartsWith('TKT-' . strtoupper($this->cebu->code) . '-', $number);
    }
}
