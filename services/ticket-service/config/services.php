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

    'attachment' => [
        'url' => rtrim((string) env('ATTACHMENT_SERVICE_URL', 'http://attachment-service:8000'), '/'),
    ],

    'messaging' => [
        'url' => rtrim((string) env('MESSAGING_SERVICE_URL', 'http://messaging-service:8000'), '/'),
    ],


    // Shared service to service secret sent as X-Internal-Secret (spec 0044). Guards the CRMS
    // machine sync endpoint and is forwarded to customer-service's customers/provision.
    'internal' => [
        'secret' => env('INTERNAL_SERVICE_SECRET', env('INTERNAL_TOKEN', '')),
    ],

    // Spec 3.1: CMS (Contract Management System) is the source of truth for customers' equipment.
    // TS pulls it read only (GET). Both values live in .env only; blank disables the sync.
    'cms_ts' => [
        'base_url' => env('CMS_TS_BASE_URL', ''),
        'key' => env('CMS_TS_INTEGRATION_KEY', ''),
        'connect_timeout' => (int) env('CMS_TS_CONNECT_TIMEOUT', 3),
        'timeout' => (int) env('CMS_TS_TIMEOUT', 5),
        'per_page' => (int) env('CMS_TS_PER_PAGE', 200),
        'max_pages' => (int) env('CMS_TS_MAX_PAGES', 100),
        // New customers get customer-service's welcome email (temporary password) only when true.
        'send_welcome_email' => filter_var(env('CMS_TS_SEND_WELCOME_EMAIL', false), FILTER_VALIDATE_BOOLEAN),
    ],

    'customer' => [
        'url' => env('CUSTOMER_SERVICE_URL', 'http://customer-service:8000'),
        'timeout' => (int) env('CUSTOMER_SERVICE_TIMEOUT', 10),
    ],

    // Spec 0044: refuse customer tokens on staff gateway traffic (X-Ticketing-Edge: staff).
    'edge' => [
        'enforce' => (bool) env('TICKETING_EDGE_ENFORCE', false),
    ],

    // Branch given to a new ticket when neither the request nor the selected equipment names one.
    // SBSI Makati until equipment arrives from the equipment system with its real branch (that wins).
    // Set TICKET_DEFAULT_BRANCH to empty to leave such tickets without a branch.
    'tickets' => [
        'default_branch' => env('TICKET_DEFAULT_BRANCH', 'sbsi-makati-branch'),
    ],

    // TS <-> SERMS reimbursement integration. TS sends X-Internal-Secret on calls to SERMS, and accepts
    // the same secret from SERMS on /internal routes. SERMS_INTERNAL_SECRET overrides the shared
    // INTERNAL_SERVICE_SECRET when the SERMS secret differs (for example a local tunnel).
    'serms' => [
        'url' => rtrim((string) env('SERMS_API_URL', ''), '/'),
        'prefix' => '/' . trim((string) env('SERMS_API_PREFIX', '/api'), '/'),
        'secret' => (string) env('SERMS_INTERNAL_SECRET', env('INTERNAL_SERVICE_SECRET', '')),
        'timeout' => (int) env('SERMS_TIMEOUT', 15),
    ],

    'prs' => [
        // PRS -> TS ticket intake. PRS sends X-Internal-Secret; we accept it only on /internal/prs.
        // Its own secret, not INTERNAL_SERVICE_SECRET, so PRS can be rotated or revoked on its own.
        'secret' => (string) env('PRS_INTERNAL_SECRET', ''),
        // Public base of the ticketing SPA, used to build the ticket_url handed back to PRS.
        // Left empty, ticket_url is null rather than an unusable localhost link.
        'ticket_url_base' => rtrim((string) env('PRS_TICKET_URL_BASE', ''), '/'),

        // TS -> PRS status callback. We send PRS_CALLBACK_SECRET as X-Internal-Secret; it is PRS's
        // own secret and is unrelated to PRS_INTERNAL_SECRET, which guards our inbound routes.
        // With no URL configured the callback is skipped entirely, so nothing is queued.
        'callback_url' => rtrim((string) env('PRS_CALLBACK_URL', ''), '/'),
        'callback_path' => '/' . ltrim((string) env('PRS_CALLBACK_PATH', '/api/internal/ts/tickets/status'), '/'),
        'callback_secret' => (string) env('PRS_CALLBACK_SECRET', ''),
        'callback_timeout' => (int) env('PRS_CALLBACK_TIMEOUT', 15),
    ],

    // Optional override of the per minute `api` rate limit. Empty keeps the built in limit.
    'api_rate_limit' => env('API_RATE_LIMIT_PER_MINUTE'),

    // Base URL of the AI service (chat handoff and linking a ticket to its AI chat). Docker
    // Compose serves it on port 8000; Azure Container Apps serves it on port 80.
    'ai' => [
        'url' => env('AI_SERVICE_URL', 'http://ai-service:8000'),
    ],

];
