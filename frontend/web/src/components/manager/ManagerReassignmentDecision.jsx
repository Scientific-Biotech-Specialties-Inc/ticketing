import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { DecisionCard, RejectReasonModal } from '@/components/ticket-modal';
import { getEligibleEmployees, respondReassignment } from '@/services/ticketService';

/**
 * A team lead's decision on a reassignment request from one of their own staff, shown inside the
 * ticket modal the same way the CS ticket modal shows it: approve and hand the ticket to one or
 * more employees of their department, or reject it with a reason (the requester keeps the ticket).
 */
export default function ManagerReassignmentDecision({
  ticket,
  staff = [],
  department = '',
  managerId = null,
  onDone,
}) {
  const [isProcessing, setIsProcessing] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [error, setError] = useState('');

  const ticketId = Number(ticket?.ticket_ID) || Number(String(ticket?.id || '').replace(/\D/g, '')) || null;
  const requesterId = Number(ticket?.reassignmentRequestedById) || null;
  const requesterName = ticket?.reassignmentRequestedBy || 'Assigned Employee';
  const canDecide = Boolean(ticket?.can_respond_reassignment);

  // The staff status list is Customer Service only, so a team lead loads the employees eligible for
  // this ticket instead (the same rules the server checks when the reassignment is approved).
  const [eligible, setEligible] = useState(null);
  useEffect(() => {
    if (!canDecide || !ticketId) return undefined;
    let cancelled = false;
    Promise.resolve(getEligibleEmployees(ticket))
      .then((data) => {
        if (!cancelled) setEligible(Array.isArray(data?.eligible_employees) ? data.eligible_employees : []);
      })
      .catch(() => { if (!cancelled) setEligible([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId, canDecide]);
  const loadingEmployees = canDecide && eligible === null;
  const pool = eligible && eligible.length > 0 ? eligible : staff;

  // Replacements come from the team lead's own department, never the requester or the team lead.
  const availableEmployees = useMemo(() => {
    const dept = String(department || '').trim().toLowerCase();
    return pool.filter((e) => {
      const id = Number(e.id ?? e.emp_id);
      if (!id || id === requesterId || id === Number(managerId)) return false;
      return !dept || String(e.department || '').trim().toLowerCase() === dept;
    });
  }, [pool, department, requesterId, managerId]);

  if (!canDecide) return null;

  const nameOf = (id) => availableEmployees.find((e) => Number(e.id ?? e.emp_id) === Number(id))?.name || `Employee #${id}`;

  const handleApprove = async (ids) => {
    const newEmployeeIds = (ids || []).map(Number).filter((id) => id > 0);
    if (newEmployeeIds.length === 0) return;
    setIsProcessing(true);
    setError('');
    try {
      await respondReassignment({ ticketId, action: 'approve', newEmployeeId: newEmployeeIds[0], newEmployeeIds });
      onDone?.({ tone: 'success', text: `Reassignment approved. ${ticket.id} is now assigned to ${newEmployeeIds.map(nameOf).join(', ')}.` });
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to approve the reassignment. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  // The team lead takes the ticket off the requester and works it themself.
  const handleTakeOver = async () => {
    if (!managerId) return;
    setIsProcessing(true);
    setError('');
    try {
      await respondReassignment({ ticketId, action: 'approve', newEmployeeId: Number(managerId), newEmployeeIds: [Number(managerId)] });
      onDone?.({ tone: 'success', text: `Reassignment approved. You now work ${ticket.id}; find it under My Tickets.` });
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to take over the ticket. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReject = async (reason) => {
    setIsProcessing(true);
    setError('');
    try {
      await respondReassignment({ ticketId, action: 'deny', reason });
      setShowReject(false);
      onDone?.({ tone: 'success', text: `Reassignment rejected. ${requesterName} keeps ${ticket.id}.` });
    } catch (err) {
      setShowReject(false);
      setError(err?.response?.data?.message || 'Failed to reject the reassignment. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="manager-reassignment-decision">
      <DecisionCard
        requestingEmployee={{ name: requesterName, department }}
        reason={ticket.reassignmentReason}
        availableEmployees={availableEmployees}
        isLoadingEmployees={loadingEmployees}
        onApproveAndReassign={handleApprove}
        onOpenRejectDialog={() => setShowReject(true)}
        onTakeOver={managerId ? handleTakeOver : null}
        isProcessing={isProcessing}
      />
      {error && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
      <RejectReasonModal
        isOpen={showReject}
        onClose={() => !isProcessing && setShowReject(false)}
        onConfirmReject={handleReject}
        technicianName={requesterName}
        isSubmitting={isProcessing}
      />
    </div>
  );
}
