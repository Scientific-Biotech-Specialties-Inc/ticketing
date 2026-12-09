<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Support\Providers\RouteServiceProvider as ServiceProvider;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Route;

class RouteServiceProvider extends ServiceProvider
{
    /**
     * The path to your application's "home" route.
     *
     * Typically, users are redirected here after authentication.
     *
     * @var string
     */
    public const HOME = '/home';

    /**
     * Define your route model bindings, pattern filters, and other route configuration.
     */
    public function boot(): void
    {
        RateLimiter::for('api', function (Request $request) {
            return Limit::perMinute((int) (config('services.api_rate_limit') ?: 300))->by($request->user()?->id ?: $request->ip());
        });

        // IP-based limiter for auth endpoints (login/register/etc.)
        RateLimiter::for('ip_auth', function (Request $request) {
            return Limit::perMinute(20)->by($request->ip());
        });

        // OTP request rate limiter (max 3 requests per minute per email/IP)
        RateLimiter::for('otp_request', function (Request $request) {
            $email = (string) $request->input('email');
            $user = $request->user();
            $key = $email ?: ($user?->email ?: $request->ip());
            return Limit::perMinute(3)->by($key);
        });

        $this->routes(function () {
            Route::middleware('api')
                ->prefix('api')
                ->group(base_path('routes/api.php'));

            Route::middleware('web')
                ->group(base_path('routes/web.php'));
        });
    }
}
