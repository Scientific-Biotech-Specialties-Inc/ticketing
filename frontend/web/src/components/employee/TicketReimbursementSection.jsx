import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileText,
  ReceiptText,
  RotateCcw,
  Tag,
  User,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDisplayDate } from '@/utils/dateUtils';

const STATUS_TONES = {
  approved: {
    badge: 'success',
    box: 'border-emerald-200 bg-emerald-50/60',
    title: 'text-emerald-950',
    sub: 'text-emerald-700',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600',
  },
  rejected: {
    badge: 'destructive',
    box: 'border-rose-200 bg-rose-50/60',
    title: 'text-rose-950',
    sub: 'text-rose-700',
    icon: AlertTriangle,
    iconColor: 'text-rose-600',
  },
  revise: {
    badge: 'warning',
    box: 'border-amber-200 bg-amber-50/60',
    title: 'text-amber-950',
    sub: 'text-amber-700',
    icon: AlertCircle,
    iconColor: 'text-amber-600',
  },
  pending: {
    badge: 'warning',
    box: 'border-amber-200 bg-amber-50/60',
    title: 'text-amber-950',
    sub: 'text-amber-700',
    icon: Clock,
    iconColor: 'text-amber-600',
  },
};

function buildReimbursementTimeline(claim) {
  if (!claim) return [];
  if (Array.isArray(claim.history) && claim.history.length > 0) {
    return claim.history.map((evt, idx) => ({
      id: evt.id || `serms-evt-${idx}`,
      label: evt.label || 'SERMS Update',
      actorName: evt.actor_name || evt.actorName || 'SERMS Integration',
      actorRole: evt.actor_role || evt.actorRole || 'System',
      isSystem: Boolean(evt.is_system ?? evt.isSystem),
      timestamp: evt.timestamp || evt.created_at || claim.updatedAt || claim.submittedAt,
      text: evt.text || evt.message || '',
      beforeStatus: evt.before_status ?? evt.beforeStatus ?? null,
      afterStatus: evt.after_status ?? evt.afterStatus ?? null,
    }));
  }

  const events = [];
  if (claim.submittedAt) {
    events.push({
      id: 'serms-submitted',
      label: 'Reimbursement Requested',
      actorName: 'Assigned Employee',
      actorRole: 'Staff',
      isSystem: false,
      timestamp: claim.submittedAt,
      text: `Filed ${claim.category || 'expense'} claim #${claim.claimNumber} for PHP ${Number(claim.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}${claim.receiptCount ? ` (${claim.receiptCount} receipt${claim.receiptCount === 1 ? '' : 's'})` : ''}.`,
      beforeStatus: null,
      afterStatus: 'Submitted',
    });
  }

  const updateTs = claim.approvedAt || claim.updatedAt;
  if (updateTs && (claim.statusKey !== 'submitted' || claim.rejectionComment || claim.message)) {
    events.unshift({
      id: 'serms-status-update',
      label: `Claim ${claim.status}`,
      actorName: 'SERMS Integration',
      actorRole: 'Finance',
      isSystem: true,
      timestamp: updateTs,
      text: claim.rejectionComment || claim.message || `SERMS updated claim status to ${claim.status}.`,
      beforeStatus: 'Submitted',
      afterStatus: claim.status,
    });
  }

  return events;
}

/**
 * Collapsible SERMS Expense Reimbursement section for the Ticket History detail page.
 * Mirrors the TicketActivityTimeline card, chevron, and chronological action timeline
 * so CS and staff see every SERMS action automatically without opening a modal.
 */
