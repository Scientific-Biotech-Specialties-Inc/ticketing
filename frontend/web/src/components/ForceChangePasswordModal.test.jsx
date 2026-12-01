import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import ForceChangePasswordModal from './ForceChangePasswordModal';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, name: 'General Hospital', email: 'codesamtm@gmail.com', role: 'customer' },
    logout: vi.fn(),
  }),
}));

vi.mock('@/hooks/useLockBodyScroll', () => ({
  default: vi.fn(),
}));

describe('ForceChangePasswordModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('portals to document.body outside .login-container so login CSS resets cannot strip padding', () => {
    const { container } = render(
      <div className="login-container">
        <ForceChangePasswordModal />
      </div>
    );

    const loginContainer = container.querySelector('.login-container');
    expect(loginContainer).toBeInTheDocument();

    const dialog = screen.getByRole('dialog', { name: /change your password/i });
    expect(loginContainer.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
    expect(dialog.className).toContain('p-6');
    expect(screen.getByText('Verify Your Identity')).toBeInTheDocument();
    expect(screen.getAllByRole('textbox')).toHaveLength(6);
    expect(screen.getByRole('button', { name: /Verify Code/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resend Code/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Log Out/i })).toBeInTheDocument();
  });
});
