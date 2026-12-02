import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  CalendarOff,
  CheckCircle2,
  Clock,
  Loader2,
  Send,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import SkeletonLoader from '@/components/SkeletonLoader';
import {
  cancelLeaveRequest,
  getMyLeaveRequests,
  submitLeaveRequest,
} from '@/services/ticketService';

const LEAVE_TYPE_OPTIONS = [
  { value: 'vacation', label: 'Vacation Leave' },
  { value: 'sick', label: 'Sick Leave' },
  { value: 'emergency', label: 'Emergency Leave' },
  { value: 'other', label: 'Other / Personal' },
];

const LEAVE_TYPE_LABELS = {
  vacation: 'Vacation',
  sick: 'Sick',
  emergency: 'Emergency',
  other: 'Other',
};

const STATUS_BADGES = {
  pending: { label: 'Pending', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  approved: { label: 'Approved', className: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  rejected: { label: 'Rejected', className: 'bg-red-50 text-red-700 border-red-200' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-100 text-slate-600 border-slate-200' },
};

/** What happened to one ticket handed over during a leave, and to whom. */
function handoverSummary(h) {
  const to = Array.isArray(h.to) && h.to.length ? h.to.join(', ') : '';
  switch (h.action) {
    case 'reassigned':
      return `reassigned to ${to || 'a teammate'}`;
    case 'queued':
      return `returned to the ${h.department || 'department'} queue`;
    case 'co_assignee_dropped':
      return 'continued by a co-assignee or the department';
    case 'escalation_dropped':
      return 'stayed with the escalation holders';
    case 'returned_to_cs':
      return 'returned to Customer Service';
    default:
      return h.action;
  }
}

function todayYmd() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function LeaveRequestsCard({ role = '' }) {
  const normalizedRole = String(role || '').trim().toLowerCase();
  const isSuperAdmin = ['superadmin', 'super admin', 'system administrator'].includes(normalizedRole);

  const [requests, setRequests] = useState([]);
  const [approverLabel, setApproverLabel] = useState('Department Manager');
  const [loading, setLoading] = useState(!isSuperAdmin);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [form, setForm] = useState({
    leave_type: 'vacation',
    start_date: todayYmd(),
    end_date: todayYmd(),
    reason: '',
  });

  const loadRequests = useCallback(async () => {
    if (isSuperAdmin) return;
    setLoading(true);
    setError('');
    try {
      const data = await getMyLeaveRequests();
      setRequests(Array.isArray(data?.requests) ? data.requests : []);
      if (data?.approver_label) setApproverLabel(data.approver_label);
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load your leave requests right now.');
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  const activeLeave = useMemo(() => {
    const today = todayYmd();
    return requests.find(
      (r) => r.status === 'approved' && r.start_date <= today && r.end_date >= today
    ) || null;
  }, [requests]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!form.start_date || !form.end_date || form.end_date < form.start_date) {
      setError('End date must be on or after the start date.');
      return;
    }
    if (!form.reason.trim()) {
      setError('Please enter a short reason for your leave request.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitLeaveRequest({
        leave_type: form.leave_type,
        start_date: form.start_date,
        end_date: form.end_date,
        reason: form.reason.trim(),
      });
      setSuccess(res?.message || 'Leave request submitted.');
      setForm((prev) => ({ ...prev, reason: '' }));
      await loadRequests();
    } catch (err) {
      const errors = err?.response?.data?.errors;
      const firstErr = errors ? Object.values(errors).flat()[0] : null;
      setError(firstErr || err?.response?.data?.message || 'Failed to submit leave request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (id) => {
    setError('');
    setSuccess('');
    setCancellingId(id);
    try {
      await cancelLeaveRequest(id);
      setSuccess('Leave request cancelled.');
      await loadRequests();
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not cancel this leave request.');
    } finally {
      setCancellingId(null);
    }
  };

  if (isSuperAdmin) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#252578]/10 text-[#252578] flex items-center justify-center">
              <CalendarOff size={20} />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#1E293B]">Leave &amp; Time Off</h3>
              <p className="text-xs text-[#8D8B8F]">
                Superadmin accounts review Branch Admin leave requests rather than submitting requests for approval.
              </p>
            </div>
          </div>
          <Link
            to="/superadmin/leave-requests"
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#252578] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1d1d60] transition-colors"
          >
            Review Leave Approvals
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#252578]/10 text-[#252578] flex items-center justify-center shrink-0">
            <CalendarOff size={20} />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#1E293B]">Leave &amp; Time Off Requests</h3>
            <p className="text-xs text-[#8D8B8F]">
              Requests route to your <span className="font-semibold text-[#1E293B]">{approverLabel}</span> for approval.
            </p>
          </div>
        </div>
        {activeLeave && (
          <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200 self-start sm:self-center">
            On Leave ({activeLeave.start_date} to {activeLeave.end_date})
          </Badge>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          <AlertCircle size={15} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
          <span>{success}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-4 rounded-xl border border-slate-200 bg-[#F8F9FA] p-4">
        <div className="md:col-span-4">
          <label htmlFor="leave-type" className="mb-1.5 block text-xs font-semibold text-[#1E293B]">
            Leave Type
          </label>
          <select
            id="leave-type"
            value={form.leave_type}
            onChange={(e) => setForm((prev) => ({ ...prev, leave_type: e.target.value }))}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-[#1E293B] outline-none focus:ring-2 focus:ring-[#2E85D8]"
          >
            {LEAVE_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>

        <div className="md:col-span-4">
          <label htmlFor="leave-start" className="mb-1.5 block text-xs font-semibold text-[#1E293B]">
            Start Date
          </label>
          <input
            id="leave-start"
            type="date"
            value={form.start_date}
            onChange={(e) => {
              const start = e.target.value;
              setForm((prev) => ({
                ...prev,
                start_date: start,
                end_date: prev.end_date < start ? start : prev.end_date,
              }));
            }}
            required
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-[#1E293B] outline-none focus:ring-2 focus:ring-[#2E85D8]"
          />
        </div>

        <div className="md:col-span-4">
          <label htmlFor="leave-end" className="mb-1.5 block text-xs font-semibold text-[#1E293B]">
            End Date
          </label>
          <input
            id="leave-end"
            type="date"
            min={form.start_date}
            value={form.end_date}
            onChange={(e) => setForm((prev) => ({ ...prev, end_date: e.target.value }))}
            required
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-[#1E293B] outline-none focus:ring-2 focus:ring-[#2E85D8]"
          />
        </div>

        <div className="md:col-span-9">
          <label htmlFor="leave-reason" className="mb-1.5 block text-xs font-semibold text-[#1E293B]">
            Reason / Handover Notes
          </label>
          <input
            id="leave-reason"
            type="text"
            maxLength={500}
            placeholder="Briefly state your reason and any handover details..."
            value={form.reason}
            onChange={(e) => setForm((prev) => ({ ...prev, reason: e.target.value }))}
            required
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-[#1E293B] outline-none focus:ring-2 focus:ring-[#2E85D8]"
          />
        </div>

        <div className="md:col-span-3 flex items-end">
          <Button
            type="submit"
            disabled={submitting}
            className="w-full bg-[#252578] hover:bg-[#1c1c61] text-white rounded-xl cursor-pointer gap-2"
          >
            {submitting ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
            {submitting ? 'Submitting...' : 'Request Leave'}
          </Button>
        </div>
      </form>

      <div className="space-y-3">
        <h4 className="text-xs font-bold uppercase tracking-wider text-[#8086A3]">
          My Leave History
        </h4>

        {loading ? (
          <div className="space-y-2">
            <SkeletonLoader className="h-14 w-full rounded-xl" />
            <SkeletonLoader className="h-14 w-full rounded-xl" />
          </div>
        ) : requests.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-[#8D8B8F]">
            You have not submitted any leave requests yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {requests.map((req) => {
              const badge = STATUS_BADGES[req.status] || STATUS_BADGES.pending;
              const today = todayYmd();
              const canCancel =
                req.status === 'pending' ||
                (req.status === 'approved' && req.end_date >= today);

              return (
                <div key={req.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[#1E293B]">
                        <Calendar size={14} className="text-[#252578]" />
                        {req.start_date} to {req.end_date}
                      </span>
                      <span className="text-xs text-[#8D8B8F]">
                        ({req.days_count} {req.days_count === 1 ? 'day' : 'days'} &bull; {LEAVE_TYPE_LABELS[req.leave_type] || req.leave_type})
                      </span>
                      <Badge variant="outline" className={badge.className}>
                        {badge.label}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-600">{req.reason}</p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#8D8B8F]">
                      <span className="inline-flex items-center gap-1">
                        <Clock size={11} />
                        Approver tier: {req.approver_tier_label}
                      </span>
                      {req.approver_name && (
                        <span>
                          Decided by <strong className="text-slate-700">{req.approver_name}</strong>
                        </span>
                      )}
                      {req.decision_note && (
                        <span className="italic text-slate-600">Note: &ldquo;{req.decision_note}&rdquo;</span>
                      )}
                    </div>
                    {Array.isArray(req.handovers) && req.handovers.length > 0 && (
                      <div className="pt-2 space-y-1" data-testid={`leave-handovers-${req.id}`}>
                        <p className="text-[11px] font-semibold text-slate-700">
                          Tickets handed over while you were away
                        </p>
                        <ul className="space-y-1">
                          {req.handovers.map((h) => (
                            <li key={h.ticket_id} className="text-[11px] text-slate-600">
                              <span className="font-mono font-semibold text-[#252578]">{h.ticket_ref}</span>
                              {' '}{handoverSummary(h)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  {canCancel && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={cancellingId === req.id}
                      onClick={() => handleCancel(req.id)}
                      className="shrink-0 text-xs text-red-600 border-red-200 hover:bg-red-50 cursor-pointer gap-1.5 self-start sm:self-center"
                    >
                      {cancellingId === req.id ? <Loader2 size={13} className="animate-spin" /> : <XCircle size={13} />}
                      Cancel
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
