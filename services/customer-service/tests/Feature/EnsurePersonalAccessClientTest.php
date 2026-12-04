<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class EnsurePersonalAccessClientTest extends TestCase
{
    use RefreshDatabase;

    public function test_creates_personal_access_client_when_none_exists(): void
    {
        DB::table('oauth_personal_access_clients')->delete();
        DB::table('oauth_clients')->delete();

        $this->artisan('passport:ensure-personal-client')->assertExitCode(0);

        $this->assertSame(1, DB::table('oauth_personal_access_clients')->count());
        $this->assertSame(1, DB::table('oauth_clients')->where('personal_access_client', true)->count());
    }

    public function test_is_idempotent_when_client_already_exists(): void
    {
        DB::table('oauth_personal_access_clients')->delete();
        DB::table('oauth_clients')->delete();

        $this->artisan('passport:ensure-personal-client')->assertExitCode(0);
        $this->artisan('passport:ensure-personal-client')->assertExitCode(0);

        $this->assertSame(1, DB::table('oauth_personal_access_clients')->count());
        $this->assertSame(1, DB::table('oauth_clients')->count());
    }

    public function test_replaces_a_revoked_personal_access_client(): void
    {
        DB::table('oauth_personal_access_clients')->delete();
        DB::table('oauth_clients')->delete();

        $this->artisan('passport:ensure-personal-client')->assertExitCode(0);
        DB::table('oauth_clients')->update(['revoked' => true]);

        $this->artisan('passport:ensure-personal-client')->assertExitCode(0);

        $this->assertSame(1, DB::table('oauth_clients')->where('revoked', false)->count());
    }
}
