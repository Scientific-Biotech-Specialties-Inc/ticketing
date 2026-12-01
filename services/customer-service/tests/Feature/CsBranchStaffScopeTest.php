<?php

namespace Tests\Feature;

use App\Support\CsBranchStaffScope;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * CS staff only see employees of their own branch; Head of CS and super admins see everyone.
 */
class CsBranchStaffScopeTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        Schema::dropIfExists('employees');
        Schema::dropIfExists('branches');
        Schema::create('branches', function ($table) {
            $table->increments('id');
            $table->string('slug');
            $table->string('name');
        });
        Schema::create('employees', function ($table) {
            $table->increments('emp_id');
            $table->string('first_name')->nullable();
            $table->string('role')->nullable();
            $table->string('branch')->nullable();
            $table->integer('branch_id')->nullable();
        });

        DB::table('branches')->insert([
            ['id' => 5, 'slug' => 'sbsi-makati-branch', 'name' => 'SBSI Makati Branch'],
            ['id' => 6, 'slug' => 'sbsi-isabela-branch', 'name' => 'SBSI Isabela Branch'],
        ]);
        DB::table('employees')->insert([
            ['emp_id' => 1, 'first_name' => 'MakatiTech', 'role' => 'service', 'branch' => 'SBSI Makati Branch', 'branch_id' => 5],
            ['emp_id' => 2, 'first_name' => 'IsabelaTech', 'role' => 'service', 'branch' => 'SBSI Isabela Branch', 'branch_id' => 6],
            // Older row with only the branch name filled in.
            ['emp_id' => 3, 'first_name' => 'IsabelaByName', 'role' => 'service', 'branch' => 'SBSI Isabela Branch', 'branch_id' => null],
            ['emp_id' => 10, 'first_name' => 'IsabelaCs', 'role' => 'customer service', 'branch' => 'SBSI Isabela Branch', 'branch_id' => 6],
            ['emp_id' => 11, 'first_name' => 'NoBranchCs', 'role' => 'customer service', 'branch' => null, 'branch_id' => null],
            ['emp_id' => 12, 'first_name' => 'HeadCs', 'role' => 'head of cs', 'branch' => null, 'branch_id' => null],
            ['emp_id' => 20, 'first_name' => 'IsabelaAdmin', 'role' => 'admin', 'branch' => 'SBSI Isabela Branch', 'branch_id' => 6],
            // A stale branch_id (1) with the real branch name: the name wins.
            ['emp_id' => 21, 'first_name' => 'MakatiAdmin', 'role' => 'admin', 'branch' => 'SBSI Makati Branch', 'branch_id' => 1],
            ['emp_id' => 22, 'first_name' => 'Super', 'role' => 'superadmin', 'branch' => null, 'branch_id' => null],
        ]);
    }

    private function visibleTo(int $actorId): array
    {
        $actor = DB::table('employees')->where('emp_id', $actorId)->first();
        $query = DB::table('employees')->where('role', 'service');
        CsBranchStaffScope::apply($query, $actor);

        return $query->orderBy('emp_id')->pluck('first_name')->all();
    }

    public function test_cs_sees_only_staff_of_their_branch(): void
    {
        $this->assertSame(['IsabelaTech', 'IsabelaByName'], $this->visibleTo(10));
    }

    public function test_cs_with_no_branch_sees_nobody(): void
    {
        $this->assertSame([], $this->visibleTo(11));
    }

    public function test_head_of_cs_sees_every_branch(): void
    {
        $this->assertSame(['MakatiTech', 'IsabelaTech', 'IsabelaByName'], $this->visibleTo(12));
    }

    public function test_branch_admin_sees_only_staff_of_their_branch(): void
    {
        $this->assertSame(['IsabelaTech', 'IsabelaByName'], $this->visibleTo(20));
        $this->assertSame(['MakatiTech'], $this->visibleTo(21));
    }

    public function test_super_admin_sees_every_branch(): void
    {
        $this->assertSame(['MakatiTech', 'IsabelaTech', 'IsabelaByName'], $this->visibleTo(22));
    }

    public function test_non_cs_callers_are_not_limited(): void
    {
        $query = DB::table('employees')->where('role', 'service');
        CsBranchStaffScope::apply($query, (object) ['emp_id' => 1, 'role' => 'service', 'branch_id' => 5]);

        $this->assertCount(3, $query->get());
    }
}
