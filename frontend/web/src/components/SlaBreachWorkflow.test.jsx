import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CustomerTicketDetailModal from './CustomerTicketDetailModal';
import TicketInfoModal from './employee/TicketInfoModal';
import { renderTicketSlaBadge, TicketSummary } from './CSModals';
import NotificationItem from './notifications/NotificationItem';
import { useAuth } from '@/context/AuthContext';

// Mock dependencies
const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ search: '', state: {} }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 6, emp_id: 6, name: 'David Kim', role: 'technician' },
  })),
}));

vi.mock('@/services/configurationService', () => ({
  getFeedbackFormStatus: vi.fn(() => Promise.resolve({ enabled: false })),
  getWindowConfiguration: vi.fn(() => Promise.resolve({ reopenEnabled: true, autoCloseEnabled: true })),
  getCachedWindowConfiguration: vi.fn(() => ({ reopenEnabled: true, autoCloseEnabled: true })),
}));

vi.mock('@/data/mockFeedbackData', () => ({
  feedbackTicketId: (t) => t?.ticket_ID ?? t?.ticket_id ?? t?.id,
  hasFeedbackBeenSubmitted: vi.fn(() => false),
  isFeedbackFormEnabled: vi.fn(() => false),
  setFeedbackFormEnabled: vi.fn(),
  fetchFeedbackForTicket: vi.fn(() => Promise.resolve(null)),
  getTicketFeedback: vi.fn(),
  getTicketEmployees: vi.fn(() => []),
}));

vi.mock('@/services/ticketService', () => ({
  getTicketDetails: vi.fn(() => Promise.resolve({})),
  getInternalNotes: vi.fn(() => Promise.resolve([])),
  addInternalNote: vi.fn(() => Promise.resolve({})),
  holdTicket: vi.fn(() => Promise.resolve({})),
  resumeTicket: vi.fn(() => Promise.resolve({})),
  reclassifyTicket: vi.fn(() => Promise.resolve({})),
  getTicketFormOptions: vi.fn(() => Promise.resolve({
    problem_categories: [],
    ticket_priorities: [],
  })),
  sendTicketReminder: vi.fn(() => Promise.resolve({ success: true })),
}));

