<?php

namespace Tests\Feature;

use App\Http\Middleware\VerifyEmployeeJwt;
use App\Models\Branch;
use App\Models\Employee;
use Firebase\JWT\JWT;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

class CentralAuthBranchPayloadTest extends TestCase
{
    use DatabaseTransactions;

    protected string $privateKey = '';
    protected ?string $originalPublicKey = null;

    protected function setUp(): void
    {
        parent::setUp();

        $keyPath = storage_path('auth-module-public.key');
        if (file_exists($keyPath)) {
            $this->originalPublicKey = file_get_contents($keyPath);
        }

        $res = openssl_pkey_new([
            'digest_alg' => 'sha256',
            'private_key_bits' => 2048,
            'private_key_type' => OPENSSL_KEYTYPE_RSA,
        ]);
        openssl_pkey_export($res, $this->privateKey);
        $details = openssl_pkey_get_details($res);
        file_put_contents($keyPath, $details['key']);

        $this->setUpDatabaseSchema();

        // These tests decide "new" vs "existing" staff by email, so rows other tests left behind in
        // the shared test database must not count. Removed inside this test's transaction only.
        Employee::whereIn('email', [
            'admin@example.com',
            'branchadmin@example.com',
            'foreign_branch_agent@example.com',
            'legacy_agent@example.com',
            'new_agent_no_branch@example.com',
            'new_agent_with_branch@example.com',
            'superadmin@example.com',
        ])->delete();

        Http::fake([
            '*/api/internal/branches' => Http::response([
                'branches' => [
                    [
                        'id' => 1,
                        'name' => 'Cebu Testing Branch',
                        'code' => 'TEST_CEB',
                        'address' => 'Test Cebu Blvd',
                        'is_active' => true,
                    ],
                ],
            ], 200),
            '*/api/internal/users/71' => Http::response([
                'id' => 71,
                'email' => 'slosinada@gmail.com',
                'first_name' => 'Jasmine',
                'last_name' => 'Aninion',
                'role' => 'Engineer',
                'department' => 'Service',
                // Auth Module id: deliberately not a local branch id (resolved by name instead).
                'branch_id' => 9912,
                'branch' => 'Test Makati Branch',
                'branch_details' => [
                    'id' => 9912,
                    'name' => 'Test Makati Branch',
                    'address' => 'Makati City, Metro Manila',
                ],
            ], 200),
            '*' => Http::response(['status' => 'success'], 200),
        ]);

        Branch::updateOrInsert(
            ['code' => 'TEST_CEB'],
            [
                'slug' => 'test-ceb',
                'name' => 'Cebu Testing Branch',
                'address' => 'Test Cebu Blvd',
                'is_active' => true,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );
    }

    protected function tearDown(): void
    {
        $keyPath = storage_path('auth-module-public.key');
        if ($this->originalPublicKey !== null) {
            file_put_contents($keyPath, $this->originalPublicKey);
        }
        parent::tearDown();
    }

    protected function setUpDatabaseSchema(): void
    {
        if (DB::getDriverName() === 'sqlite') {
            DB::statement('PRAGMA foreign_keys = OFF');
        }

        if (!Schema::hasTable('branches')) {
            Schema::create('branches', function ($table) {
                $table->id();
                $table->string('name');
                $table->string('code')->unique();
                $table->text('address')->nullable();
                $table->boolean('is_active')->default(true);
                $table->timestamps();
            });
        } elseif (!Schema::hasColumn('branches', 'address')) {
            // The app treats branches.address as optional (it checks hasColumn); this test covers the
            // payload that includes it, so make sure the optional column exists here.
            Schema::table('branches', function ($table) {
                $table->text('address')->nullable();
            });
        }

        if (!Schema::hasTable('employees')) {
            Schema::create('employees', function ($table) {
                $table->id('emp_id');
                $table->string('first_name')->nullable();
                $table->string('last_name')->nullable();
                $table->string('name')->nullable();
                $table->string('email')->unique();
                $table->string('role');
                $table->string('department')->nullable();
                $table->string('branch')->nullable();
                $table->unsignedBigInteger('branch_id')->nullable();
                $table->string('phone_number')->nullable();
                $table->boolean('is_active')->default(true);
                $table->string('password_hash')->nullable();
                $table->timestamp('password_change_at')->nullable();
                $table->timestamp('last_synced_at')->nullable();
                $table->timestamps();
            });
        }
    }

    private function generateJwt(array $claims): string
    {
        $payload = array_merge([
            'iss' => 'auth-service',
            'iat' => time(),
            'exp' => time() + 3600,
            'jti' => uniqid('jwt_', true),
        ], $claims);

        return JWT::encode($payload, $this->privateKey, 'RS256');
    }

    public function test_public_branches_endpoint_returns_branches_list(): void
    {
        $response = $this->getJson('/api/branches');

        $response->assertStatus(200);
        $response->assertJsonStructure([
            'branches' => [
                '*' => ['id', 'name', 'code', 'address', 'is_active'],
            ],
            'count',
        ]);
        foreach ($response->json('branches') as $branch) {
            $this->assertArrayNotHasKey('region', $branch);
        }
    }

    public function test_superadmin_branches_endpoint_accessible_by_superadmin(): void
    {
        $superAdmin = Employee::where('role', 'superadmin')->first()
            ?? Employee::create([
                'emp_id' => 99981,
                'first_name' => 'Super',
                'last_name' => 'Admin',
                'email' => 'superadmin@example.com',
                'role' => 'superadmin',
                'department' => 'Executive',
                'is_active' => true,
                'password_hash' => 'secret',
                'branch' => null,
                'branch_id' => null,
            ]);

        $token = $this->generateJwt([
            'sub' => $superAdmin->emp_id,
            'id' => $superAdmin->emp_id,
            'email' => $superAdmin->email,
            'role' => 'superadmin',
            'branch' => null,
            'branch_id' => null,
        ]);

        $response = $this->withHeader('Authorization', "Bearer {$token}")
            ->getJson('/api/superadmin/branches');

        $response->assertStatus(200);
        $response->assertJsonStructure(['branches', 'count']);
    }

    public function test_verify_employee_jwt_allows_superadmin_with_null_branch(): void
    {
        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => 99982,
            'id' => 99982,
            'email' => 'superadmin@example.com',
            'role' => 'superadmin',
            'branch' => null,
            'branch_id' => null,
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, function ($req) {
            return new Response('OK', 200);
        });

        $this->assertEquals(200, $response->getStatusCode());
        $employee = Employee::where('email', 'superadmin@example.com')->first();
        $this->assertNotNull($employee);
        $this->assertNull($employee->branch);
    }

