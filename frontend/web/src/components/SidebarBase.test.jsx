import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SidebarBase from './SidebarBase';

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, name: 'Super Admin', role: 'superadmin' },
    logout: vi.fn(),
  }),
}));

vi.mock('@/hooks/useLockBodyScroll', () => ({
  default: vi.fn(),
}));

const navItems = [
  { name: 'Dashboard', path: '/superadmin/dashboard', icon: <span>D</span> },
  { name: 'Ticket Config', path: '/superadmin/config/defaults', icon: <span>C</span> },
];

function mockMatchMedia({ mobile = false, coarse = false } = {}) {
  window.matchMedia = vi.fn((query) => ({
    matches: query.includes('max-width: 639px')
      ? mobile
      : query.includes('pointer: coarse')
        ? coarse
        : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

describe('SidebarBase toggle-sidebar behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMatchMedia({ mobile: false, coarse: false });
  });

  it('expands and collapses the desktop sidebar when toggle-sidebar is dispatched', () => {
    const onHoverChange = vi.fn();
    render(
      <MemoryRouter>
        <SidebarBase navItems={navItems} onHoverChange={onHoverChange} />
      </MemoryRouter>
    );

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(nav.className).toContain('w-20');
    expect(onHoverChange).toHaveBeenLastCalledWith(false);

    act(() => {
      window.dispatchEvent(new CustomEvent('toggle-sidebar'));
    });

    expect(nav.className).toContain('w-64');
    expect(onHoverChange).toHaveBeenLastCalledWith(true);

    // Mouse leaving while pinned should not collapse or desync layout margin
    fireEvent.mouseLeave(nav);
    expect(nav.className).toContain('w-64');
    expect(onHoverChange).toHaveBeenLastCalledWith(true);

    act(() => {
      window.dispatchEvent(new CustomEvent('toggle-sidebar'));
    });

    expect(nav.className).toContain('w-20');
    expect(onHoverChange).toHaveBeenLastCalledWith(false);
  });

  it('collapses a pinned desktop sidebar on Escape', () => {
    const onHoverChange = vi.fn();
    render(
      <MemoryRouter>
        <SidebarBase navItems={navItems} onHoverChange={onHoverChange} />
      </MemoryRouter>
    );

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });

    act(() => {
      window.dispatchEvent(new CustomEvent('toggle-sidebar'));
    });
    expect(nav.className).toContain('w-64');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(nav.className).toContain('w-20');
    expect(onHoverChange).toHaveBeenLastCalledWith(false);
  });

  it('opens and closes the mobile drawer when toggle-sidebar is dispatched', () => {
    mockMatchMedia({ mobile: true, coarse: true });

    render(
      <MemoryRouter>
        <SidebarBase navItems={navItems} />
      </MemoryRouter>
    );

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(nav.className).toContain('-translate-x-full');

    act(() => {
      window.dispatchEvent(new CustomEvent('toggle-sidebar'));
    });
    expect(nav.className).toContain('translate-x-0');

    act(() => {
      window.dispatchEvent(new CustomEvent('toggle-sidebar'));
    });
    expect(nav.className).toContain('-translate-x-full');
  });

  it('shows the unread message dot on the messages nav item and hides it when count reaches 0', () => {
    const itemsWithMessages = [
      ...navItems,
      { name: 'Messages', path: '/cs/messages', icon: <span>M</span> },
    ];

    render(
      <MemoryRouter>
        <SidebarBase navItems={itemsWithMessages} />
      </MemoryRouter>
    );

    expect(screen.queryByText(/unread messages/i)).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('messages:unread', { detail: { count: 2 } }));
    });
    expect(screen.getByText('2 unread messages')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('messages:unread', { detail: { count: 0 } }));
    });
    expect(screen.queryByText(/unread messages/i)).not.toBeInTheDocument();
  });
});
