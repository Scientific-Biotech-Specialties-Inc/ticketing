import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { AuthProvider, useAuth, resolveUserRole, resolveUserDepartment } from './AuthContext';
import axiosInstance from '@/api/axiosInstance';
import tokenStore from '@/auth/tokenStore';

vi.mock('@/api/axiosInstance', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    defaults: {
      headers: {
        common: {},
      },
    },
  },
}));

vi.mock('@/auth/tokenStore', () => ({
  default: {
    getToken: vi.fn(),
    setToken: vi.fn(),
    clearToken: vi.fn(),
  },
}));

function TestAuthConsumer() {
  const { user, isAuthenticated, isLoading, login, logout } = useAuth();
  return (
    <div>
      <span data-testid="is-loading">{isLoading ? 'true' : 'false'}</span>
      <span data-testid="is-auth">{isAuthenticated ? 'true' : 'false'}</span>
      <span data-testid="user-name">{user?.name || 'none'}</span>
      <span data-testid="user-email">{user?.email || 'none'}</span>
      <span data-testid="user-role">{user ? resolveUserRole(user) : 'none'}</span>
      <button
        onClick={() => login('agent@example.com', 'password')}
        data-testid="login-btn"
      >
        Login
      </button>
      <button onClick={() => logout()} data-testid="logout-btn">
        Logout
      </button>
    </div>
  );
}

