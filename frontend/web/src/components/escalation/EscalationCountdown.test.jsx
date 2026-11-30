import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EscalationTimerPanel, {
  EscalationCountdownBadge,
  describeEscalationTimer,
  formatCountdown,
} from './EscalationCountdown';
import { acknowledgeEscalation, getEscalationTimer } from '@/services/ticketService';

const mockChannel = { listen: vi.fn(), stopListening: vi.fn() };
vi.mock('@/services/echo', () => ({ default: { channel: vi.fn(() => mockChannel) } }));
vi.mock('@/services/ticketService', () => ({
  getEscalationTimer: vi.fn(),
  acknowledgeEscalation: vi.fn(),
}));

const NOW = Date.parse('2026-12-01T10:00:00Z');

describe('formatCountdown', () => {
  it('reads hours and minutes, days and hours, and under a minute', () => {
    expect(formatCountdown(130 * 60000)).toBe('2h 10m');
    expect(formatCountdown((28 * 60) * 60000)).toBe('1d 4h');
    expect(formatCountdown(15 * 60000)).toBe('15m');
    expect(formatCountdown(20000)).toBe('under 1m');
  });
});

describe('describeEscalationTimer', () => {
  it('counts down while running and shows the outcome once it ended', () => {
    const due = new Date(NOW + 130 * 60000).toISOString();
    expect(describeEscalationTimer({ state: 'running', due_at: due }, NOW).label).toBe('Auto Escalates to Branch Admin in 2h 10m');
    expect(describeEscalationTimer({ state: 'paused' }, NOW).label).toBe('Paused While On Hold');
    expect(describeEscalationTimer({ state: 'stepped_up' }, NOW).label).toBe('Moved to Branch Admin Automatically');
    expect(describeEscalationTimer({ state: 'stopped', stop_reason: 'acknowledged' }, NOW).label).toBe('Acknowledged by Team Lead');
    expect(describeEscalationTimer({ state: 'stopped', stop_reason: 'status_change' }, NOW).label).toBe('Auto Escalation Cancelled');
    expect(describeEscalationTimer(null, NOW)).toBeNull();
  });
});

describe('EscalationCountdownBadge', () => {
  it('uses the server time, not the browser clock', () => {
    // The browser clock is a day ahead; the server says it is 10:00 and the ticket is due at 12:10.
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 24 * 3600000);
    render(
      <EscalationCountdownBadge
        timer={{ state: 'running', due_at: new Date(NOW + 130 * 60000).toISOString() }}
        serverTime={new Date(NOW).toISOString()}
      />
    );
    expect(screen.getByTestId('escalation-countdown')).toHaveTextContent('Auto Escalates to Branch Admin in 2h 10m');
    vi.restoreAllMocks();
  });
});

describe('EscalationTimerPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a skeleton while loading, then the countdown with Acknowledge for a team lead', async () => {
    getEscalationTimer
      .mockResolvedValueOnce({ state: 'running', due_at: new Date(Date.now() + 3600000).toISOString(), can_acknowledge: true, server_time: new Date().toISOString() })
      .mockResolvedValueOnce({ state: 'stopped', stop_reason: 'acknowledged', can_acknowledge: false, server_time: new Date().toISOString() });
    acknowledgeEscalation.mockResolvedValue({ state: 'stopped' });

    render(<EscalationTimerPanel ticketId={42} />);
    expect(screen.getByTestId('escalation-countdown-skeleton')).toBeInTheDocument();
    expect(await screen.findByText(/Auto Escalates to Branch Admin in/)).toBeInTheDocument();
    expect(screen.getByText(/Team Lead due:/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Acknowledge/ }));
    await waitFor(() => expect(acknowledgeEscalation).toHaveBeenCalledWith(42));
    expect(await screen.findByText('Acknowledged by Team Lead')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Acknowledge/ })).not.toBeInTheDocument();
  });

  it('renders nothing without a timer, when disabled, or when the timer cannot be read', async () => {
    getEscalationTimer.mockResolvedValueOnce(null);
    const { container, rerender } = render(<EscalationTimerPanel ticketId={7} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());

    getEscalationTimer.mockRejectedValueOnce({ response: { status: 403 } });
    rerender(<EscalationTimerPanel ticketId={8} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());

    rerender(<EscalationTimerPanel ticketId={9} enabled={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('does not flash a skeleton while loading when showSkeleton is false', async () => {
    getEscalationTimer.mockResolvedValueOnce(null);
    const { container } = render(<EscalationTimerPanel ticketId={11} showSkeleton={false} />);
    expect(screen.queryByTestId('escalation-countdown-skeleton')).not.toBeInTheDocument();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
