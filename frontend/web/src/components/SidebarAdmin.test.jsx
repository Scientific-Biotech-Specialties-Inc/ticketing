import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SidebarAdmin from './SidebarAdmin';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, name: 'Branch Admin', role: 'admin' },
    logout: vi.fn(),
  }),
}));

vi.mock('@/services/ticketService', () => ({
  getAdminEscalations: vi.fn(() => Promise.resolve({ open_count: 3, tickets: [] })),
  ADMIN_ESCALATIONS_CHANGED: 'admin-escalations:changed',
  getLeaveRequestsForApproval: vi.fn(() => Promise.resolve({ pending_count: 2, requests: [] })),
  LEAVE_REQUESTS_CHANGED: 'leave-requests:changed',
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

    expect(screen.getByRole('link', { name: /Escalations/ })).toHaveAttribute('href', '/admin/escalations');

    expect(screen.queryByRole('link', { name: 'Departments' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Employees' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Predictive Analytics' })).toBeNull();
  });

  it('shows how many escalations wait on the branch admin', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/dashboard']}>
        <SidebarAdmin collapsed={false} />
      </MemoryRouter>
    );

    const link = screen.getByRole('link', { name: /Escalations/ });
    // Collapsed: a dot with the count for screen readers; expanded: the count itself.
    expect(await within(link).findByText(/^3( open)?$/)).toBeInTheDocument();
  });
});