    /** A branch admin is branch scoped: with no branch anywhere they get the default active branch (89e4989). */
    public function test_verify_employee_jwt_allows_admin_with_null_branch(): void
    {
        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => 99983,
            'id' => 99983,
            'email' => 'admin@example.com',
            'role' => 'admin',
            'branch' => null,
            'branch_id' => null,
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, function ($req) {
            return new Response('OK', 200);
        });

        $this->assertEquals(200, $response->getStatusCode());
        $employee = Employee::where('email', 'admin@example.com')->first();
        $this->assertNotNull($employee);
        [$defaultName] = VerifyEmployeeJwt::defaultBranch();
        $this->assertSame($defaultName, $employee->branch);
    }

    public function test_verify_employee_jwt_allows_existing_operational_staff_with_null_branch(): void
    {
        // Pre-create existing employee in DB with null branch
        $legacyStaff = Employee::create([
            'emp_id' => 99984,
            'first_name' => 'Legacy',
            'last_name' => 'Agent',
            'email' => 'legacy_agent@example.com',
            'role' => 'customer_service',
            'department' => 'Support',
            'is_active' => true,
            'password_hash' => 'secret',
            'branch' => null,
            'branch_id' => null,
        ]);

        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => $legacyStaff->emp_id,
            'id' => $legacyStaff->emp_id,
            'email' => $legacyStaff->email,
            'role' => 'customer_service',
            'branch' => null,
            'branch_id' => null,
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, function ($req) {
            return new Response('OK', 200);
        });

        $this->assertEquals(200, $response->getStatusCode());
    }

    /**
     * Since 89e4989, new operational staff with no branch anywhere are no longer rejected; they get the
     * default active branch so they can work. (The method name is kept for history.)
     */
    public function test_verify_employee_jwt_rejects_new_operational_staff_with_null_branch(): void
    {
        // New email not existing in database
        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => 99985,
            'id' => 99985,
            'email' => 'new_agent_no_branch@example.com',
            'role' => 'customer_service',
            'branch' => null,
            'branch_id' => null,
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, function ($req) {
            return new Response('OK', 200);
        });

        $this->assertEquals(200, $response->getStatusCode());
        $employee = Employee::where('email', 'new_agent_no_branch@example.com')->first();
        $this->assertNotNull($employee);
        [$defaultName] = VerifyEmployeeJwt::defaultBranch();
        $this->assertSame($defaultName, $employee->branch);
    }

    /** Staff saved under a "Main Branch" that does not exist could not see any ticket of the default branch. */
    public function test_login_moves_staff_off_the_placeholder_branch_to_the_ticket_default_branch(): void
    {
        DB::table('branches')->whereRaw('LOWER(name) = ?', ['main branch'])->update(['is_active' => 0]);
        config(['services.tickets.default_branch' => 'test-ceb']);
        DB::table('employees')->insert([
            'email' => 'legacy_agent@example.com', 'first_name' => 'Legacy', 'last_name' => 'Agent', 'role' => 'service',
            'department' => 'Service', 'password_hash' => '', 'is_active' => 1, 'branch' => 'Main Branch', 'branch_id' => 1,
        ]);
        $token = $this->generateJwt(['sub' => 99987, 'email' => 'legacy_agent@example.com', 'role' => 'Engineer', 'department' => 'Service']);
        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = (new VerifyEmployeeJwt())->handle($request, fn () => new Response('OK', 200));

        $this->assertEquals(200, $response->getStatusCode());
        $employee = Employee::where('email', 'legacy_agent@example.com')->first();
        $this->assertSame('Cebu Testing Branch', $employee->branch);
        $this->assertEquals(Branch::where('code', 'TEST_CEB')->value('id'), $employee->branch_id);
    }

    public function test_verify_employee_jwt_accepts_new_operational_staff_with_valid_branch(): void
    {
        $branch = Branch::first();

        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => 99986,
            'id' => 99986,
            'email' => 'new_agent_with_branch@example.com',
            'role' => 'service',
            'branch' => $branch->name,
            'branch_id' => $branch->id,
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, function ($req) {
            return new Response('OK', 200);
        });

        $this->assertEquals(200, $response->getStatusCode());
        $employee = Employee::where('email', 'new_agent_with_branch@example.com')->first();
        $this->assertNotNull($employee);
        $this->assertEquals($branch->name, $employee->branch);
        $this->assertEquals($branch->id, $employee->branch_id);
    }

    public function test_verify_employee_jwt_fetches_branch_from_auth_service_when_missing_from_jwt(): void
    {
        // Auth Module numbers branches independently: Auth id 9912 must resolve to the LOCAL row by name.
        Branch::updateOrInsert(
            ['code' => 'TEST_MKT'],
            [
                'slug' => 'test-makati-branch',
                'name' => 'Test Makati Branch',
                'is_active' => true,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );
        $localBranch = Branch::where('code', 'TEST_MKT')->first();
        // The /api/internal/users/71 stub (setUp) answers with Auth branch id 9912 named "Test Makati Branch".

        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => 71,
            'id' => 71,
            'email' => 'slosinada@gmail.com',
            'role' => 'Engineer',
            'department' => 'Service',
            'first_name' => 'Jasmine',
            'last_name' => 'Aninion',
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, function ($req) {
            return new Response('OK', 200);
        });

        $this->assertEquals(200, $response->getStatusCode(), (string) $response->getContent());
        $employee = Employee::where('email', 'slosinada@gmail.com')->first();
        $this->assertNotNull($employee);
        $this->assertEquals('Test Makati Branch', $employee->branch);
        $this->assertEquals($localBranch->id, $employee->branch_id);
    }

    public function test_unknown_auth_branch_name_never_stores_the_foreign_branch_id(): void
    {
        $middleware = new VerifyEmployeeJwt();
        $token = $this->generateJwt([
            'sub' => 99970,
            'email' => 'foreign_branch_agent@example.com',
            'role' => 'Engineer',
            'department' => 'Service',
            'branch' => 'Branch Unknown To Ticketing',
            'branch_id' => 9913,
        ]);

        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = $middleware->handle($request, fn () => new Response('OK', 200));

        $this->assertEquals(200, $response->getStatusCode());
        $employee = Employee::where('email', 'foreign_branch_agent@example.com')->first();
        $this->assertNotNull($employee);
        $this->assertEquals('Branch Unknown To Ticketing', $employee->branch);
        $this->assertNotEquals(9913, $employee->branch_id);
    }

    /**
     * Auth Module "IT Admin" is the Ticketing superadmin; "Branch Admin" is the branch-scoped admin.
     * The email address grants nothing: even an address that looks privileged maps by role only.
     */
    public function test_auth_roles_map_to_ticketing_roles_without_email_privileges(): void
    {
        $cases = [
            ['admin@example.com', 'IT Admin', 'superadmin'],
            ['branchadmin@example.com', 'Branch Admin', 'admin'],
            ['superadmin@example.com', 'Branch Admin', 'admin'],
        ];

        foreach ($cases as [$email, $authRole, $expectedRole]) {
            Employee::where('email', $email)->delete();

            $middleware = new VerifyEmployeeJwt();
            $token = $this->generateJwt([
                'sub' => crc32($email),
                'email' => $email,
                'role' => $authRole,
                'department' => 'IT',
                'branch' => 'Cebu Testing Branch',
            ]);

            $request = Request::create('/api/employee/tickets', 'GET');
            $request->headers->set('Authorization', "Bearer {$token}");

            $response = $middleware->handle($request, fn () => new Response('OK', 200));

            $this->assertEquals(200, $response->getStatusCode(), "{$email} ({$authRole})");
            $employee = Employee::where('email', $email)->first();
            $this->assertNotNull($employee);
            $this->assertEquals($expectedRole, $employee->role, "{$email} ({$authRole})");
        }
    }

    private function signIn(string $email, string $role, string $department): Employee
    {
        $token = $this->generateJwt([
            'sub' => 99990,
            'email' => $email,
            'role' => $role,
            'department' => $department,
            'branch' => 'Cebu Testing Branch',
        ]);
        $request = Request::create('/api/employee/tickets', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");

        $response = (new VerifyEmployeeJwt())->handle($request, fn () => new Response('OK', 200));
        $this->assertEquals(200, $response->getStatusCode());

        return Employee::where('email', $email)->firstOrFail();
    }

    public function test_first_login_of_a_service_manager_makes_them_a_manager(): void
    {
        $employee = $this->signIn('new_lead@example.com', 'Manager', 'Service');

        $this->assertSame('service', $employee->role);
        $this->assertSame('Manager', $employee->position_level);
    }

    public function test_login_applies_a_promotion_and_a_later_demotion(): void
    {
        $this->signIn('promoted_lead@example.com', 'Employee', 'Customer Service');
        DB::table('employees')->where('email', 'promoted_lead@example.com')->update(['position_level' => 'Employee']);

        $this->assertSame('Manager', $this->signIn('promoted_lead@example.com', 'Manager', 'Customer Service')->position_level);

        DB::table('employees')->where('email', 'promoted_lead@example.com')->update(['technical_role' => 'Customer Service Manager']);
        $demoted = $this->signIn('promoted_lead@example.com', 'Employee', 'Customer Service');
        $this->assertSame('Employee', $demoted->position_level);
        $this->assertSame('Employee', $demoted->technical_role);
    }

    /** Ticketing's own roles are shared by managers and staff, so they say nothing about the level. */
    public function test_login_with_a_ticketing_role_keeps_an_existing_manager(): void
    {
        $this->signIn('kept_lead@example.com', 'Manager', 'Service');

        $this->assertSame('Manager', $this->signIn('kept_lead@example.com', 'service', 'Service')->position_level);
        $this->assertSame('Manager', $this->signIn('kept_lead@example.com', 'employee', 'Service')->position_level);
    }

    public function test_session_cached_without_emp_id_is_resolved_again_and_repaired(): void
    {
        $employee = Employee::create([
            'first_name' => 'Cached',
            'last_name' => 'Admin',
            'email' => 'cached_admin@example.com',
            'role' => 'admin',
            'department' => 'Admin',
            'is_active' => true,
            'password_hash' => 'secret',
            'branch' => 'Cebu Testing Branch',
        ]);
        $token = $this->generateJwt([
            'sub' => 5001,
            'email' => $employee->email,
            'role' => 'Branch Admin',
            'department' => 'Admin',
            'branch' => 'Cebu Testing Branch',
        ]);

        // What a service without an Employee model, such as analytics-service, leaves in the shared cache.
        $cacheKey = 'sso_auth_cache:' . hash('sha256', $token);
        Cache::put($cacheKey, [
            'jti' => 'cached-without-emp-id',
            'exp' => time() + 3600,
            'emp_id' => null,
            'user' => ['email' => $employee->email, 'role' => 'admin'],
        ], 3600);

        $request = Request::create('/api/admin/escalations', 'GET');
        $request->headers->set('Authorization', "Bearer {$token}");
        $response = (new VerifyEmployeeJwt())->handle($request, fn () => new Response('OK', 200));

        $this->assertSame(200, $response->getStatusCode());
        $this->assertEquals($employee->emp_id, $request->user()->emp_id);
        $this->assertEquals($employee->emp_id, Cache::get($cacheKey)['emp_id']);
    }
}
