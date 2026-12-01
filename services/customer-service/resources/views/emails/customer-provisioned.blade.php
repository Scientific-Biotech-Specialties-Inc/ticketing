<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Your Account is Ready</title>
</head>
<body style="margin: 0; padding: 24px 0; background-color: #f8f9fa;">
    {{-- Inline styles only and the same shell as the ticket notification emails (navy header,
         white card, grey footer), so every SBSI email looks the same in any mail client. --}}
    <div style="font-family: Arial, -apple-system, BlinkMacSystemFont, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
        <div style="background-color: #252578; color: #ffffff; padding: 24px 28px;">
            <h2 style="margin: 0; font-size: 19px; font-weight: 700; color: #ffffff; letter-spacing: -0.025em;">SBSI Enterprise Support Desk</h2>
            <p style="margin: 6px 0 0 0; font-size: 12px; color: #cbd5e1;">Your Account is Ready</p>
        </div>
        <div style="padding: 28px; color: #1e293b; font-size: 14px; line-height: 1.6;">
            <p>Dear {{ $client->client_name !== '' ? $client->client_name : 'Valued Customer' }},</p>
            <p>Your SBSI Enterprise Support Desk account has been created. Use the details below to log in and report problems with your equipment or software.</p>

            <table role="presentation" cellpadding="0" cellspacing="0" style="width: 100%; border-collapse: collapse; margin: 16px 0; background-color: #f8f9fa; border: 1px solid #e2e8f0; border-radius: 8px;">
                <tr>
                    <td style="padding: 16px 16px 8px 16px; font-size: 12px; font-weight: 700; color: #8d8b8f; width: 150px; vertical-align: top;">Email</td>
                    <td style="padding: 16px 16px 8px 0; font-size: 14px; color: #1e293b; word-break: break-all;">{{ $client->email }}</td>
                </tr>
                <tr>
                    <td style="padding: 8px 16px 16px 16px; font-size: 12px; font-weight: 700; color: #8d8b8f; vertical-align: top;">Temporary Password</td>
                    <td style="padding: 8px 16px 16px 0; font-family: 'Courier New', monospace; font-size: 16px; font-weight: 700; color: #252578; letter-spacing: 1px;">{{ $temporaryPassword }}</td>
                </tr>
            </table>

            <div style="margin: 0 0 16px 0; padding: 16px; background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; color: #92400e; font-size: 13px;">
                <strong>This temporary password works for {{ $expiresMinutes }} minutes only.</strong>
                If it expires, open the login page and use <strong>Forgot Password</strong> to get a new code by email.
            </div>

            <p>When you first log in, we will send a verification code to this email address and ask you to set your own password.</p>
            <p>Best regards,<br>SBSI Enterprise Support Desk</p>

            <div style="margin-top: 28px; text-align: left;">
                <a href="{{ $loginUrl }}" target="_blank" style="display: inline-block; background-color: #252578; color: #ffffff !important; text-decoration: none; padding: 12px 26px; border-radius: 8px; font-weight: 700; font-size: 14px; box-shadow: 0 2px 4px rgba(37,37,120,0.2);">Log In to Your Account</a>
            </div>
        </div>
        <div style="background-color: #f8f9fa; border-top: 1px solid #e2e8f0; padding: 18px 28px; font-size: 12px; color: #8d8b8f;">
            <p style="margin: 0 0 6px 0; font-size: 11px; color: #8d8b8f; line-height: 1.5;">If you did not expect this email, please contact the SBSI support team.</p>
            <p style="margin: 0; font-size: 11px; color: #8d8b8f; line-height: 1.5;">This is an automated notification from SBSI Enterprise Ticketing System. Please do not reply directly to this email.</p>
        </div>
    </div>
</body>
</html>
