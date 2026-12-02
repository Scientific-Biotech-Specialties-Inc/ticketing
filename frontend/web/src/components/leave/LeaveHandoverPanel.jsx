import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Inbox, Loader2, Lock, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { FormModal } from '@/components/ui/form-modal';
import { useAuth } from '@/context/AuthContext';
import { getEligibleEmployees, getLeaveHandover, saveLeaveHandover } from '@/services/ticketService';

const OVERRIDE_MIN = 10;
const OVERRIDE_MAX = 500;

export const HANDOVER_ACTION_LABELS = {
  reassign: 'Reassign',
  queue: 'Return to department queue',
  keep: 'Keep with employee',
  drop_escalation: 'Drop from escalation',
};

const joinNames = (people) => (people || []).map((p) => p.name).filter(Boolean).join(', ');

/** One plain sentence for a saved handover decision. */
export function describeHandoverDecision(decision) {
  if (!decision) return 'No decision yet';
  const by = decision.actor ? ` by ${decision.actor}` : '';
  switch (decision.action) {
    case 'reassigned':
      return `Reassigned to ${joinNames(decision.to) || 'new assignees'}${by}`;
    case 'queued':
      return `Returned to the ${decision.department || 'department'} queue${by}`;
    case 'kept':
      return `Kept with the employee${by}`;
    case 'co_assignee_dropped':
      return `Removed; a co-assignee or the department carries on${by}`;
    case 'escalation_dropped':
      return `Dropped from the escalation${by}`;
    case 'returned_to_cs':
      return `Returned to Customer Service${by}`;
    default:
      return decision.action;
  }
}

function queueLabel(ticket) {
  const target = ticket.department_target;
  if (!target || target.routable) {
    return target?.name ? `Return to ${target.name} queue` : HANDOVER_ACTION_LABELS.queue;
  }
  return 'Return to department queue (goes to CS: no available manager)';
}

/**
 * The handover panel for one leave: the leaver's open tickets, and per ticket a choice of
 * Reassign, Return to department queue, Keep with employee, or Drop from escalation. Several rows
 * are saved at once; each row reports its own result. Read only outside the handover window.
 *
 * refreshKey: change it to refetch (the page bumps it when the window regains focus).
 */
