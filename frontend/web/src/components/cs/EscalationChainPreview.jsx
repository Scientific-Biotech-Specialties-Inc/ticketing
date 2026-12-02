import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowDown, Mail, Shield, UserCog } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTooltip } from '@/components/ui/tooltip';
import { getEscalationPreview } from '@/services/ticketService';

/**
 * Loads who an escalation would reach, from the same rules the server uses when escalating.
 * employeeIds: preview these employees as the assignees; null uses the ticket's current assignees.
 */
export function useEscalationPreview(ticketId, employeeIds = null, enabled = true, { department = '' } = {}) {
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const hasEmployees = Array.isArray(employeeIds) && employeeIds.length > 0;
  const deptKey = hasEmployees ? '' : String(department || '').trim();
  const key = hasEmployees ? employeeIds.map(Number).sort((a, b) => a - b).join(',') : `assignees:${deptKey}`;

  useEffect(() => {
    if (!enabled || !ticketId) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      getEscalationPreview(ticketId, hasEmployees ? employeeIds : undefined, deptKey ? { department: deptKey } : undefined)
        .then((data) => { if (!cancelled) setPreview(data); })
        .catch((err) => {
          if (!cancelled) {
            setPreview(null);
            setError(err?.response?.data?.message || 'Could not load who this escalation reaches.');
          }
        })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId, key, enabled]);

  return { preview, loading, error };
}

/** The people the first escalation step notifies. */
export function firstStepRecipients(preview) {
  if (!preview) return [];
  if (preview.first_level === 'team_lead') {
    return (preview.departments || []).flatMap((d) => d.team_leads || []);
  }
  return preview.branch_admins || [];
}

function PersonRow({ person, label, selectable = false, selected = false, onToggle }) {
  if (selectable) {
    return (
      <label
        className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition-colors ${
          selected ? 'border-primary/40 bg-primary/5' : 'border-border bg-card hover:border-accent'
        }`}
      >
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggle?.(person)}
          aria-label={`Escalate to ${person.name}`}
          className="h-4 w-4 shrink-0 rounded border-border text-primary focus:ring-accent"
        />
        <PersonDetails person={person} label={label} />
      </label>
    );
  }

  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
      <PersonDetails person={person} label={label} />
    </div>
  );
}

function PersonDetails({ person, label }) {
  return (
    <>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#A7A7C8] text-xs font-bold text-white">
        {String(person.name || '?').charAt(0).toUpperCase()}
      </div>
      <div className="min-w-0">
        <p className="truncate text-xs font-bold text-slate-dark">{person.name}</p>
        <p className="flex items-center gap-1 truncate text-[11px] text-slate-muted">
          {label}
          {person.email && (
            <>
              <span aria-hidden="true">·</span>
              <Mail className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{person.email}</span>
            </>
          )}
        </p>
      </div>
    </>
  );
}

function StepHeading({ number, title, tip }) {
  return (
    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-dark">
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] text-white">{number}</span>
      {title}
      {tip && <InfoTooltip content={tip} />}
    </div>
  );
}

/**
 * The escalation chain for a ticket: CS -> team lead -> branch admin, or CS -> branch admin when the
 * departments involved have no team lead. With selectedIds and onToggleTeamLead, the team leads are
 * checkboxes so CS picks who receives the escalation.
 */
export default function EscalationChainPreview({ preview, loading, error, emptyMessage, selectedIds = null, onToggleTeamLead = null }) {
  const selectable = Array.isArray(selectedIds) && typeof onToggleTeamLead === 'function';
  if (loading && !preview) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading escalation recipients">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-14 w-full rounded-xl" />
        <Skeleton className="h-14 w-full rounded-xl" />
      </div>
    );
  }

  if (error) {
    return <p role="alert" className="text-xs font-semibold text-destructive">{error}</p>;
  }

  if (!preview) {
    return emptyMessage ? <p className="text-xs text-slate-muted">{emptyMessage}</p> : null;
  }

  const departments = preview.departments || [];
  const admins = preview.branch_admins || [];
  const viaTeamLead = preview.first_level === 'team_lead';

  return (
    <div className="flex flex-col gap-4" data-testid="escalation-chain-preview">
      {viaTeamLead ? (
        <div className="flex flex-col gap-2">
          <StepHeading
            number={1}
            title="Team Lead"
            tip="CS escalates to the team lead of each assigned employee's department. A department without a team lead is skipped."
          />
          {selectable && (
            <p className="text-[11px] text-slate-muted">Select who receives this escalation.</p>
          )}
          {departments.map((d) => (
            <div key={d.department} className="flex flex-col gap-2">
              <p className="flex items-center gap-1 text-[11px] font-semibold text-slate-muted">
                <Shield className="h-3 w-3" aria-hidden="true" />
                {d.department}
              </p>
              {(d.team_leads || []).length > 0 ? (
                d.team_leads.map((p) => (
                  <PersonRow
                    key={p.id}
                    person={p}
                    label={`${d.department} Team Lead`}
                    selectable={selectable}
                    selected={selectable && selectedIds.includes(Number(p.id))}
                    onToggle={onToggleTeamLead}
                  />
                ))
              ) : (
                <p className="flex items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-900">
                  <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  No team lead in {d.department}. Its escalations are not sent to anyone at this step.
                </p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-900">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          {admins.length === 0
            ? (preview.branch_admin_on_leave
              ? 'No available team lead, and the branch admin is on leave, so it cannot be escalated right now.'
              : 'No team lead and no branch admin for this ticket, so it cannot be escalated.')
            : departments.length > 0
              ? `No team lead in ${departments.map((d) => d.department).join(' or ')}, so the escalation goes straight to the branch admin.`
              : 'No assigned employees with a team lead, so the escalation goes straight to the branch admin.'}
        </p>
      )}

      <div className="flex flex-col gap-2">
        {viaTeamLead && (
          <div className="flex items-center gap-1 text-[11px] text-slate-muted">
            <ArrowDown className="h-3 w-3" aria-hidden="true" />
            If the team lead escalates further
          </div>
        )}
        <StepHeading
          number={viaTeamLead ? 2 : 1}
          title="Branch Admin"
          tip="The branch admin of the ticket's branch. A team lead can pass an escalated ticket on to them once."
        />
        {admins.length > 0 ? (
          admins.map((p) => <PersonRow key={p.id} person={p} label="Branch Admin" />)
        ) : (
          <p className="flex items-center gap-1 text-[11px] text-slate-muted">
            <UserCog className="h-3 w-3" aria-hidden="true" />
            {preview.branch_admin_on_leave
              ? 'Branch admin on leave. The escalation stays with the team lead until they return.'
              : 'No branch admin in this branch. The escalation stays with the team lead.'}
          </p>
        )}
      </div>
    </div>
  );
}