describe('AuthContext and session management (AC-1, AC-15, AC-20)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('correctly resolves user role for various user structures (covers: AC-1, AC-15)', () => {
    expect(resolveUserRole(null)).toBe('');
    expect(resolveUserRole({ role: 'superadmin' })).toBe('superadmin');
    expect(resolveUserRole({ role: { name: 'admin' } })).toBe('admin');
    expect(resolveUserRole({ profile: { role: 'Customer Service' }, role: 'customer' })).toBe('Customer Service');
    expect(resolveUserRole({ profile: { role: { name: 'technician' } }, role: 'customer' })).toBe('technician');
  });

  it('correctly resolves user department (covers: AC-15)', () => {
    expect(resolveUserDepartment(null)).toBe('');
    expect(resolveUserDepartment({ department: 'Engineering' })).toBe('Engineering');
    expect(resolveUserDepartment({ department: { name: 'Support' } })).toBe('Support');
    expect(resolveUserDepartment({ profile: { department: 'Operations' } })).toBe('Operations');
  });

  it('clears session and local storage on logout including first login flags (covers: AC-15)', async () => {
    sessionStorage.setItem('user', JSON.stringify({ id: 10, email: 'test@example.com', role: 'employee' }));
    sessionStorage.setItem('first_login_pending', 'true');
    localStorage.setItem('user', JSON.stringify({ id: 10, email: 'test@example.com', role: 'employee' }));
    tokenStore.getToken.mockReturnValue('mock-token');
    axiosInstance.post.mockResolvedValueOnce({ data: { success: true } });

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-loading').textContent).toBe('false');
    });

    await act(async () => {
      screen.getByTestId('logout-btn').click();
    });

    expect(sessionStorage.getItem('user')).toBeNull();
    expect(sessionStorage.getItem('first_login_pending')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(sessionStorage.getItem('is_logged_out')).toBe('true');
  });

  it('initializes from session revalidation and populates user state (covers: AC-20)', async () => {
    const mockUser = {
      id: 42,
      emp_id: 42,
      email: 'tech@example.com',
      role: 'employee',
      department: 'Service',
    };
    tokenStore.getToken.mockReturnValue('valid-token');
    axiosInstance.get.mockResolvedValueOnce({
      data: {
        user: mockUser,
        token: 'valid-token',
        is_first_login: false,
      },
    });

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-loading').textContent).toBe('false');
    });

    expect(screen.getByTestId('is-auth').textContent).toBe('true');
    expect(screen.getByTestId('user-email').textContent).toBe('tech@example.com');
  });

  it('replaces a stale cross role user record when a different account hydrates (covers: AC-4)', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 7, email: 'old.employee@example.com', role: 'employee' }));
    tokenStore.getToken.mockReturnValue('valid-token');
    axiosInstance.get.mockResolvedValueOnce({
      data: {
        user: { id: 1, email: 'admin@example.com', role: 'admin' },
        token: 'valid-token',
        is_first_login: false,
      },
    });

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('user-email').textContent).toBe('admin@example.com');
    });

    const stored = JSON.parse(localStorage.getItem('user'));
    expect(stored.email).toBe('admin@example.com');
    expect(stored.id).toBe(1);
    expect(resolveUserRole(stored)).toBe('admin');
  });

  it('sanitizes customer session data and restricts it to sessionStorage (removes from localStorage)', async () => {
    tokenStore.getToken.mockReturnValue('customer-token');
    const customerPayload = {
      id: 3,
      client_name: 'Customer One',
      first_name: 'Customer',
      last_name: 'One',
      email: 'customer@gmail.com',
      phone: '+63 912 345 6789',
      contact_number: '+63 912 345 6789',
      address: '123 Tech Park Ave, Metro Manila',
      role: 'customer',
      status: true,
      created_at: '2026-06-10T12:24:44.000000Z',
      updated_at: '2026-10-15T01:14:01.000000Z',
    };

    axiosInstance.get.mockResolvedValueOnce({
      data: {
        user: customerPayload,
        token: 'customer-token',
        is_first_login: false,
      },
    });

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('user-email').textContent).toBe('customer@gmail.com');
    });

    // Verify localStorage has no customer record
    expect(localStorage.getItem('user')).toBeNull();

    // Verify sessionStorage has the sanitized customer record. The email stays (spec 0034 decision);
    // address, phone and timestamps are still stripped.
    const rawSession = sessionStorage.getItem('user');
    const sessionStored = JSON.parse(rawSession);
    expect(sessionStored).toBeDefined();
    expect(sessionStored.id).toBe(3);
    expect(sessionStored.email).toBe('customer@gmail.com');
    expect(sessionStored.email_enc).toBeUndefined();
    expect(sessionStored.role).toBe('customer');
    expect(sessionStored.address).toBeUndefined();
    expect(sessionStored.phone).toBeUndefined();
    expect(sessionStored.contact_number).toBeUndefined();
    expect(sessionStored.created_at).toBeUndefined();
    expect(sessionStored.updated_at).toBeUndefined();
  });

  it('migrates and purges legacy customer data found in localStorage on boot', async () => {
    tokenStore.getToken.mockReturnValue('customer-token');
    const legacyCustomer = {
      id: 3,
      client_name: 'Customer One',
      address: '123 Tech Park Ave, Metro Manila',
      contact_number: '+63 912 345 6789',
      email: 'customer@gmail.com',
      role: 'customer',
    };

    localStorage.setItem('user', JSON.stringify(legacyCustomer));
    axiosInstance.get.mockResolvedValueOnce({
      data: {
        user: legacyCustomer,
        token: 'customer-token',
        is_first_login: false,
      },
    });

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-loading').textContent).toBe('false');
    });

    // localStorage should now be purged of customer data
    expect(localStorage.getItem('user')).toBeNull();

    // sessionStorage should hold the sanitized record. The email stays (spec 0034 decision).
    const rawSession = sessionStorage.getItem('user');
    const sessionStored = JSON.parse(rawSession);
    expect(sessionStored.id).toBe(3);
    expect(sessionStored.email).toBe('customer@gmail.com');
    expect(sessionStored.email_enc).toBeUndefined();
    expect(sessionStored.address).toBeUndefined();
    expect(sessionStored.contact_number).toBeUndefined();
  });

  it('blocks silent re-authentication on history forward navigation if logged out', async () => {
    sessionStorage.setItem('is_logged_out', 'true');
    tokenStore.getToken.mockReturnValue(null);

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-loading').textContent).toBe('false');
    });

    expect(screen.getByTestId('is-auth').textContent).toBe('false');
    expect(screen.getByTestId('user-email').textContent).toBe('none');
    // Ensure axios was NOT called to silently refresh token
    expect(axiosInstance.post).not.toHaveBeenCalledWith('/auth/refresh', expect.anything(), expect.anything());
  });

  it('populates user.name from client_name when /me returns a customer model without name', async () => {
    tokenStore.getToken.mockReturnValue('customer-token');
    axiosInstance.get.mockResolvedValueOnce({
      data: {
        user: {
          id: 9,
          client_name: "St. Luke's Medical Center",
          email: 'contact@stlukes.test',
        },
        token: 'customer-token',
        is_first_login: false,
      },
    });

    render(
      <AuthProvider>
        <TestAuthConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('is-loading').textContent).toBe('false');
    });

    expect(screen.getByTestId('user-name').textContent).toBe("St. Luke's Medical Center");
  });
});
