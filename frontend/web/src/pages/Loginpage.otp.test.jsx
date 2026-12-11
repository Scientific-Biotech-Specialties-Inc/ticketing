import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = {
  login: vi.fn(),
  verifyLoginOtp: vi.fn(),
  resendLoginOtp: vi.fn(),
  clearError: vi.fn(),
  isAuthenticated: false,
  user: null,
  isFirstLogin: false,
};

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => auth,
  resolveUserRole: (u) => u?.role || '',
  resolveUserDepartment: (u) => u?.department || '',
}));

vi.mock('@/services/configurationService', () => ({
  getSystemStatus: () => Promise.resolve('Operational'),
}));

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => navigate,
}));

import { Loginpage } from './Loginpage';

const challenge = {
  success: true,
  otpRequired: true,
  challengeId: 'challenge-abc',
  emailHint: 'm***s@stlukes.test',
  expiresIn: 300,
  resendIn: 60,
};

const signIn = async () => {
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'maria.santos@stlukes.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Secret123!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  return screen.findByText('Check Your Email');
};

describe('Loginpage emailed sign in code', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    auth.login.mockResolvedValue(challenge);
  });

  const renderPage = () =>
    render(
      <MemoryRouter>
        <Loginpage mode="customer" />
      </MemoryRouter>
    );

  it('shows the code step with the masked email after the password is accepted', async () => {
    renderPage();
    await signIn();

    expect(screen.getByText('m***s@stlukes.test')).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resend code in 01:00/ })).toBeDisabled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps only digits and enables Verify at six of them', async () => {
    renderPage();
    await signIn();

    const input = screen.getByLabelText('Verification Code');
    const verify = screen.getByRole('button', { name: 'Verify and Sign In' });
    fireEvent.change(input, { target: { value: '12a3' } });
    expect(input).toHaveValue('123');
    expect(verify).toBeDisabled();

    fireEvent.change(input, { target: { value: '1234567' } });
    expect(input).toHaveValue('123456');
    expect(verify).toBeEnabled();
  });

  it('signs in and goes to the customer dashboard on a correct code', async () => {
    auth.verifyLoginOtp.mockResolvedValue({ success: true, user: { role: 'customer' }, isFirstLogin: false });
    renderPage();
    await signIn();

    fireEvent.change(screen.getByLabelText('Verification Code'), { target: { value: '482913' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and Sign In' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/customer-dashboard', { replace: true }));
    expect(auth.verifyLoginOtp).toHaveBeenCalledWith('challenge-abc', '482913');
  });

  it('shows remaining attempts on a wrong code and stays on the code step', async () => {
    auth.verifyLoginOtp.mockResolvedValue({ success: false, error: 'Incorrect verification code.', remainingAttempts: 3, restart: false });
    renderPage();
    await signIn();

    fireEvent.change(screen.getByLabelText('Verification Code'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and Sign In' }));

    expect(await screen.findByText('Incorrect verification code. 3 attempt(s) remaining.')).toBeInTheDocument();
    expect(screen.getByLabelText('Verification Code')).toHaveValue('');
  });

  it('returns to the password step when the code has expired', async () => {
    auth.verifyLoginOtp.mockResolvedValue({ success: false, error: 'Your verification code has expired. Please sign in again.', restart: true });
    renderPage();
    await signIn();

    fireEvent.change(screen.getByLabelText('Verification Code'), { target: { value: '111111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and Sign In' }));

    expect(await screen.findByText('Your verification code has expired. Please sign in again.')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('lets the customer go back and use a different account', async () => {
    renderPage();
    await signIn();

    fireEvent.click(screen.getByRole('button', { name: 'Use a different account' }));

    expect(screen.getByText('Welcome Back!')).toBeInTheDocument();
  });

  it('resends a code once the countdown is over', async () => {
    auth.login.mockResolvedValue({ ...challenge, resendIn: 0 });
    auth.resendLoginOtp.mockResolvedValue({ success: true, resendIn: 60, expiresIn: 300 });
    renderPage();
    await signIn();

    fireEvent.click(screen.getByRole('button', { name: 'Resend code' }));

    expect(await screen.findByText('A new code has been sent to m***s@stlukes.test.')).toBeInTheDocument();
    expect(auth.resendLoginOtp).toHaveBeenCalledWith('challenge-abc');
    expect(screen.getByRole('button', { name: /Resend code in 01:00/ })).toBeDisabled();
  });
});
