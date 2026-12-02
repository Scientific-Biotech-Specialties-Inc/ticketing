<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{ $notificationTitle }}</title>
</head>
<body style="margin: 0; padding: 24px 0; background-color: #f8f9fa;">
    {{-- Inline styles only and the same markup as configuration-service's template emails, so every
         ticket email looks identical whether it came from a Super Admin template or this fallback. --}}
    <div style="font-family: Arial, -apple-system, BlinkMacSystemFont, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
        <div style="background-color: #252578; color: #ffffff; padding: 24px 28px;">
            <h2 style="margin: 0; font-size: 19px; font-weight: 700; color: #ffffff; letter-spacing: -0.025em;">SBSI Enterprise Support Desk</h2>
            <p style="margin: 6px 0 0 0; font-size: 12px; color: #cbd5e1;">{{ $notificationTitle }}</p>
        </div>
        <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
            <p>Dear {{ $recipientName !== '' ? $recipientName : 'Valued Customer' }},</p>
            <p>{{ $notificationMessage }}</p>
            <p>
                <strong>Ticket:</strong> #{{ $ticketRef }}<br>
                <strong>Subject:</strong> {{ $ticketTitle }}
                @if ($category !== '')
                    <br><strong>Category:</strong> {{ $category }}
                @endif
                @if ($priority !== '')
                    <br><strong>Priority:</strong> {{ $priority }}
                @endif
            </p>
            <p>Please log in to the portal to view the full details.</p>
            <p>Best regards,<br>{{ $fromName }}</p>

            <div style="margin-top: 28px; text-align: left;">
                <a href="{{ $ticketLink }}" target="_blank" style="display: inline-block; background-color: #252578; color: #ffffff !important; text-decoration: none; padding: 12px 26px; border-radius: 8px; font-weight: 700; font-size: 14px; box-shadow: 0 2px 4px rgba(37,37,120,0.2);">View Ticket Details</a>
            </div>
        </div>
        <div style="background-color: #f8f9fa; border-top: 1px solid #e2e8f0; padding: 18px 28px; font-size: 12px; color: #8d8b8f;">
            <p style="margin: 0; font-size: 11px; color: #8d8b8f; line-height: 1.5;">This is an automated notification from SBSI Enterprise Ticketing System. Please do not reply directly to this email.</p>
        </div>
    </div>
</body>
</html>
