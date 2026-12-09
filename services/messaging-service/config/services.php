<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Third Party Services
    |--------------------------------------------------------------------------
    |
    | This file is for storing the credentials for third party services such
    | as Mailgun, Postmark, AWS and more. This file provides the de facto
    | location for this type of information, allowing packages to have
    | a conventional file to locate the various service credentials.
    |
    */

    'mailgun' => [
        'domain' => env('MAILGUN_DOMAIN'),
        'secret' => env('MAILGUN_SECRET'),
        'endpoint' => env('MAILGUN_ENDPOINT', 'api.mailgun.net'),
        'scheme' => 'https',
    ],

    'postmark' => [
        'token' => env('POSTMARK_TOKEN'),
    ],

    'ses' => [
        'key' => env('AWS_ACCESS_KEY_ID'),
        'secret' => env('AWS_SECRET_ACCESS_KEY'),
        'region' => env('AWS_DEFAULT_REGION', 'us-east-1'),
    ],


    // Spec 0044: refuse customer tokens on staff gateway traffic (X-Ticketing-Edge: staff).
    'edge' => [
        'enforce' => (bool) env('TICKETING_EDGE_ENFORCE', false),
    ],

    // customer-service, asked which accounts share a customer's hospital (chat access and recipients).
    'customer' => [
        'url' => env('CUSTOMER_SERVICE_URL', 'http://customer-service:8000'),
        'timeout' => (int) env('CUSTOMER_SERVICE_TIMEOUT', 5),
    ],

    // Shared X-Internal-Secret for customer-service internal routes.
    'internal' => [
        'secret' => env('INTERNAL_SERVICE_SECRET', env('INTERNAL_TOKEN', '')),
    ],

    // Optional override of the per minute `api` rate limit. Empty keeps the built in limit.
    'api_rate_limit' => env('API_RATE_LIMIT_PER_MINUTE'),

];
