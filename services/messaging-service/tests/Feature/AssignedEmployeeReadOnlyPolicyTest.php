<?php

namespace Tests\Feature;

use App\Http\Middleware\AuthenticateSubsystem;
use App\Models\Employee;
use App\Models\Message;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

class AssignedEmployeeReadOnlyPolicyTest extends TestCase
{
    private const EXT_TICKET_ID = 990048001;
    private const INT_TICKET_ID = 990048002;
    private const REQUESTER_EMP_ID = 5001;
    private const ASSIGNED_EMP_ID = 5002;
    private const UNASSIGNED_EMP_ID = 5003;

    private array $createdMessageIds = [];

    protected function setUp(): void
    {
        parent::setUp();

        config([
            'database.connections.mysql' => [
                'driver' => 'sqlite',
                'database' => ':memory:',
                'prefix' => '',
            ],
        ]);
        DB::purge('mysql');

        $schema = Schema::connection('mysql');
        $schema->create('tickets', function (Blueprint $table) {
            $table->integer('ticket_ID')->primary();
            $table->boolean('is_internal')->default(false);
            $table->integer('ticket_status_ID')->default(2);
            $table->integer('requested_by')->nullable();
            $table->integer('assigned_to')->nullable();
            $table->integer('created_by')->nullable();
        });
        $schema->create('ticket_assignments', function (Blueprint $table) {
            $table->increments('id');
            $table->integer('ticket_ID');
            $table->integer('employee_ID');
        });
        $schema->create('ticket_configurations', function (Blueprint $table) {
            $table->string('key')->primary();
            $table->text('value');
        });
        $schema->create('ticket_escalations', function (Blueprint $table) {
            $table->increments('id');
            $table->integer('ticket_ID');
            $table->integer('escalated_to_employee_ID')->nullable();
        });

        DB::connection('mysql')->table('tickets')->insert([
            [
                'ticket_ID' => self::EXT_TICKET_ID,
                'is_internal' => 0,
                'ticket_status_ID' => 2,
                'requested_by' => null,
                'assigned_to' => self::ASSIGNED_EMP_ID,
                'created_by' => 701,
            ],
            [
                'ticket_ID' => self::INT_TICKET_ID,
                'is_internal' => 1,
                'ticket_status_ID' => 2,
                'requested_by' => self::REQUESTER_EMP_ID,
                'assigned_to' => self::ASSIGNED_EMP_ID,
                'created_by' => null,
            ],
        ]);

        DB::connection('mysql')->table('ticket_configurations')->insert([
            [
                'key' => 'messaging',
                'value' => json_encode([
                    'allow_delegated_employee' => false,
                    'internal' => [
                        'mode' => 'requestor_cs_only',
                        'allow_direct_assigned' => false,
                    ],
                ]),
            ],
            [
                'key' => 'windows',
                'value' => json_encode([
                    'archiveOnClosureEnabled' => true,
                    'messageEditWindowMinutes' => 15,
                ]),
            ],
        ]);

        foreach ([self::EXT_TICKET_ID => false, self::INT_TICKET_ID => true] as $ticketId => $isInternal) {
            $msg = Message::create([
                'ticket_id' => $ticketId,
                'sender_id' => 9001,
                'sender_name' => 'Support Agent',
                'sender_type' => 'cs',
                'sender_role' => 'Customer Support',
                'message' => 'Customer symptom details',
                'attachments' => [],
                'is_internal' => $isInternal,
            ]);
            $this->createdMessageIds[] = (string) $msg->_id;
        }

        $this->withoutMiddleware(AuthenticateSubsystem::class);
    }

    protected function tearDown(): void
    {
        foreach ($this->createdMessageIds as $id) {
            try {
                Message::where('_id', $id)->delete();
            } catch (\Throwable $e) {
            }
        }
        DB::purge('mysql');
        parent::tearDown();
    }

    private function employee(int $empId, string $role = 'Technician', string $dept = 'Service'): Employee
    {
        $emp = new Employee();
        $emp->forceFill([
            'emp_id' => $empId,
            'first_name' => 'Test',
            'last_name' => "User{$empId}",
            'role' => $role,
            'department' => $dept,
        ]);
        $emp->exists = true;
        return $emp;
    }

    public function test_assigned_employee_can_read_only_on_external_ticket_when_cs_requester_only(): void
    {
        $assigned = $this->employee(self::ASSIGNED_EMP_ID);

        $getRes = $this->actingAs($assigned, 'api')
            ->getJson('/api/tickets/' . self::EXT_TICKET_ID . '/messages');

        $getRes->assertStatus(200)
            ->assertJsonPath('can_reply', false)
            ->assertJsonCount(1, 'messages');
        $this->assertNotEmpty($getRes->json('read_only_reason'));

        $postRes = $this->actingAs($assigned, 'api')
            ->postJson('/api/tickets/' . self::EXT_TICKET_ID . '/messages', ['message' => 'Reply attempt']);
        $postRes->assertStatus(403);

        // Existing message previously sent by this employee also cannot be edited while policy is read-only.
        $ownMsg = Message::create([
            'ticket_id' => self::EXT_TICKET_ID,
            'sender_id' => self::ASSIGNED_EMP_ID,
            'sender_name' => 'Test User',
            'sender_type' => 'employee',
            'sender_role' => 'Technician',
            'message' => 'Earlier note',
            'attachments' => [],
            'is_internal' => false,
        ]);
        $this->createdMessageIds[] = (string) $ownMsg->_id;

        $putRes = $this->actingAs($assigned, 'api')
            ->putJson('/api/tickets/' . self::EXT_TICKET_ID . '/messages/' . $ownMsg->_id, ['message' => 'Edited']);
        $putRes->assertStatus(403)
            ->assertJsonPath('code', 'READ_ONLY_POLICY');
    }

    public function test_unassigned_employee_still_cannot_read_external_ticket_thread(): void
    {
        $unassigned = $this->employee(self::UNASSIGNED_EMP_ID);

        $this->actingAs($unassigned, 'api')
            ->getJson('/api/tickets/' . self::EXT_TICKET_ID . '/messages')
            ->assertStatus(403);
    }

    public function test_assigned_employee_is_read_only_and_requester_can_reply_on_internal_cs_only_ticket(): void
    {
        $assigned = $this->employee(self::ASSIGNED_EMP_ID);
        $requester = $this->employee(self::REQUESTER_EMP_ID, 'Employee', 'Production');

        $assignedGet = $this->actingAs($assigned, 'api')
            ->getJson('/api/tickets/' . self::INT_TICKET_ID . '/messages');
        $assignedGet->assertStatus(200)
            ->assertJsonPath('can_reply', false)
            ->assertJsonCount(1, 'messages');

        $this->actingAs($assigned, 'api')
            ->postJson('/api/tickets/' . self::INT_TICKET_ID . '/messages', ['message' => 'Blocked reply'])
            ->assertStatus(403);

        $requesterGet = $this->actingAs($requester, 'api')
            ->getJson('/api/tickets/' . self::INT_TICKET_ID . '/messages');
        $requesterGet->assertStatus(200)
            ->assertJsonPath('can_reply', true);
    }
}