export default function TicketReimbursementSection({
  claim = null,
  canSubmit = false,
  eligible = false,
  loading = false,
  error = null,
  onRetry,
  onOpenModal,
  defaultCollapsed = false,
}) {
  const [isCollapsed, setIsCollapsed] = useState(Boolean(defaultCollapsed));
  const timelineEvents = useMemo(() => buildReimbursementTimeline(claim), [claim]);

  if (!loading && !claim && !canSubmit && !eligible && !error) {
    return null;
  }

  const tone = STATUS_TONES[claim?.statusKey] || STATUS_TONES.pending;
  const ToneIcon = tone.icon;

  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          !isCollapsed ? 'border-b border-border pb-3.5 mb-4' : ''
        }`}
      >
        <div
          role="button"
          tabIndex={0}
          aria-expanded={!isCollapsed}
          onClick={() => setIsCollapsed((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setIsCollapsed((prev) => !prev);
            }
          }}
          className="flex items-center justify-between gap-3 flex-1 cursor-pointer select-none group"
        >
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <ReceiptText className="w-4 h-4 text-primary shrink-0" />
              <h3 className="text-xs font-bold text-slate-dark uppercase tracking-wider">
                SERMS Expense Reimbursement{timelineEvents.length > 0 ? ` (${timelineEvents.length})` : ''}
              </h3>
              {claim ? (
                <Badge variant={tone.badge} className="text-[11px]">
                  {claim.status}
                </Badge>
              ) : canSubmit || eligible ? (
                <Badge variant="success" className="text-[11px]">
                  Eligible for Claim
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {claim
                ? `Claim #${claim.claimNumber} · Chronological record of SERMS reimbursement actions.`
                : 'Request or track out-of-pocket expense reimbursement via SERMS.'}
            </p>
          </div>

          <span
            className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-border bg-page text-slate-600 group-hover:bg-slate-100 group-hover:text-slate-900 transition-colors shrink-0"
            title={isCollapsed ? 'Expand reimbursement history' : 'Collapse reimbursement history'}
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-200 ${
                isCollapsed ? '' : 'rotate-180'
              }`}
            />
          </span>
        </div>
      </div>

      {!isCollapsed && (
        <div className="space-y-4">
          {loading && !claim && (
            <div className="space-y-2" aria-label="Loading reimbursement">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-20 w-full rounded-xl" />
            </div>
          )}

          {error && !claim && !loading && (
            <div className="rounded-xl p-3 border border-rose-200 bg-rose-50 text-xs text-rose-800 flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </span>
              {typeof onRetry === 'function' && (
                <Button type="button" variant="outline" size="sm" onClick={onRetry} className="h-8 text-xs gap-1.5">
                  <RotateCcw className="w-3.5 h-3.5" /> Retry
                </Button>
              )}
            </div>
          )}

          {claim && (
            <>
              <div className={`rounded-xl p-4 border space-y-3 ${tone.box}`}>
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2">
                    <ToneIcon className={`w-5 h-5 ${tone.iconColor}`} />
                    <div>
                      <h4 className={`font-bold text-sm ${tone.title}`}>Reimbursement Filed</h4>
                      <p className={`text-xs font-mono mt-0.5 ${tone.sub}`}>{claim.claimNumber}</p>
                    </div>
                  </div>
                  <Badge variant={tone.badge} size="default">{claim.status}</Badge>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-black/5 text-xs">
                  <div>
                    <span className={`block ${tone.sub}`}>Expense Category</span>
                    <span className={`font-semibold ${tone.title}`}>{claim.category || '—'}</span>
                  </div>
                  <div>
                    <span className={`block ${tone.sub}`}>Claim Amount</span>
                    <span className={`font-bold text-sm ${tone.title}`}>
                      PHP {Number(claim.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div>
                    <span className={`block ${tone.sub}`}>Date of Expense</span>
                    <span className={`font-medium ${tone.title}`}>{claim.date || '—'}</span>
                  </div>
                  <div>
                    <span className={`block ${tone.sub}`}>Attached Receipts</span>
                    <span className={`font-medium ${tone.title}`}>{claim.receiptCount ?? 0} File(s)</span>
                  </div>
                </div>

                {claim.description && (
                  <div className="pt-2 border-t border-black/5 text-xs">
                    <span className={`block ${tone.sub}`}>Business Purpose</span>
                    <p className={`mt-0.5 italic ${tone.title}`}>&quot;{claim.description}&quot;</p>
                  </div>
                )}

                {Array.isArray(claim.receipts) && claim.receipts.length > 0 && (
                  <div className="pt-2 border-t border-black/5 text-xs space-y-1.5">
                    <span className={`block ${tone.sub}`}>Attached Files</span>
                    <div className="flex flex-wrap gap-2">
                      {claim.receipts.map((file, idx) => (
                        file.url ? (
                          <a
                            key={`${file.name}-${idx}`}
                            href={file.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/80 border border-black/10 text-xs font-medium text-slate-800 hover:bg-white transition-colors"
                          >
                            <FileText className="w-3.5 h-3.5 text-primary shrink-0" />
                            <span className="truncate max-w-[200px]">{file.name}</span>
                          </a>
                        ) : (
                          <span
                            key={`${file.name}-${idx}`}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/80 border border-black/10 text-xs font-medium text-slate-800"
                          >
                            <FileText className="w-3.5 h-3.5 text-primary shrink-0" />
                            <span className="truncate max-w-[200px]">{file.name}</span>
                          </span>
                        )
                      ))}
                    </div>
                  </div>
                )}

                {claim.canResubmit && canSubmit && typeof onOpenModal === 'function' && (
                  <div className="flex items-center justify-end pt-2 border-t border-black/5">
                    <Button type="button" variant="outline" size="sm" onClick={onOpenModal} className="text-xs">
                      File New Claim
                    </Button>
                  </div>
                )}
              </div>

              {timelineEvents.length > 0 && (
                <div className="space-y-0 ml-1 py-1 max-h-72 overflow-y-auto pr-1">
                  {timelineEvents.map((evt, idx) => {
                    const isLast = idx === timelineEvents.length - 1;
                    const dotColor = evt.isSystem
                      ? 'bg-slate-700 ring-2 ring-slate-200'
                      : 'bg-primary ring-2 ring-indigo-100';

                    return (
                      <div key={evt.id} className="flex items-start gap-3.5 text-xs group">
                        <div className="flex flex-col items-center self-stretch shrink-0 w-3.5">
                          <div className={`w-3 h-3 rounded-full shrink-0 mt-1 border-2 border-card shadow-xs ${dotColor}`} />
                          {!isLast && <div className="w-[2px] bg-border flex-1 my-0.5" />}
                        </div>

                        <div className={`flex-1 min-w-0 ${!isLast ? 'pb-4' : 'pb-1'}`}>
                          <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5 text-muted-foreground">
                            <div className="flex items-center gap-2 flex-wrap">
                              {evt.isSystem ? (
                                <Badge variant="outline" className="bg-slate-100 text-slate-800 border-slate-300 text-[11px] gap-1 py-0.5">
                                  <Bot className="w-3 h-3" />
                                  <span>{evt.actorName}</span>
                                </Badge>
                              ) : (
                                <Badge variant="secondary" className="text-[11px] gap-1 py-0.5 font-medium">
                                  <User className="w-3 h-3 text-primary" />
                                  <span>{evt.actorName}</span>
                                  <span className="text-muted-foreground">• {evt.actorRole}</span>
                                </Badge>
                              )}
                              <span className="text-[11px] uppercase font-semibold text-muted-foreground">{evt.label}</span>
                            </div>
                            <span className="text-xs text-muted-foreground">
                              {evt.timestamp ? formatDisplayDate(evt.timestamp) : '—'}
                            </span>
                          </div>

                          <div className={`p-3 rounded-xl border leading-relaxed break-words whitespace-pre-wrap ${
                            evt.isSystem
                              ? 'bg-slate-50/80 border-slate-200 text-slate-900'
                              : 'bg-muted/30 border-border text-foreground font-normal'
                          }`}>
                            <p className="text-xs leading-relaxed">{evt.text}</p>

                            {evt.afterStatus && (
                              <div className="mt-2 pt-2 border-t border-border/60 flex items-center gap-2 text-xs flex-wrap">
                                <Tag className="w-3 h-3 text-muted-foreground shrink-0" />
                                <span className="text-muted-foreground font-medium">Status:</span>
                                {evt.beforeStatus && (
                                  <>
                                    <span className="line-through text-muted-foreground/80 px-1.5 py-0.5 rounded bg-muted/50 border border-border/40">
                                      {evt.beforeStatus}
                                    </span>
                                    <ArrowRight className="w-3 h-3 text-muted-foreground" />
                                  </>
                                )}
                                <span className="font-bold text-primary px-1.5 py-0.5 rounded bg-primary/10 border border-primary/20">
                                  {evt.afterStatus}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {!loading && !claim && (canSubmit || eligible) && (
            <div className="bg-gradient-to-r from-blue-50/70 to-indigo-50/70 border border-blue-200/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-[#252578] text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                  <ReceiptText className="w-5 h-5 text-white" />
                </div>
                <div>
                  <p className="text-xs font-bold text-[#252578] uppercase tracking-wider">
                    Eligible for SERMS Reimbursement
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    Incurred out-of-pocket expenses (transportation, emergency parts, meals)? Request reimbursement via SERMS.
                  </p>
                </div>
              </div>

              {canSubmit && typeof onOpenModal === 'function' && (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={onOpenModal}
                  className="bg-[#252578] hover:bg-[#1e1e62] text-white shrink-0 gap-1.5 self-start sm:self-center font-bold text-xs h-9 px-3.5"
                >
                  <ReceiptText className="w-4 h-4" />
                  Request Reimbursement
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