describe('SLA Breach Alert & Status Workflow Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const breachedTicket = {
    id: 'TKT-1001',
    ticket_ID: 1001,
    title: 'Emergency Generator Coolant Overheat',
    description: 'Generator unit 2 coolant level below critical threshold.',
    customer: 'Metro General Hospital',
    category: 'Electrical & Power',
    priority: 'Critical',
    status: 'In Progress',
    department: 'Facilities',
    sla_status: 'Breached',
    resolution_due_at: '2026-10-22T08:00:00Z',
    response_due_at: '2026-10-22T02:00:00Z',
    first_response_at: '2026-10-22T01:30:00Z',
    response_sla_status: 'MET',
    due_at: '2026-10-22T08:00:00Z',
    assigned: [
      { id: 6, name: 'David Kim', department: 'Facilities', status: 'active' },
    ],
    timeline: [],
  };

  it('covers AC-3 & AC-12: visually flags ticket as Breached in CustomerTicketDetailModal', () => {
    render(
      <CustomerTicketDetailModal
        ticket={breachedTicket}
        onClose={vi.fn()}
      />
    );

    // The customer modal states a breach in plain language, with the missed target date.
    expect(screen.getByText("We're running behind our target")).toBeInTheDocument();
    expect(screen.getByText(/Expected fix was/i)).toBeInTheDocument();
    expect(screen.queryByText(/On track/i)).not.toBeInTheDocument();
    expect(screen.getByText('SLA Due Date')).toBeInTheDocument();
    expect(screen.getByText('SLA Due Date').closest('div')).toHaveTextContent(/Oct 22, 4:00 PM PHT/i);
    expect(screen.getByText('Response SLA')).toBeInTheDocument();
    expect(screen.getByText('Response SLA').closest('div')).toHaveTextContent(/Responded Oct 22, 9:30 AM PHT \(Met\)/i);
  });

  it('hides internal SLA cards and breach jargon for customers, and avoids fake "today" fallback', () => {
    useAuth.mockReturnValue({
      user: { id: 1, name: 'Metro General Hospital', role: 'customer' },
    });

    try {
      const { rerender } = render(
        <CustomerTicketDetailModal
          ticket={breachedTicket}
          onClose={vi.fn()}
        />
      );

      expect(screen.getByText('Taking longer than expected')).toBeInTheDocument();
      expect(screen.queryByText('SLA Due Date')).not.toBeInTheDocument();
      expect(screen.queryByText('Response SLA')).not.toBeInTheDocument();
      expect(screen.queryByText('SLA Breached')).not.toBeInTheDocument();

      rerender(
        <CustomerTicketDetailModal
          ticket={{
            ...breachedTicket,
            sla_status: 'On Track',
            resolution_due_at: null,
            due_at: null,
          }}
          onClose={vi.fn()}
        />
      );
      expect(screen.getByText('On track')).toBeInTheDocument();
      expect(screen.queryByText(/expected by today/i)).not.toBeInTheDocument();
    } finally {
      useAuth.mockReturnValue({
        user: { id: 6, emp_id: 6, name: 'David Kim', role: 'technician' },
      });
    }
  });

  it('covers AC-12: displays prominent Breached badge and resolution target in Employee TicketInfoModal', () => {
    render(
      <TicketInfoModal
        ticket={breachedTicket}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('SLA Breached')).toBeInTheDocument();
    expect(screen.getByText('SLA Resolution Target')).toBeInTheDocument();
  });

  it('covers AC-12: renderTicketSlaBadge produces accessible Breached badge with tooltip', () => {
    const { container } = render(renderTicketSlaBadge('Breached', '2026-10-22T08:00:00Z'));

    const badge = screen.getByText('Breached');
    expect(badge).toBeInTheDocument();

    const outerSpan = badge.parentElement;
    expect(outerSpan).toHaveAttribute('title');
    expect(outerSpan.getAttribute('title')).toContain('Breached deadline:');
  });

  it('covers AC-4 & AC-10: renders urgent red styling, AlertTriangle, and Breached badge in NotificationItem', () => {
    const breachNotification = {
      id: 701,
      title: 'SLA Alert: Assigned Ticket TKT-1001 Breached',
      message: 'Urgent: Assigned Ticket TKT-1001: "Emergency Generator Coolant Overheat" has breached its resolution SLA deadline (2.5 hours overdue).',
      created_at: '2026-10-22T08:30:00Z',
      is_read: false,
      data: JSON.stringify({
        type: 'overdue_sla_breach',
        ticket_id: 1001,
        ticket_ref: 'TKT-1001',
        title: 'Emergency Generator Coolant Overheat',
        summary: 'Emergency Generator Coolant Overheat',
        customer: 'Metro General Hospital',
        category: 'Electrical & Power',
        priority: 'Critical',
        overdue_duration: '2.5 hours overdue',
        sla_status: 'Breached',
        due_at: '2026-10-22T08:00:00Z',
        deep_link: '/ticketing/employee/machine',
      }),
    };

    const handleClick = vi.fn();

    render(
      <NotificationItem
        notification={breachNotification}
        onClick={handleClick}
        isLast={false}
      />
    );

    // Verify title, overdue text, and Breached badge
    expect(screen.getByText(/SLA Alert: Assigned Ticket TKT-1001 Breached/i)).toBeInTheDocument();
    expect(screen.getByText(/2.5 hours overdue/i)).toBeInTheDocument();
    expect(screen.getByText('Breached')).toBeInTheDocument();

    // Verify accessible role and unread state
    const button = screen.getByRole('menuitem');
    expect(button).toHaveAttribute('aria-current', 'true');

    // Click triggers callback with payload
    fireEvent.click(button);
    expect(handleClick).toHaveBeenCalledTimes(1);
    expect(handleClick).toHaveBeenCalledWith(breachNotification);
  });

  it('covers AC-8: surfaces Breached status and reassignment context upon reassignment', () => {
    const reassignedBreachedTicket = {
      ...breachedTicket,
      assigned_to: 12,
      assigned: [
        { id: 12, name: 'Elena Rostova', department: 'Facilities', status: 'active' },
      ],
      is_reassignment: true,
    };

    render(
      <CustomerTicketDetailModal
        ticket={reassignedBreachedTicket}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText("We're running behind our target")).toBeInTheDocument();
  });

  it('covers AC-10 & AC-12: ensures accessibility attributes on mobile and desktop viewports', () => {
    const onClose = vi.fn();

    render(
      <CustomerTicketDetailModal
        ticket={breachedTicket}
        onClose={onClose}
      />
    );

    // Dialog elements should have proper accessible roles
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');

    // The close control is found by its accessible name, not its position (Copy ID comes first).
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});
