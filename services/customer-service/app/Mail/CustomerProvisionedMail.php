<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;
use Illuminate\Queue\SerializesModels;
use App\Models\Client;

/**
 * Welcome email for a newly created customer account: sign-in email, temporary password and how
 * long that password works.
 */
class CustomerProvisionedMail extends Mailable
{
    use Queueable, SerializesModels;

    public string $loginUrl;

    public function __construct(
        public Client $client,
        public string $temporaryPassword,
        public int $expiresMinutes = 10
    ) {
        $this->loginUrl = rtrim((string) config('services.customer_portal.url', 'http://localhost:5006'), '/') . '/';
    }

    public function envelope(): Envelope
    {
        return new Envelope(
            subject: 'Welcome to SBSI Enterprise Support Desk - Your Account is Ready',
        );
    }

    public function content(): Content
    {
        return new Content(
            view: 'emails.customer-provisioned',
        );
    }

    public function attachments(): array
    {
        return [];
    }
}
