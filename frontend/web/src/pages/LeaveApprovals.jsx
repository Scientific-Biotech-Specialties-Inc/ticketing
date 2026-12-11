import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import SkeletonLoader from '@/components/SkeletonLoader';
import LeaveHandoverPanel from '@/components/leave/LeaveHandoverPanel';
import {
  getLeaveRequestsForApproval,
  respondToLeaveRequest,
} from '@/services/ticketService';

const STATUS_TABS = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: '', label: 'All' },
];

const STATUS_BADGES = {
  pending: { label: 'Pending', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  approved: { label: 'Approved', className: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  rejected: { label: 'Rejected', className: 'bg-red-50 text-red-700 border-red-200' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const LEAVE_TYPE_LABELS = {
  vacation: 'Vacation',
  sick: 'Sick',
  emergency: 'Emergency',
  other: 'Other',
};

export default function LeaveApprovals() {
  const [statusFilter, setStatusFilter] = useState('pending');
  const [requests, setRequests] = useState([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');
  const [actingId, setActingId] = useState(null);
  const [pendingDecision, setPendingDecision] = useState(null);
  const [noteById, setNoteById] = useState({});
  const [expanded, setExpanded] = useState({});
  const [focusTick, setFocusTick] = useState(0);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await getLeaveRequestsForApproval(statusFilter);
      setRequests(Array.isArray(data?.requests) ? data.requests : []);
      setPendingCount(Number(data?.pending_count || 0));
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load leave requests.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  // Moves made by the safety net show up without a reload: refetch the list and any open panel
  // when the window regains focus.
  useEffect(() => {
    const onFocus = () => {
      load({ silent: true });
      setFocusTick((n) => n + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const handleDecision = async (req, action) => {
    setError('');
    setBanner('');
    setActingId(req.id);
    try {
      const res = await respondToLeaveRequest(req.id, action, noteById[req.id] || '');
      setBanner(res?.message || `Leave request ${action === 'approve' ? 'approved' : 'rejected'}.`);
      setNoteById((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
      // After approving a leave with open tickets, open its handover panel straight away.
      const approved = res?.request;
      if (action === 'approve' && approved?.can_handover && Number(approved?.handover_pending_count || 0) > 0) {
        setExpanded((prev) => ({ ...prev, [req.id]: true }));
        if (statusFilter === 'pending') {
          setStatusFilter('approved');
          return;
        }
      }
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to update leave request.');
    } finally {
      setActingId(null);
    }
  };

  const subtitle = useMemo(() => {
    if (pendingCount > 0) {
      return `${pendingCount} pending leave ${pendingCount === 1 ? 'request' : 'requests'} awaiting your review. After approval, hand over the employee's open tickets here.`;
    }
    return 'Review leave requests within your scope and hand over the open tickets of people going on leave.';
  }, [pendingCount]);

  return (
    <div className="p-4 sm:p-8 space-y-6 max-w-6xl mx-auto font-sans">
      <PageHeader
        title="Leave Approvals"
        subtitle={subtitle}
      />

      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        {STATUS_TABS.map((tab) => {
          const active = statusFilter === tab.id;
          return (
            <button
              key={tab.id || 'all'}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#252578] text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:border-[#252578]/40'
              }`}
            >
              {tab.label}
              {tab.id === 'pending' && pendingCount > 0 ? ` (${pendingCount})` : ''}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {banner && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
          <span>{banner}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          <SkeletonLoader className="h-24 w-full rounded-2xl" />
          <SkeletonLoader className="h-24 w-full rounded-2xl" />
          <SkeletonLoader className="h-24 w-full rounded-2xl" />
        </div>
      ) : requests.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
          <CalendarOff size={28} className="mx-auto text-slate-400" />
          <p className="text-sm font-semibold text-[#1E293B]">No leave requests in this view</p>
          <p className="text-xs text-[#8D8B8F]">
            Requests submitted by staff under your supervision will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((req) => {
            const badge = STATUS_BADGES[req.status] || STATUS_BADGES.pending;
            const isActing = actingId === req.id;
            const actionNeeded = req.status === 'approved' && Number(req.handover_pending_count || 0) > 0;
            const showHandover = req.can_handover
              && (Number(req.active_open_tickets_count || 0) > 0 || req.status === 'approved');
            const isOpen = Boolean(expanded[req.id]);
            // A leave is approved only once every open ticket is moved off the employee.
            const ticketsBlockApproval = req.status === 'pending' && Number(req.active_open_tickets_count || 0) > 0;

            return (
              <div
                key={req.id}
                className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-bold text-[#1E293B]">
                        {req.employee_name}
                      </span>
                      {req.department && (
                        <Badge variant="outline" className="bg-slate-50 text-slate-700 border-slate-200">
                          {req.department}
                        </Badge>
                      )}
                      {req.branch && (
                        <Badge variant="outline" className="bg-slate-50 text-slate-600 border-slate-200">
                          {req.branch}
                        </Badge>
                      )}
                      <Badge variant="outline" className={badge.className}>
                        {badge.label}
                      </Badge>
                      {actionNeeded && (
                        <Badge
                          variant="outline"
                          className="bg-amber-50 text-amber-800 border-amber-200"
                          data-testid={`leave-action-needed-${req.id}`}
                        >
                          Action Needed
                        </Badge>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#252578]">
                        <Calendar size={14} />
                        {req.start_date} to {req.end_date}
                      </span>
                      <span>
                        {req.days_count} {req.days_count === 1 ? 'day' : 'days'} &bull;{' '}
                        {LEAVE_TYPE_LABELS[req.leave_type] || req.leave_type}
                      </span>
                      <span className="text-[#8D8B8F]">
                        Approver Tier: {req.approver_tier_label}
                      </span>
                    </div>

                    <p className="text-sm text-slate-700">{req.reason}</p>

                    {req.active_open_tickets_count > 0 && req.status === 'pending' && (
                      <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                        <AlertTriangle size={13} />
                        {req.active_open_tickets_count} open {req.active_open_tickets_count === 1 ? 'ticket' : 'tickets'}. Reassign or return them to the department queue before approving.
                      </div>
                    )}

                    {req.approver_name && (
                      <p className="text-xs text-[#8D8B8F]">
                        Decided by <strong className="text-slate-700">{req.approver_name}</strong>
                        {req.decision_note ? ` — "${req.decision_note}"` : ''}
                      </p>
                    )}
                  </div>

                  {req.can_act && req.status === 'pending' && (
                    <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-2 shrink-0 lg:w-72">
                      <input
                        type="text"
                        maxLength={500}
                        placeholder="Optional decision note..."
                        value={noteById[req.id] || ''}
                        onChange={(e) => setNoteById((prev) => ({ ...prev, [req.id]: e.target.value }))}
                        className="w-full rounded-xl border border-slate-200 bg-[#F8F9FA] px-3 py-2 text-xs text-[#1E293B] outline-none focus:bg-white focus:ring-2 focus:ring-[#2E85D8]"
                      />
                      <div className="flex items-center gap-2 w-full sm:w-auto lg:w-full justify-end">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isActing}
                          onClick={() => setPendingDecision({ req, action: 'reject' })}
                          className="flex-1 sm:flex-initial border-red-200 text-red-700 hover:bg-red-50 cursor-pointer gap-1"
                        >
                          {isActing ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}
                          Reject
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isActing || ticketsBlockApproval}
                          title={ticketsBlockApproval ? 'Hand over every open ticket first' : undefined}
                          onClick={() => setPendingDecision({ req, action: 'approve' })}
                          className="flex-1 sm:flex-initial bg-[#252578] hover:bg-[#1b1b5e] text-white cursor-pointer gap-1 disabled:cursor-not-allowed"
                        >
                          {isActing ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                          Approve
                        </Button>
                      </div>
                      {ticketsBlockApproval && (
                        <p className="text-[11px] text-[#8D8B8F] text-right" data-testid={`leave-approve-blocked-${req.id}`}>
                          Approve unlocks once no tickets are left with this employee.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {showHandover && (
                  <div className="border-t border-slate-200 pt-3 space-y-3">
                    <button
                      type="button"
                      onClick={() => setExpanded((prev) => ({ ...prev, [req.id]: !isOpen }))}
                      aria-expanded={isOpen}
                      aria-controls={`leave-handover-${req.id}`}
                      data-testid={`leave-handover-toggle-${req.id}`}
                      className="inline-flex items-center gap-2 text-xs font-semibold text-[#252578] hover:text-[#2E85D8] cursor-pointer"
                    >
                      {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      {isOpen ? 'Hide tickets' : 'Hand over tickets'}
                      {actionNeeded ? ` (${req.handover_pending_count} without a decision)` : ''}
                    </button>
                    {isOpen && (
                      <div id={`leave-handover-${req.id}`}>
                        <LeaveHandoverPanel
                          leaveId={req.id}
                          refreshKey={focusTick}
                          onSaved={() => load({ silent: true })}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <ConfirmationModal
        isOpen={Boolean(pendingDecision)}
        onClose={() => { if (!actingId) setPendingDecision(null); }}
        onConfirm={async () => {
          if (!pendingDecision) return;
          const { req, action } = pendingDecision;
          await handleDecision(req, action);
          setPendingDecision(null);
        }}
        loading={Boolean(pendingDecision && actingId === pendingDecision.req?.id)}
        variant={pendingDecision?.action === 'approve' ? 'primary' : 'destructive'}
        title={pendingDecision?.action === 'approve' ? 'Approve Leave Request?' : 'Reject Leave Request?'}
        description={
          pendingDecision?.action === 'approve'
            ? `Approve ${pendingDecision.req?.employee_name}'s leave request (${pendingDecision.req?.start_date} to ${pendingDecision.req?.end_date})?`
            : `Reject ${pendingDecision?.req?.employee_name}'s leave request (${pendingDecision?.req?.start_date} to ${pendingDecision?.req?.end_date})?`
        }
        confirmLabel={pendingDecision?.action === 'approve' ? 'Confirm Approve' : 'Confirm Reject'}
      />
    </div>
  );
}
