import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EmailChangeVerification from './EmailChangeVerification';
import * as authService from '@/services/authService';

vi.mock('@/services/authService', () => ({
  verifyEmailChange: vi.fn(),
  resendEmailChangeCode: vi.fn(),
  cancelEmailChange: vi.fn(),
}));

const pending = { pending_email: 'new@example.com', expires_in: 900, resend_in: 0 };

describe('EmailChangeVerification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('confirms the 6-digit code and reports the new address', async () => {
    authService.verifyEmailChange.mockResolvedValue({ email: 'new@example.com', message: 'Changed.' });
    const onVerified = vi.fn();

    render(<EmailChangeVerification pending={pending} onVerified={onVerified} onCancelled={vi.fn()} onPendingChange={vi.fn()} />);

    expect(screen.getByText('new@example.com')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Verification code'), { target: { value: '12a34 56' } });
    expect(screen.getByLabelText('Verification code')).toHaveValue('123456');

    fireEvent.click(confirm);

    await waitFor(() => expect(onVerified).toHaveBeenCalledWith('new@example.com', 'Changed.'));
    expect(authService.verifyEmailChange).toHaveBeenCalledWith('123456');
  });

  it('shows remaining tries on a wrong code and ends the change once it expires', async () => {
    const onCancelled = vi.fn();
    authService.verifyEmailChange
      .mockRejectedValueOnce({ error: 'INVALID_CODE', message: 'That code is not correct.', remaining_attempts: 2 })
      .mockRejectedValueOnce({ error: 'CODE_EXPIRED', message: 'This code has expired.' });

    render(<EmailChangeVerification pending={pending} onVerified={vi.fn()} onCancelled={onCancelled} onPendingChange={vi.fn()} />);

    const input = screen.getByLabelText('Verification code');
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/2 tries left/)).toBeInTheDocument();
    expect(onCancelled).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '111111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(onCancelled).toHaveBeenCalledWith('This code has expired.', true));
  });

  it('holds the resend button during the cooldown', () => {
    render(
      <EmailChangeVerification
        pending={{ ...pending, resend_in: 45 }}
        onVerified={vi.fn()}
        onCancelled={vi.fn()}
        onPendingChange={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /Resend code \(45s\)/ })).toBeDisabled();
  });

  it('cancels the pending change', async () => {
    authService.cancelEmailChange.mockResolvedValue({});
    const onCancelled = vi.fn();

    render(<EmailChangeVerification pending={pending} onVerified={vi.fn()} onCancelled={onCancelled} onPendingChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel change' }));

    await waitFor(() => expect(onCancelled).toHaveBeenCalledWith(expect.stringContaining('cancelled'), false));
    expect(authService.cancelEmailChange).toHaveBeenCalled();
  });
});
