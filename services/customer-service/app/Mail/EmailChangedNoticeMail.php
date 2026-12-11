<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;
use Illuminate\Queue\SerializesModels;

/**
 * Sent to a customer's previous email address once their account has moved to a new one, so a
 * change they did not make is noticed. The new address is masked.
 */
class EmailChangedNoticeMail extends Mailable
{
    use Queueable, SerializesModels;

    public function __construct(
        public string $name,
        public string $maskedNewEmail
    ) {
    }

    public function envelope(): Envelope
    {
        return new Envelope(
            subject: 'Your account email address was changed',
        );
    }

    public function content(): Content
    {
        return new Content(
            view: 'emails.email-changed-notice',
        );
    }

    public function attachments(): array
    {
        return [];
    }
}
