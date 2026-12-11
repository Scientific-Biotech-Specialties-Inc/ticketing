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

    'gemini' => [
        'api_key' => env('GEMINI_API_KEY'),
        'model' => env('GEMINI_MODEL', 'gemini-3.5-flash'),
        // Second chat attempt when the main model is overloaded (HTTP 503) or stalls. Overload is
        // per model, so a different model usually answers. Empty = retry the main model instead.
        'backup_model' => (string) env('GEMINI_BACKUP_MODEL', 'gemini-3.5-flash'),
        // Chat request timeout in seconds. Capped at 15.
        'timeout' => min((int) env('GEMINI_TIMEOUT_SECONDS', 15), 15),
        // Seconds to wait for the TCP/TLS connection to Google. Slow networks can take 7 to 10s
        // just to connect, so 5s made every chat fail. Kept below the request timeout.
        'connect_timeout' => (int) env('GEMINI_CONNECT_TIMEOUT_SECONDS', 12),
        // Google refuses Gemini API calls from some regions (HTTP 400 "User location is not
        // supported"). Point this at a relay in a supported region to route around that.
        'base_url' => rtrim((string) (env('GEMINI_BASE_URL') ?: 'https://generativelanguage.googleapis.com/v1beta/models'), '/'),
        // Shared secret the relay requires in the X-Relay-Token header. Empty = no header sent.
        'relay_token' => (string) env('GEMINI_RELAY_TOKEN', ''),
    ],

    // Shared secret for service to service calls (X-Internal-Token). Read through config so it still
    // works when `php artisan config:cache` is on (env() returns null outside config files then).
    'internal' => [
        'token' => env('INTERNAL_TOKEN', ''),
    ],

    // The AI chat reads a customer's equipment and software from ticket-service.
    'ticket_service' => [
        'url' => env('TICKET_SERVICE_URL', 'http://ticket-service:8000/api'),
    ],

    // Knowledge Base embedding and retrieval settings.
    'kb' => [
        'embedding_model' => env('KB_EMBEDDING_MODEL', 'gemini-embedding-001'),
        'embedding_dims' => (int) env('KB_EMBEDDING_DIMS', 768),
        'embedding_timeout' => (int) env('KB_EMBEDDING_TIMEOUT_SECONDS', 20),
        'min_score' => (float) env('KB_MIN_SCORE', 0.65),
        // Lower bar for an article whose machine, a tag or its title words appear in the message.
        'lexical_min_score' => (float) env('KB_LEXICAL_MIN_SCORE', 0.55),
    ],

    'clamav' => [
        'host' => env('CLAMAV_HOST', 'clamav'),
        'port' => (int) env('CLAMAV_PORT', 3310),
    ],


    // Refuse customer tokens on staff gateway traffic (X-Ticketing-Edge: staff).
    'edge' => [
        'enforce' => (bool) env('TICKETING_EDGE_ENFORCE', false),
    ],

    // Optional override of the per minute `api` rate limit. Empty keeps the built in limit.
    'api_rate_limit' => env('API_RATE_LIMIT_PER_MINUTE'),

];
