<?php

namespace Tests\Feature;

use App\Models\Employee;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * The CS queue shows each CS employee only the tickets of their own SBSI branch, which is the
 * branch of the ticket's equipment. Head of CS and super admins see every branch.
 */
class CsBranchQueueTest extends TestCase
{
    use DatabaseTransactions;

    private string $token;
    private int $makatiTicket;
    private int $isabelaTicket;

    protected function setUp(): void
    {
        parent::setUp();
        Http::fake(['*' => Http::response(['status' => 'success'], 200)]);
        Cache::flush();

        $this->seedBranch('csq-makati', 'CSQ Makati', 'CQM');
        $this->seedBranch('csq-isabela', 'CSQ Isabela', 'CQI');
        $this->token = 'CSQ' . strtoupper(substr(uniqid(), -6));

        $this->makatiTicket = $this->ticket('csq-makati');
        $this->isabelaTicket = $this->ticket('csq-isabela');
    }

    private function ticket(string $branch): int
    {
        $statusId = DB::table('ticket_statuses')->whereRaw('LOWER(status_name) = ?', ['open'])->value('ticket_status_ID')
            ?? DB::table('ticket_statuses')->insertGetId(['status_name' => 'Open', 'created_at' => now(), 'updated_at' => now()]);

        return (int) DB::table('tickets')->insertGetId([
            'ticket_number' => 'CSQ-' . uniqid(),
            'title' => "{$this->token} {$branch}",
            'description' => 'CS branch queue',
            'problem_category_ID' => (int) (DB::table('problem_categories')->value('problem_category_ID') ?? 1),
            'created_by' => (int) (DB::table('clients')->value('id') ?? 1),
            'ticket_type_ID' => (int) (DB::table('ticket_types')->value('ticket_type_ID') ?? 1),
            'priority_ID' => (int) (DB::table('ticket_priorities')->value('priority_ID') ?? 1),
            'ticket_status_ID' => (int) $statusId,
            'is_internal' => 0,
            'branch_id' => $branch,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function employee(string $role, ?string $branchSlug): Employee
    {
        $empId = random_int(900000, 999999);
        $branch = $branchSlug ? DB::table('branches')->where('slug', $branchSlug)->first() : null;
        DB::table('employees')->insert([
            'emp_id' => $empId,
            'first_name' => 'CSQ',
            'last_name' => $role,
            'email' => "csq.{$empId}@example.test",
            'role' => $role,
            'department' => 'Customer Service',
            'branch' => $branch->name ?? null,
            'branch_id' => $branch->id ?? null,
            'is_active' => 1,
            'is_ticketing_employee' => 1,
            'password_hash' => 'secret',
        ]);

        return Employee::where('emp_id', $empId)->firstOrFail();
    }

    /** Ticket ids from this test that the viewer's CS queue returns. */
    private function visibleIds(Employee $viewer): array
    {
        $rows = $this->actingAs($viewer, 'api')
            ->getJson('/api/cs-incoming?type=all&limit=200&search=' . $this->token)
            ->assertOk()
            ->json('incoming_tickets');

        return collect($rows)->pluck('ticket_ID')->map(fn ($id) => (int) $id)->sort()->values()->all();
    }

    public function test_cs_sees_only_tickets_of_their_branch(): void
    {
        $this->assertSame([$this->isabelaTicket], $this->visibleIds($this->employee('customer service', 'csq-isabela')));
        $this->assertSame([$this->makatiTicket], $this->visibleIds($this->employee('customer service', 'csq-makati')));
    }

    public function test_cs_with_no_branch_sees_nothing(): void
    {
        $this->assertSame([], $this->visibleIds($this->employee('customer service', null)));
    }

    public function test_head_of_cs_and_super_admin_see_every_branch(): void
    {
        $both = [$this->makatiTicket, $this->isabelaTicket];
        sort($both);

        $this->assertSame($both, $this->visibleIds($this->employee('head of cs', null)));
        $this->assertSame($both, $this->visibleIds($this->employee('superadmin', null)));
    }
}
