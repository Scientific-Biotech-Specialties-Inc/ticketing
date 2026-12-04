<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Laravel\Passport\ClientRepository;
use Laravel\Passport\Passport;

/*
|--------------------------------------------------------------------------
| Console Routes
|--------------------------------------------------------------------------
|
| This file is where you may define all of your Closure based console
| commands. Each Closure is bound to a command instance allowing a
| simple approach to interacting with each command's IO methods.
|
*/

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

/*
 * Customer login issues Passport personal access tokens. On a fresh database the
 * oauth_personal_access_clients table is empty and every login fails with
 * "Personal access client not found", so container start runs this idempotently.
 */
Artisan::command('passport:ensure-personal-client', function (ClientRepository $clients) {
    $existing = Passport::personalAccessClient()->newQuery()->latest('id')->first();

    if ($existing && $existing->client && ! $existing->client->revoked) {
        $this->info("Personal access client present (client id {$existing->client_id}).");

        return 0;
    }

    $client = $clients->createPersonalAccessClient(
        null,
        config('app.name') . ' Personal Access Client',
        'http://localhost'
    );

    $this->info("Personal access client created (client id {$client->getKey()}).");

    return 0;
})->purpose('Create the Passport personal access client if none exists');
