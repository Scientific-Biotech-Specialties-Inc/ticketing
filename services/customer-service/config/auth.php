<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Authentication Defaults
    |--------------------------------------------------------------------------
    |
    | This option controls the default authentication "guard" and password
    | reset options for your application. You may change these defaults
    | as required, but they're a perfect start for most applications.
    |
    */

    'defaults' => [
        'guard' => 'web',
        'passwords' => 'employees',
    ],

    /*
    |--------------------------------------------------------------------------
    | Authentication Guards
    |--------------------------------------------------------------------------
    |
    | Next, you may define every authentication guard for your application.
    | Of course, a great default configuration has been defined for you
    | here which uses session storage and the Eloquent user provider.
    |
    | All authentication drivers have a user provider. This defines how the
    | users are actually retrieved out of your database or other storage
    | mechanisms used by this application to persist your user's data.
    |
    | Supported: "session"
    |
    */

    'guards' => [
        'web' => [
            'driver' => 'session',
            'provider' => 'employees',
        ],
        'api' => [
            'driver' => 'passport',
            'provider' => 'polymorphic_users',
        ],
    ],

    /*
    |--------------------------------------------------------------------------
    | User Providers
    |--------------------------------------------------------------------------
    |
    | All authentication drivers have a user provider. This defines how the
    | users are actually retrieved out of your database or other storage
    | mechanisms used by this application to persist your user's data.
    |
    | If you have multiple user tables or models you may configure multiple
    | sources which represent each model / table. These sources may then
    | be assigned to any extra authentication guards you have defined.
    |
    | Supported: "database", "eloquent"
    |
    |
    */

    'providers' => [
        'employees' => [
            'driver' => 'eloquent',
            'model' => App\Models\Employee::class,
        ],

        'polymorphic_users' => [
            'driver' => 'polymorphic',
            'employee_model' => App\Models\Employee::class,
            'client_model' => App\Models\Client::class,
        ],
    ],

    /*
    |--------------------------------------------------------------------------
    | Resetting Passwords
    |--------------------------------------------------------------------------
    |
    | You may specify multiple password reset configurations if you have more
    | than one user table or model in the application and you want to have
    | separate password reset settings based on the specific user types.
    |
    | The expiry time is the number of minutes that each reset token will be
    | considered valid. This security feature keeps tokens short-lived so
    | they have less time to be guessed. You may change this as needed.
    |
    | The throttle setting is the number of seconds a user must wait before
    | generating more password reset tokens. This prevents the user from
    | quickly generating a very large amount of password reset tokens.
    |
    */

    'passwords' => [
        'employees' => [
            'provider' => 'employees',
            'table' => 'password_reset_tokens',
            'expire' => 60,
            'throttle' => 60,
        ],
    ],

    /*
    |--------------------------------------------------------------------------
    | Password Confirmation Timeout
    |--------------------------------------------------------------------------
    |
    | Here you may define the amount of seconds before a password confirmation
    | times out and the user is prompted to re-enter their password via the
    | confirmation screen. By default, the timeout lasts for three hours.
    |
    */

    'password_timeout' => 10800,

    /*
    |--------------------------------------------------------------------------
    | Customer Login Email OTP (second factor)
    |--------------------------------------------------------------------------
    |
    | After a correct password, customers must enter a 6-digit code emailed to
    | them (through configuration-service, which sends with Brevo) before any
    | access or refresh token is issued. First logins are not challenged here
    | because that flow already verifies an emailed code before the password
    | change.
    |
    */

    'customer_login_otp' => [
        'enabled' => (bool) env('CUSTOMER_LOGIN_OTP_ENABLED', true),
        'ttl_minutes' => (int) env('CUSTOMER_LOGIN_OTP_TTL_MINUTES', 5),
        'max_attempts' => (int) env('CUSTOMER_LOGIN_OTP_MAX_ATTEMPTS', 5),
        'max_sends' => (int) env('CUSTOMER_LOGIN_OTP_MAX_SENDS', 5),
        'resend_cooldown_seconds' => (int) env('CUSTOMER_LOGIN_OTP_RESEND_COOLDOWN', 60),
    ],

    // Code emailed to a new address a customer enters on their profile; the address changes
    // only once the code is entered.
    'customer_email_change' => [
        'ttl_minutes' => (int) env('CUSTOMER_EMAIL_CHANGE_TTL_MINUTES', 15),
        'max_attempts' => (int) env('CUSTOMER_EMAIL_CHANGE_MAX_ATTEMPTS', 5),
        'max_sends' => (int) env('CUSTOMER_EMAIL_CHANGE_MAX_SENDS', 5),
        'resend_cooldown_seconds' => (int) env('CUSTOMER_EMAIL_CHANGE_RESEND_COOLDOWN', 60),
    ],

];
