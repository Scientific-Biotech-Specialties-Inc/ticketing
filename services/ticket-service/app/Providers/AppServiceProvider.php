<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        $this->app->bind(
            \App\Repositories\SLARepositoryInterface::class,
            \App\Repositories\SLARepository::class
        );

        // One instance per request or queued job, so its lookup memo never outlives the caller.
        $this->app->scoped(\App\Services\HospitalScope::class);
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        //
    }
}
