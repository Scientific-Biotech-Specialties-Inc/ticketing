import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Hourglass, Loader2, PauseCircle, ArrowUpCircle, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import echo from '@/services/echo';
import { acknowledgeEscalation, getEscalationTimer } from '@/services/ticketService';
import { formatPHT } from '@/components/ticket-modal/ticketModalUtils';

const TICK_MS = 30000;
const POLL_MS = 60000;

/** "2h 10m", "1d 4h", "15m"; under a minute reads as "under 1m". */
export function formatCountdown(ms) {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  if (totalMinutes < 1) return 'under 1m';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/**
 * What a timer shows right now: the countdown while it runs, "Paused While On Hold" while paused,
 * and the outcome once it ended.
 */
export function describeEscalationTimer(timer, nowMs) {
  if (!timer?.state) return null;
  switch (timer.state) {
    case 'running': {
      const due = Date.parse(timer.due_at);
      if (!Number.isFinite(due)) return { label: 'Auto Escalates to Branch Admin', variant: 'medium-warning', Icon: Hourglass };
      const left = due - nowMs;
      return {
        label: left > 0 ? `Auto Escalates to Branch Admin in ${formatCountdown(left)}` : 'Moving to Branch Admin Now',
        variant: 'medium-warning',
        Icon: Hourglass,
      };
    }
    case 'paused':
      return { label: 'Paused While On Hold', variant: 'medium-muted', Icon: PauseCircle };
    case 'stepped_up':
      return { label: 'Moved to Branch Admin Automatically', variant: 'medium-violet', Icon: ArrowUpCircle };
    case 'stopped':
      if (timer.stop_reason === 'acknowledged') {
        return { label: 'Acknowledged by Team Lead', variant: 'medium-success', Icon: CheckCircle2 };
      }
      if (timer.stop_reason === 'manual_escalation') {
        return { label: 'Escalated to Branch Admin', variant: 'medium-violet', Icon: ArrowUpCircle };
      }
      if (timer.stop_reason === 'no_branch_admin') {
        return { label: 'No Branch Admin: Stays With Team Lead', variant: 'medium-muted', Icon: XCircle };
      }
      if (timer.stop_reason === 'disabled') {
        return { label: 'Auto Escalation Switched Off', variant: 'medium-muted', Icon: XCircle };
      }
      return { label: 'Auto Escalation Cancelled', variant: 'medium-muted', Icon: XCircle };
    default:
      return null;
  }
}

/** The browser clock corrected by the server time the timer came with, ticking every 30 s. */
function useServerNow(serverTime) {
  const offset = useMemo(() => {
    const server = Date.parse(serverTime);
    return Number.isFinite(server) ? server - Date.now() : 0;
  }, [serverTime]);
  const [now, setNow] = useState(() => Date.now() + offset);

  useEffect(() => {
    setNow(Date.now() + offset);
    const id = setInterval(() => setNow(Date.now() + offset), TICK_MS);
    return () => clearInterval(id);
  }, [offset]);

  return now;
}

/**
 * The countdown chip. `timer` is the list summary or the full timer payload; `serverTime` is the
 * payload's server_time so a wrong browser clock does not skew the countdown.
 */
export function EscalationCountdownBadge({ timer, serverTime, className, size }) {
  const now = useServerNow(serverTime ?? timer?.server_time);
  const view = describeEscalationTimer(timer, now);
  if (!view) return null;
  const { Icon } = view;

  return (
    <Badge variant={view.variant} size={size} className={className} data-testid="escalation-countdown">
      <Icon className="w-3 h-3 mr-1 shrink-0" aria-hidden="true" />
      {view.label}
    </Badge>
  );
}

/**
 * Loads a ticket's latest countdown (staff only) and keeps it fresh: on every ticket.changed event
 * for the ticket, and on a slow poll in case real time is off.
 */
export function useEscalationTimer(ticketId, { enabled = true } = {}) {
  const id = Number(ticketId) || null;
  const skip = !enabled || !id;
  const [timer, setTimer] = useState(null);
  const [loading, setLoading] = useState(!skip);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (skip) return;
    const mine = ++seq.current;
    try {
      const data = await getEscalationTimer(id);
      if (mine === seq.current) setTimer(data || null);
    } catch {
      // Not staff, or the service is unreachable: show nothing rather than a broken chip.
      if (mine === seq.current) setTimer(null);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [skip, id]);

  useEffect(() => {
    if (skip) {
      setTimer(null);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    refresh();

    const channel = echo.channel('ticket-updates');
    const onChanged = (payload) => {
      const changed = Number(payload?.ticket_ID ?? payload?.ticketId ?? payload?.ticket_id);
      if (changed === id) refresh();
    };
    channel.listen('.ticket.changed', onChanged);
    const poll = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') refresh();
    }, POLL_MS);

    return () => {
      clearInterval(poll);
      channel?.stopListening?.('.ticket.changed', onChanged);
    };
  }, [skip, id, refresh]);

  return { timer, loading, refresh };
}

/**
 * Ticket detail block: the countdown, plus Acknowledge for a team lead on it. Renders nothing for a
 * ticket that never had a team lead escalation.
 */
export default function EscalationTimerPanel({ ticketId, enabled = true, showSkeleton = true, onAcknowledged }) {
  const { timer, loading, refresh } = useEscalationTimer(ticketId, { enabled });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!enabled) return null;
  if (loading) {
    return showSkeleton ? <Skeleton className="h-6 w-64" data-testid="escalation-countdown-skeleton" /> : null;
  }
  if (!timer?.state) return null;

  const handleAcknowledge = async () => {
    setSaving(true);
    setError('');
    try {
      await acknowledgeEscalation(ticketId);
      await refresh();
      onAcknowledged?.();
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not acknowledge this escalation. Try again.');
      await refresh();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="escalation-timer-panel">
      <div className="flex flex-wrap items-center gap-2">
        <EscalationCountdownBadge timer={timer} serverTime={timer.server_time} />
        {timer.due_at && (timer.state === 'running' || timer.state === 'paused') && (
          <span className="text-xs font-medium text-[#5A6178]">
            Team Lead due: {formatPHT(timer.due_at)}
          </span>
        )}
        {timer.can_acknowledge && (
          <Button
            size="sm"
            variant="outline"
            onClick={handleAcknowledge}
            disabled={saving}
            title="Take ownership so this ticket does not move to the branch admin automatically"
            className="h-8 text-xs gap-1 cursor-pointer"
          >
            {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
            <span>Acknowledge</span>
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
