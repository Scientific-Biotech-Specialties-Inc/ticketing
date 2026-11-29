import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SidebarAdmin from './SidebarAdmin';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, name: 'Branch Admin', role: 'admin' },
    logout: vi.fn(),
  }),
}));

vi.mock('@/hooks/useLockBodyScroll', () => ({
  default: vi.fn(),
}));

describe('SidebarAdmin navigation separation', () => {
  beforeEach(() => {
    window.matchMedia = vi.fn(() => ({
      matches: false,
      media: '',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  it('shows Dashboard, management, and reporting links while omitting read-only metric tabs', () => {
    render(
      <MemoryRouter initialEntries={['/admin/dashboard']}>
        <SidebarAdmin collapsed={false} />
      </MemoryRouter>
    );

    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/admin/dashboard');
    expect(screen.getByRole('link', { name: 'Ticketing Employees' })).toHaveAttribute('href', '/admin/ticketing-employees');
    expect(screen.getByRole('link', { name: 'Reports' })).toHaveAttribute('href', '/admin/reports');

    expect(screen.queryByRole('link', { name: 'Departments' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Employees' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Predictive Analytics' })).toBeNull();
  });
});
