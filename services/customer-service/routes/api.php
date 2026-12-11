<?php

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\EmailChangeController;
use App\Http\Controllers\ProvisionController;
use App\Http\Controllers\InternalCustomerDirectoryController;
use App\Http\Controllers\InternalHospitalController;

/*
|--------------------------------------------------------------------------
| API Routes
|--------------------------------------------------------------------------
|
| Here is where you can register API routes for your application. These
| routes are loaded by the RouteServiceProvider and all of them will
| be assigned to the "api" middleware group. Make something great!
|
*/

// Internal only: callers must send X-Internal-Secret (spec 0044, AC-8). Never exposed on the customer portal.
Route::post('/customers/provision', [ProvisionController::class, 'provision'])->middleware('internal.secret');

// Internal only hospital and account lookups for ticket-service. Never routed through the gateway.
Route::middleware('internal.secret')->prefix('/internal')->group(function () {
    Route::get('/organizations', [InternalCustomerDirectoryController::class, 'organizations']);
    Route::get('/customers/lookup', [InternalCustomerDirectoryController::class, 'lookup']);
    Route::get('/customers/by-ids', [InternalCustomerDirectoryController::class, 'byIds']);
    Route::get('/customers/{id}/hospital', [InternalHospitalController::class, 'hospital'])->whereNumber('id');
    Route::patch('/customers/{id}/status', [InternalHospitalController::class, 'status'])->whereNumber('id');
    Route::post('/organizations/for-clients', [InternalHospitalController::class, 'forClients']);
    Route::post('/organizations/directory', [InternalHospitalController::class, 'directory']);
    Route::patch('/organizations/{id}/status', [InternalHospitalController::class, 'organizationStatus'])->whereNumber('id');
    Route::delete('/organizations/{id}', [InternalHospitalController::class, 'destroyOrganization'])->whereNumber('id');
});

Route::get('/encryption-key', [AuthController::class, 'getEncryptionKey']);
Route::post('/login', [AuthController::class, 'login'])->middleware(['throttle:ip_auth', 'decrypt.rsa:password']);
Route::post('/login/verify-otp', [AuthController::class, 'verifyLoginOtp'])->middleware('throttle:ip_auth');
Route::post('/login/resend-otp', [AuthController::class, 'resendLoginOtp'])->middleware(['throttle:ip_auth', 'throttle:otp_request']);
Route::post('/auth/refresh', [AuthController::class, 'refresh'])->middleware('throttle:ip_auth');
Route::post('/logout', [AuthController::class, 'logout']);
Route::post('/forgot-password', [AuthController::class, 'forgotPassword'])->middleware(['throttle:ip_auth', 'throttle:otp_request']);
Route::post('/forgot-password/verify', [AuthController::class, 'verifyForgotPasswordOtp'])->middleware(['throttle:ip_auth', 'throttle:otp_request']);
Route::post('/reset-password', [AuthController::class, 'resetForgotPassword'])->middleware(['throttle:ip_auth', 'decrypt.rsa:password,password_confirmation']);


Route::middleware('auth.subsystem')->group(function () {
    Route::post('/heartbeat', [AuthController::class, 'heartbeat']);
    Route::post('/change-password', [AuthController::class, 'changePassword'])->middleware(['throttle:otp_request', 'decrypt.rsa:current_password,new_password,new_password_confirmation']);
    Route::get('/profile', [AuthController::class, 'getProfile']);
    Route::put('/profile', [AuthController::class, 'updateProfile']);
    Route::post('/profile/email/verify', [EmailChangeController::class, 'verify']);
    Route::post('/profile/email/resend', [EmailChangeController::class, 'resend'])->middleware('throttle:otp_request');
    Route::delete('/profile/email', [EmailChangeController::class, 'cancel']);
    Route::get('/notification-preferences', [AuthController::class, 'getNotificationPreferences']);
    Route::put('/notification-preferences', [AuthController::class, 'updateNotificationPreferences']);
    Route::post('/first-login/resend-otp', [AuthController::class, 'resendFirstLoginOtp'])->middleware('throttle:otp_request');
    Route::post('/first-login/verify-otp', [AuthController::class, 'verifyFirstLoginOtp'])->middleware('throttle:otp_request');
    Route::get('/me', [AuthController::class, 'me']);
    Route::get('/employee-statuses', [AuthController::class, 'employeeStatuses'])->middleware('ticketing.employee');
    Route::get('/user', function (Request $request) {
        return $request->user();
    });
});

Route::get('/sanctum/csrf-cookie', function () {
    return response()->noContent();
});