export default function LeaveHandoverPanel({ leaveId, refreshKey = 0, onSaved }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState({}); // ticket_id -> { action, people: [{id, name}], overrideReason }
  const [results, setResults] = useState({}); // ticket_id -> { ok, message }
  const [saving, setSaving] = useState(false);
  const [pickerFor, setPickerFor] = useState(null);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await getLeaveHandover(leaveId);
      setData(res);
      setError('');
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load this employee\'s tickets.');
    } finally {
      setLoading(false);
    }
  }, [leaveId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (refreshKey > 0) load({ silent: true });
  }, [refreshKey, load]);

  const tickets = data?.tickets || [];
  const canAct = Boolean(data?.can_act);

  const setChoice = (ticketId, patch) => {
    setChoices((prev) => ({ ...prev, [ticketId]: { ...(prev[ticketId] || {}), ...patch } }));
    setResults((prev) => {
      const next = { ...prev };
      delete next[ticketId];
      return next;
    });
  };

  const clearChoice = (ticketId) => {
    setChoices((prev) => {
      const next = { ...prev };
      delete next[ticketId];
      return next;
    });
  };

  const pendingItems = useMemo(
    () => Object.entries(choices).filter(([, c]) => c?.action),
    [choices]
  );

  const save = async () => {
    const problems = {};
    const items = pendingItems.map(([ticketId, c]) => {
      const item = { ticket_id: Number(ticketId), action: c.action };
      if (c.action === 'reassign') {
        item.employee_ids = (c.people || []).map((p) => Number(p.id));
        if (item.employee_ids.length === 0) problems[ticketId] = 'Choose at least one person.';
        if (c.needsOverride) {
          const reason = String(c.overrideReason || '').trim();
          if (reason.length < OVERRIDE_MIN) problems[ticketId] = `Give an override reason of at least ${OVERRIDE_MIN} characters.`;
          item.override_reason = reason;
        }
      }
      return item;
    });

    if (Object.keys(problems).length > 0) {
      setResults(Object.fromEntries(Object.entries(problems).map(([id, message]) => [id, { ok: false, message }])));
      return;
    }

    setSaving(true);
    setError('');
    try {
      const res = await saveLeaveHandover(leaveId, items);
      const byTicket = {};
      (res?.results || []).forEach((r) => {
        byTicket[r.ticket_id] = { ok: Boolean(r.ok), message: r.message };
      });
      setResults(byTicket);
      setChoices((prev) => {
        const next = { ...prev };
        Object.entries(byTicket).forEach(([id, r]) => { if (r.ok) delete next[id]; });
        return next;
      });
      await load({ silent: true });
      if (onSaved) onSaved(res);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to save the handover.');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Loading tickets to hand over">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <p role="alert" className="flex items-center gap-2 text-xs font-semibold text-destructive">
        <AlertCircle className="h-4 w-4 shrink-0" /> {error}
      </p>
    );
  }

  const leaveStatus = data?.leave?.status;
  const readOnlyNote = 'Read only: the handover window for this leave has closed.';
  const stillWithEmployee = tickets.filter((t) => t.still_with_employee).length;

  return (
    <div className="space-y-4" data-testid={`leave-handover-panel-${leaveId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-dark">
          Ticket Handover
        </h3>
        {canAct && leaveStatus === 'pending' && stillWithEmployee > 0 && (
          <span className="text-[11px] font-medium text-amber-800" data-testid={`handover-required-${leaveId}`}>
            Reassign or return all {stillWithEmployee} {stillWithEmployee === 1 ? 'ticket' : 'tickets'} to the department queue before you approve this leave.
          </span>
        )}
        {canAct && leaveStatus === 'approved' && data?.remaining_count > 0 && (
          <span className="text-[11px] text-slate-muted">
            {data.remaining_count} {data.remaining_count === 1 ? 'ticket has' : 'tickets have'} no decision yet.
            Undecided tickets return to the department queue when the leave starts.
          </span>
        )}
      </div>

      {!canAct && (
        <p className="flex items-center gap-2 rounded-xl border border-border bg-page p-2 text-[11px] text-slate-muted">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" /> {readOnlyNote}
        </p>
      )}

      {error && (
        <p role="alert" className="flex items-center gap-2 text-xs font-semibold text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error}
        </p>
      )}

      {tickets.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-xs text-slate-muted">
          <Inbox className="h-4 w-4" aria-hidden="true" /> This employee has no open tickets.
        </div>
      ) : (
        <ul className="space-y-2">
          {tickets.map((t) => {
            const choice = choices[t.ticket_id] || {};
            const result = results[t.ticket_id];
            const allowed = t.allowed_actions || [];
            return (
              <li key={t.ticket_id} className="rounded-xl border border-border bg-card p-4 space-y-2" data-testid={`handover-row-${t.ticket_id}`}>
                <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-primary">{t.ticket_ref}</span>
                      {t.status && <Badge variant={getStatusBadgeVariant(t.status)} size="sm">{t.status}</Badge>}
                      {t.priority && <PriorityBadge priority={t.priority} color={t.priority_color} size="sm" />}
                      {t.sla_label && <Badge variant={getStatusBadgeVariant(t.sla_label)} size="sm">{t.sla_label}</Badge>}
                    </div>
                    <p className="text-xs font-semibold text-slate-dark line-clamp-1">{t.title}</p>
                    {(t.other_assignees || []).length > 0 && (
                      <p className="text-[11px] text-slate-muted">
                        Also on this ticket:{' '}
                        {t.other_assignees.map((o, i) => (
                          <span key={o.emp_id}>
                            {i > 0 && ', '}
                            {o.name}
                            {o.on_leave ? ' (on leave)' : !o.accepted ? ' (pending)' : ''}
                          </span>
                        ))}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-muted" data-testid={`handover-decision-${t.ticket_id}`}>
                      {describeHandoverDecision(t.decision)}
                    </p>
                  </div>

                  {allowed.length > 0 && (
                    <div className="flex shrink-0 flex-col gap-2 lg:w-72">
                      <label htmlFor={`handover-action-${t.ticket_id}`} className="sr-only">
                        Handover action for {t.ticket_ref}
                      </label>
                      <select
                        id={`handover-action-${t.ticket_id}`}
                        value={choice.action || ''}
                        disabled={saving}
                        onChange={(e) => {
                          const action = e.target.value;
                          if (!action) {
                            clearChoice(t.ticket_id);
                            return;
                          }
                          setChoice(t.ticket_id, { action });
                          if (action === 'reassign' && !(choice.people || []).length) setPickerFor(t);
                        }}
                        className="w-full rounded-xl border border-border bg-page px-2 py-2 text-xs text-slate-dark outline-none focus:bg-card focus:ring-2 focus:ring-accent"
                      >
                        <option value="">Choose an action</option>
                        {allowed.map((a) => (
                          <option key={a} value={a}>
                            {a === 'queue' ? queueLabel(t) : HANDOVER_ACTION_LABELS[a] || a}
                          </option>
                        ))}
                      </select>
                      {choice.action === 'reassign' && (
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-muted">
                          <span className="truncate">
                            {(choice.people || []).length ? joinNames(choice.people) : 'Nobody chosen yet'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setPickerFor(t)}
                            disabled={saving}
                            className="shrink-0 font-semibold text-primary underline cursor-pointer"
                          >
                            {(choice.people || []).length ? 'Change' : 'Choose people'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {result && (
                  <p
                    role={result.ok ? 'status' : 'alert'}
                    className={`flex items-center gap-2 text-[11px] font-medium ${result.ok ? 'text-emerald-700' : 'text-destructive'}`}
                  >
                    {result.ok ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <AlertCircle className="h-3 w-3 shrink-0" />}
                    {result.message}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canAct && tickets.some((t) => (t.allowed_actions || []).length > 0) && (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            onClick={save}
            disabled={saving || pendingItems.length === 0}
            className="gap-2 cursor-pointer"
            data-testid={`handover-save-${leaveId}`}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save Handover{pendingItems.length > 0 ? ` (${pendingItems.length})` : ''}
          </Button>
        </div>
      )}

      {pickerFor && (
        <ReassignPicker
          ticket={pickerFor}
          leaverId={data?.leave?.emp_id}
          scopeDepartment={data?.reassign_scope?.department || ''}
          initial={choices[pickerFor.ticket_id]}
          onClose={() => setPickerFor(null)}
          onDone={(people, needsOverride, overrideReason) => {
            setChoice(pickerFor.ticket_id, { action: 'reassign', people, needsOverride, overrideReason });
            setPickerFor(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * Pick one or more people for a Reassign. People outside the category track need an override
 * reason; people on leave cannot be picked. The server applies the actor's department or branch scope.
 */
/**
 * scopeDepartment: set for a team lead, who may only reassign to people of their own department.
 */
function ReassignPicker({ ticket, leaverId, scopeDepartment = '', initial, onClose, onDone }) {
  const { user } = useAuth();
  const selfId = Number(user?.emp_id ?? user?.id ?? 0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [people, setPeople] = useState([]);
  const [selected, setSelected] = useState(() => (initial?.people || []).map((p) => Number(p.id)));
  const [overrideReason, setOverrideReason] = useState(initial?.overrideReason || '');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await getEligibleEmployees({ ticket_ID: ticket.ticket_id });
        // Neither the employee going on leave nor the manager doing the handover is offered, and a
        // team lead only sees people of their own department.
        const deptKey = String(scopeDepartment).trim().toLowerCase();
        const pickable = (e) => {
          const id = Number(e.id ?? e.emp_id);
          const sameDept = deptKey === '' || String(e.department || '').trim().toLowerCase() === deptKey;
          return id !== Number(leaverId) && id !== selfId && sameDept;
        };
        const eligible = (res?.eligible_employees || []).filter(pickable).map((e) => ({ ...e, eligible: true }));
        const ineligible = (res?.ineligible_employees || []).filter(pickable).map((e) => ({ ...e, eligible: false }));
        if (!cancelled) setPeople([...eligible, ...ineligible]);
      } catch (err) {
        if (!cancelled) setLoadError(err?.response?.data?.message || 'Failed to load people who can take this ticket.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [ticket.ticket_id, leaverId, selfId, scopeDepartment]);

  const needsOverride = useMemo(
    () => selected.some((id) => people.find((p) => Number(p.id ?? p.emp_id) === id && !p.eligible)),
    [selected, people]
  );

  const toggle = (id) => {
    setError('');
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submit = () => {
    if (selected.length === 0) {
      setError('Pick at least one person.');
      return;
    }
    if (needsOverride && overrideReason.trim().length < OVERRIDE_MIN) {
      setError(`Someone you picked is outside the category track. Add an override reason of at least ${OVERRIDE_MIN} characters.`);
      return;
    }
    const chosen = selected.map((id) => {
      const p = people.find((x) => Number(x.id ?? x.emp_id) === id);
      return { id, name: p?.name || `Employee #${id}` };
    });
    onDone(chosen, needsOverride, needsOverride ? overrideReason.trim() : '');
  };

  return (
    <FormModal
      isOpen
      onClose={onClose}
      onSubmit={submit}
      title="Reassign Ticket"
      subtitle={`${ticket.ticket_ref}: ${ticket.title}`}
      icon={Users}
      confirmLabel="Use These People"
      maxWidth="max-w-xl"
    >
      <div className="space-y-4">
        <p className="text-xs text-slate-muted">
          {scopeDepartment ? `Only people in ${scopeDepartment} are listed. ` : ''}
          The new people get a pending assignment and the usual notice when you save the handover.
        </p>

        {loading && (
          <div className="space-y-2" aria-busy="true">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-xl" />)}
          </div>
        )}

        {!loading && loadError && (
          <p className="flex items-center gap-2 text-xs text-destructive"><AlertCircle className="h-4 w-4" /> {loadError}</p>
        )}

        {!loading && !loadError && people.length === 0 && (
          <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-slate-muted">
            Nobody can take this ticket right now. Return it to the department queue instead.
          </div>
        )}

        {!loading && !loadError && people.length > 0 && (
          <div className="max-h-72 space-y-2 overflow-auto rounded-xl border border-border bg-page p-2">
            {people.map((p) => {
              const id = Number(p.id ?? p.emp_id);
              const isSelected = selected.includes(id);
              const onLeave = Boolean(p.on_leave);
              return (
                <label
                  key={id}
                  className={`flex items-start justify-between gap-2 rounded-lg border px-4 py-2 transition-all ${
                    onLeave ? 'cursor-not-allowed opacity-60 border-transparent' : 'cursor-pointer'
                  } ${isSelected ? 'border-primary/30 bg-primary/5' : 'border-transparent hover:border-border hover:bg-card'}`}
                >
                  <span className="flex min-w-0 items-start gap-2">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={onLeave}
                      onChange={() => toggle(id)}
                      className="mt-1 h-4 w-4 rounded border-border text-primary focus:ring-accent"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-bold text-slate-dark">{p.name}</span>
                      <span className="block text-[11px] text-slate-muted">
                        {[p.department, p.technical_role || p.role || p.position_level].filter(Boolean).join(' · ') || 'Employee'}
                      </span>
                    </span>
                  </span>
                  {onLeave ? (
                    <Badge variant="outline" size="sm" className="shrink-0">On Leave</Badge>
                  ) : !p.eligible ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1 text-[10px] font-semibold text-amber-800">
                      <AlertTriangle className="h-3 w-3" /> Outside Track
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        )}

        {needsOverride && (
          <div>
            <label htmlFor="handover-override" className="mb-2 block text-xs font-medium text-slate-dark">
              Override reason <span className="text-destructive">*</span>
            </label>
            <textarea
              id="handover-override"
              value={overrideReason}
              maxLength={OVERRIDE_MAX}
              onChange={(e) => { setOverrideReason(e.target.value); setError(''); }}
              rows={2}
              placeholder="Why this person should take a ticket outside their category track"
              className="w-full resize-none rounded-xl border border-border bg-card px-4 py-2 text-sm text-slate-dark outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
        )}

        {error && (
          <p className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-2 text-xs font-semibold text-destructive" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          </p>
        )}
      </div>
    </FormModal>
  );
}
