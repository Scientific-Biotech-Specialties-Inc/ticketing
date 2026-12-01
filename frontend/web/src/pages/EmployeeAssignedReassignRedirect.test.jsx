import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import ReassignmentModal from '@/components/employee/ReassignmentModal';
import EmployeeAssigned from '@/pages/EmployeeAssigned';
import * as ticketService from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({ user: { id: 77, emp_id: 77, email: 'employee1@gmail.com', role: 'service' } })),
}));

vi.mock('@/hooks/useRealtimeRefresh', () => ({ default: vi.fn() }));
vi.mock('@/hooks/useLockBodyScroll', () => ({ default: vi.fn() }));

vi.mock('@/services/ticketService', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    requestReassignment: vi.fn(() => Promise.resolve({ status: 'success' })),
    getEmployeeAssignedTickets: vi.fn(),
    acceptTicket: vi.fn(),
    updateTicket: vi.fn(),
    updateEmployeeTicketOverride: vi.fn(),
    clearEmployeeTicketsCache: vi.fn(),
  };
});

function LocationProbe() {
  const loc = useLocation();
  return (
    <div data-testid="location-probe">
      {loc.pathname}
      {loc.search}|{JSON.stringify(loc.state)}
    </div>
  );
}

describe('Employee reassignment redirect & temporary highlight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('redirects immediately on ReassignmentModal submit with highlightTicketId in route state', async () => {
    const onClose = vi.fn();
    const onReassignSuccess = vi.fn();
    const ticket = { id: 'TKT-412', ticket_ID: 412, title: 'MRI Cooling Pump Alarm' };

    render(
      <MemoryRouter initialEntries={['/employee/machine']}>
        <Routes>
          <Route
            path="/employee/machine"
            element={
              <ReassignmentModal
                ticket={ticket}
                onClose={onClose}
                onReassignSuccess={onReassignSuccess}
              />
            }
          />
          <Route path="/employee/assigned" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    );

    const textarea = screen.getByPlaceholderText(/Detail why you cannot complete this assignment/i);
    fireEvent.change(textarea, { target: { value: 'Assigned to another site today' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit Request/i }));

    await waitFor(() => {
      expect(ticketService.requestReassignment).toHaveBeenCalledWith({
        ticketId: 412,
        reason: 'Assigned to another site today',
      });
      expect(onReassignSuccess).toHaveBeenCalledWith('TKT-412', 'Assigned to another site today');
      expect(onClose).toHaveBeenCalled();
      expect(screen.getByTestId('location-probe')).toHaveTextContent(
        '/employee/assigned?tab=pending_reassignment|{"tab":"pending_reassignment","highlightTicketId":412}'
      );
    });
  });

  it('opens Pending Reassignment tab and temporarily highlights the target row on EmployeeAssigned', async () => {
    ticketService.getEmployeeAssignedTickets.mockResolvedValue([
      {
        id: 'TKT-412',
        ticket_ID: 412,
        title: 'MRI Cooling Pump Alarm',
        customer: 'Makati Med',
        category: 'Service',
        priority: 'High',
        status: 'Pending Reassignment',
        reassignmentRequested: true,
        reassignmentStatus: 'Pending',
        accepted: false,
        lastUpdate: '2026-12-01T01:00:00Z',
      },
      {
        id: 'TKT-413',
        ticket_ID: 413,
        title: 'Ultrasound Probe Calibration',
        customer: 'St Lukes',
        category: 'Service',
        priority: 'Medium',
        status: 'Pending Reassignment',
        reassignmentRequested: true,
        reassignmentStatus: 'Pending',
        accepted: false,
        lastUpdate: '2026-12-01T00:50:00Z',
      },
    ]);

    vi.useFakeTimers({ shouldAdvanceTime: true });

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/employee/assigned',
            search: '?tab=pending_reassignment',
            state: { tab: 'pending_reassignment', highlightTicketId: 412 },
          },
        ]}
      >
        <Routes>
          <Route path="/employee/assigned" element={<EmployeeAssigned />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('MRI Cooling Pump Alarm')).toBeInTheDocument();
    });

    const targetRow = document.querySelector('[data-ticket-row="412"]');
    const otherRow = document.querySelector('[data-ticket-row="413"]');
    expect(targetRow).not.toBeNull();
    expect(targetRow).toHaveAttribute('aria-current', 'true');
    expect(targetRow.className).toContain('bg-accent/10');
    expect(otherRow).not.toHaveAttribute('aria-current');

    // Temporary highlight clears after 6 seconds
    await act(async () => {
      vi.advanceTimersByTime(6100);
    });
    expect(targetRow).not.toHaveAttribute('aria-current');
  });
});
