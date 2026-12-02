import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  ArrowUpRight,
  ShieldAlert,
  AlertTriangle,
  User,
  Building2,
  Tag,
  CheckCircle2,
  Clock,
  Layers,
  HelpCircle,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import useLockBodyScroll from '@/hooks/useLockBodyScroll';
import EscalationChainPreview, { useEscalationPreview, firstStepRecipients } from '@/components/cs/EscalationChainPreview';

/**
 * Categorize ticket into Service, IT, or Others
 */
export const resolveCategoryType = (categoryName = '', departmentName = '') => {
  const normCat = String(categoryName || '').toLowerCase();
  const normDept = String(departmentName || '').toLowerCase();

  // Service: Position level rules (L1 -> L2 -> L3)
  if (
    normCat.includes('service') ||
    normCat.includes('machine') ||
    normCat.includes('maintenance') ||
    normCat.includes('radiology') ||
    normCat.includes('biomedical') ||
    normCat.includes('mri') ||
    normCat.includes('x-ray') ||
    normDept.includes('service')
  ) {
    return 'service';
  }

  // IT: Technical role / team rules
  if (
    normCat.includes('it') ||
    normCat.includes('software') ||
    normCat.includes('hardware') ||
    normCat.includes('network') ||
    normCat.includes('system') ||
    normCat.includes('security') ||
    normDept.includes('it')
  ) {
    return 'it';
  }

  // Others: Configured routing target rules
  return 'others';
};

/**
 * TS032: Escalation Modal
 * Escalation goes to the team lead of each assigned employee's department (an IT and a Service
 * assignee reach both team leads); with no team lead it goes straight to the branch admin.
 * The recipients shown come from ticket-service, the same rules it uses when escalating.
 */
export default function EscalateTicketModal({
  isOpen,
  onClose,
  ticket,
  employees = [],
  onConfirmEscalate,
  isEscalating = false,
  error = '',
}) {
  useLockBodyScroll(isOpen);

  const [escalationReason, setEscalationReason] = useState('');
  const [validationError, setValidationError] = useState('');
  const categoryName = ticket?.category || ticket?.category_name || '';
  const categoryType = useMemo(
    () => resolveCategoryType(categoryName, ticket?.department || ticket?.department_name || ''),
    [categoryName, ticket?.department, ticket?.department_name]
  );

  const cleanTicketId = Number(ticket?.ticket_ID) || Number(String(ticket?.id || '').replace(/\D/g, '')) || null;

  // Same rules the server uses when escalating: team leads first, or the branch admin when there are none.
  const { preview, loading: loadingManagers, error: previewError } = useEscalationPreview(cleanTicketId, null, isOpen);

  // The team leads CS ticked; a branch admin first step has no choice to make.
  const [selectedLeadIds, setSelectedLeadIds] = useState([]);

  useEffect(() => {
    setEscalationReason('');
    setValidationError('');
    setSelectedLeadIds([]);
  }, [isOpen]);

  if (!isOpen || !ticket) return null;

  const firstStep = firstStepRecipients(preview);
  const hasRecipients = firstStep.length > 0;
  const picksTeamLeads = preview?.first_level === 'team_lead';
  const recipients = picksTeamLeads
    ? firstStep.filter((p) => selectedLeadIds.includes(Number(p.id)))
    : firstStep;

  const toggleTeamLead = (person) => {
    const id = Number(person.id);
    setValidationError('');
    setSelectedLeadIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (!hasRecipients) {
      setValidationError('Nobody can receive this escalation: there is no team lead or branch admin for it.');
      return;
    }
    if (recipients.length === 0) {
      setValidationError('Select at least one team lead to escalate to.');
      return;
    }
    if (!escalationReason.trim()) {
      setValidationError('Please provide a brief reason or context for this escalation.');
      return;
    }

    setValidationError('');
    await onConfirmEscalate({
      managers: recipients,
      departments: (preview?.departments || []).map((d) => d.department),
      reason: escalationReason.trim(),
      categoryType,
      categoryName,
    });
  };

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1.5px] overscroll-none animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="escalate-modal-title"
    >
      <div className="relative w-full max-w-xl rounded-2xl bg-surface border border-border shadow-modal overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="bg-[#252578] text-white px-6 py-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/20 flex items-center justify-center text-white shrink-0">
              <ArrowUpRight className="w-5 h-5 text-rose-300" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-full bg-rose-500/30 text-rose-200 border border-rose-400/30 font-sans">
                  TS032 Escalation
                </span>
                <span className="text-xs text-white/70 font-mono">
                  {ticket.ticket_number || ticket.id}
                </span>
              </div>
              <h3 id="escalate-modal-title" className="text-lg font-bold tracking-tight text-white mt-0.5 font-sans">
                Escalate Ticket
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isEscalating}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleConfirm} className="p-6 overflow-y-auto overscroll-contain space-y-5 flex-1">
          {/* Routing rule */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wide">
              Escalation Routing
            </span>
            <p className="text-xs text-slate-600 leading-relaxed">
              The ticket goes to the team lead of each assigned employee&apos;s department. An unassigned ticket goes
              to every team lead in its branch. With no team lead, it goes straight to the branch admin. A team lead can pass it on to the branch admin later.
            </p>
          </div>

          <div className="space-y-2" data-testid="escalation-recipients">
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
              Escalation Recipients
            </label>
            <EscalationChainPreview
              preview={preview}
              loading={loadingManagers}
              error={previewError}
              selectedIds={picksTeamLeads ? selectedLeadIds : null}
              onToggleTeamLead={picksTeamLeads ? toggleTeamLead : null}
            />
          </div>

          {hasRecipients && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="escalation-reason" className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Reason for Escalation <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[10px] text-slate-400">
                    {escalationReason.length}/500
                  </span>
                </div>
                <textarea
                  id="escalation-reason"
                  rows={3}
                  maxLength={500}
                  value={escalationReason}
                  onChange={(e) => setEscalationReason(e.target.value)}
                  placeholder="Explain why this ticket is being escalated (e.g. Unresolved fault after diagnosis; needs management attention)..."
                  className="w-full rounded-xl border border-slate-200 bg-page p-3 text-xs text-slate-900 outline-none focus:border-[#2E85D8] focus:ring-1 focus:ring-[#2E85D8] placeholder:text-slate-400"
                  required
                />
              </div>
            </>
          )}

          {/* Validation / Server Error Banner */}
          {(error || validationError) && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{error || validationError}</span>
            </div>
          )}

          {/* Handoff Notice */}
          <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3 flex items-start gap-2.5 text-xs text-blue-900">
            <Clock className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Upon confirmation, the ticket moves to <strong>Escalated</strong> and the people you selected above are notified. The assigned employees keep the ticket.
            </p>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isEscalating}
              className="px-4"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isEscalating || recipients.length === 0 || loadingManagers}
              className="bg-[#252578] hover:bg-[#1e1e60] text-white px-5 flex items-center gap-1.5"
            >
              {isEscalating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Escalating...</span>
                </>
              ) : (
                <>
                  <ArrowUpRight className="w-4 h-4" />
                  <span>Confirm Escalation</span>
                </>
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
