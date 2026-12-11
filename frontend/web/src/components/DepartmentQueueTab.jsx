import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, ArrowUpCircle, CheckCircle2, ChevronDown, RefreshCw, Undo2, UserCheck, Users } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTableEmptyState } from '@/components/ui/data-table';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { FormModal } from '@/components/ui/form-modal';
import CustomerTicketDetailModal from '@/components/CustomerTicketDetailModal';
import SlaStatusBadge from '@/components/sla/SlaStatusBadge';
import { useAuth } from '@/context/AuthContext';
import { formatDisplayDate } from '@/utils/dateUtils';
import {
  CS_TICKET_REFRESH_EVENT,
  claimDepartmentTicket,
  delegateDepartmentTicket,
  departmentRoutingErrorMessage,
  getDepartmentQueue,
  getEligibleEmployees,
  returnDepartmentTicket,
} from '@/services/ticketService';

const RETURN_REASON_MIN = 10;
const RETURN_REASON_MAX = 500;
const QUEUE_REFRESH_MS = 60 * 1000;

/**
 * Spec 0051 (AC-6): loads the signed in manager's Department queue. `available` is false when
 * the caller is not a department manager (the API answers 403), so pages can stay unchanged.
 */
export function useDepartmentQueue() {
  const [state, setState] = useState({ loading: true, available: false, error: '', tickets: [], department: null });

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setState((prev) => ({ ...prev, loading: true }));
    try {
      const data = await getDepartmentQueue({ perPage: 100 });
      setState({
        loading: false,
        available: true,
        error: '',
        tickets: Array.isArray(data?.tickets) ? data.tickets : [],
        department: data?.department || null,
      });
    } catch (err) {
      if (err?.response?.status === 403 || err?.response?.status === 401) {
        setState({ loading: false, available: false, error: '', tickets: [], department: null });
      } else {
        setState((prev) => ({ ...prev, loading: false, error: departmentRoutingErrorMessage(err, 'Failed to load the Department queue.') }));
      }
    }
  }, []);

  useEffect(() => {
    load();
    const refresh = () => load({ silent: true });
    window.addEventListener(CS_TICKET_REFRESH_EVENT, refresh);
    window.addEventListener('notifications:updated', refresh);
    const timer = window.setInterval(refresh, QUEUE_REFRESH_MS);
    return () => {
      window.removeEventListener(CS_TICKET_REFRESH_EVENT, refresh);
      window.removeEventListener('notifications:updated', refresh);
      window.clearInterval(timer);
    };
  }, [load]);

  return { ...state, reload: load };
}

/**
 * Wraps a manager ticket page. Department managers get an "All Tickets | Department Queue" switch;
 * everyone else sees the page exactly as before.
 */
/**
 * True for a GET /manager/tickets row that waits on this team lead without having been routed
 * to the department: escalated to them, or assigned to them and not yet accepted. Tickets they
 * already accepted are excluded (My Tickets lists them), and so are routed tickets, which the
 * queue already lists on its own.
 */
export function belongsInTeamLeadQueue(ticket) {
  if (!ticket || ticket.routed_to_department) return false;
  // Already accepted by this team lead (taken over, or worked and then escalated on): it is
  // theirs to work and lives in My Tickets, so it must not show in the queue as well.
  if (ticket.assigned_to_me && !ticket.can_accept) return false;
  // Passed up to the branch admin: it no longer waits on the team lead.
  if (ticket.escalated_to_branch_admin) return false;
  const escalatedToMe = Boolean(ticket.is_escalated) && Boolean(ticket.escalated_to_me);
  return escalatedToMe || Boolean(ticket.can_accept);
}

/**
 * actionTickets: tickets the host page wants in the queue besides the routed ones (for example
 * escalated to, or assigned to, the team lead). They are rendered with the host's own actions via
 * renderActionTicketActions(ticket), and onOpenActionTicket(ticket) opens the host's detail view.
 */
export function DepartmentQueueSwitch({
  children,
  allLabel = 'All Tickets',
  extraTabs = [],
  view: controlledView,
  defaultView = 'all',
  onViewChange,
  onClaimed,
  actionTickets = [],
  renderActionTicketActions,
  onOpenActionTicket,
}) {
  const queue = useDepartmentQueue();
  const extraQueueTickets = useMemo(() => {
    const routedIds = new Set(queue.tickets.map((t) => Number(t.ticket_id)));
    return actionTickets.filter((t) => !routedIds.has(Number(t.ticket_ID)));
  }, [actionTickets, queue.tickets]);
  const [localView, setLocalView] = useState(defaultView);
  const view = controlledView ?? localView;
  const setView = (next) => {
    setLocalView(next);
    if (onViewChange) onViewChange(next);
  };

  // Pages may add their own views (e.g. "My Tickets"); those show even without a Department queue.
  if (!queue.available && !(queue.loading && view === 'department') && extraTabs.length === 0) {
    return children;
  }

  const showDepartmentTab = queue.available || (queue.loading && view === 'department');
  const departmentTab = showDepartmentTab
    ? [{ key: 'department', label: 'Department Queue', count: queue.loading ? null : queue.tickets.length + extraQueueTickets.length }]
    : [];

  const tabs = [
    { key: 'all', label: allLabel },
    ...departmentTab,
    ...extraTabs.map(({ key, label, icon, count }) => ({ key, label, icon, count })),
  ];
  const extra = extraTabs.find((tab) => tab.key === view);
  const activeView = tabs.some((tab) => tab.key === view) ? view : 'all';

  return (
    <div className="space-y-4">
      {/* Same tab strip as the CS Incoming page: text tabs with a count pill. */}
      <div role="tablist" aria-label="Ticket views" className="flex border-b border-border gap-2 overflow-x-auto scrollbar-none">
        {tabs.map((tab) => {
          const isActive = activeView === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setView(tab.key)}
              data-testid={`queue-view-${tab.key}`}
              className={`pb-3 px-4 text-sm font-semibold border-b-2 transition-all flex items-center gap-2 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                isActive ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                  isActive ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                }`}>
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {activeView === 'department' ? (
        <DepartmentQueuePanel
          queue={queue}
          onClaimed={onClaimed}
          extraTickets={extraQueueTickets}
          renderExtraActions={renderActionTicketActions}
          onOpenExtra={onOpenActionTicket}
        />
      ) : extra ? extra.content : children}
    </div>
  );
}

/**
 * Spec 0051 (AC-6 to AC-10): tickets routed to the manager's department, with Accept,
 * Assign members, and Return to CS. The first manager to act wins; a late action shows a notice.
 */
/**
 * onClaimed(ticket, message), when given, takes over after a successful Accept (the host page
 * typically switches to its "My Tickets" view and shows the message there).
 */
export function DepartmentQueuePanel({ queue, onClaimed, extraTickets = [], renderExtraActions, onOpenExtra }) {
  const [claimTicket, setClaimTicket] = useState(null);
  const [delegateTicket, setDelegateTicket] = useState(null);
  const [returnTicket, setReturnTicket] = useState(null);
  const [detailTicket, setDetailTicket] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null); // { tone: 'success' | 'error', text }

  const finish = (text, tone = 'success') => {
    setNotice({ tone, text });
    queue.reload({ silent: true });
  };

  const handleClaim = async () => {
    if (!claimTicket) return;
    setBusy(true);
    try {
      await claimDepartmentTicket(claimTicket.ticket_id);
      const claimed = claimTicket;
      const message = claimed.on_hold
        ? `You took ${claimed.ticket_number}. It stays On Hold and resumes In Progress with you.`
        : `You took ${claimed.ticket_number}. It is now in progress under your name.`;
      setClaimTicket(null);
      if (onClaimed) {
        queue.reload({ silent: true });
        onClaimed(claimed, message);
        return;
      }
      finish(message);
    } catch (err) {
      setClaimTicket(null);
      finish(departmentRoutingErrorMessage(err, 'Failed to accept the ticket.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="department-queue">
      {/* The tab already names the view, so only Refresh sits above the table. */}
      <div className="flex items-center justify-end gap-4">
        <Button variant="outline" size="sm" onClick={() => queue.reload()} disabled={queue.loading} className="h-10 text-xs gap-2 shrink-0 cursor-pointer">
          <RefreshCw className={`w-4 h-4 ${queue.loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </Button>
      </div>

      {notice && (
        <div
          role="status"
          className={`p-4 rounded-xl border text-sm flex items-start gap-2 ${
            notice.tone === 'error' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {notice.tone === 'error' ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-semibold underline cursor-pointer">Dismiss</button>
        </div>
      )}

      {queue.error && !queue.loading && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 flex items-center gap-2" role="alert">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="flex-1">{queue.error}</span>
          <Button variant="outline" size="sm" onClick={() => queue.reload()} className="text-xs border-red-300 text-red-800 hover:bg-red-100">Retry</Button>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card shadow-xs overflow-x-auto">
        <Table className="min-w-[960px] w-full">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[140px]">Ticket ID</TableHead>
              <TableHead className="min-w-[200px]">Subject</TableHead>
              <TableHead className="w-[100px]">Priority</TableHead>
              <TableHead className="w-[160px]">SLA Compliance</TableHead>
              <TableHead className="min-w-[180px]">Routed By</TableHead>
              <TableHead className="w-[160px] text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {queue.loading ? (
              <DataTableSkeleton columns={6} rows={4} />
            ) : queue.tickets.length === 0 && extraTickets.length === 0 ? (
              <DataTableEmptyState
                colSpan={6}
                title="Your Department queue is empty"
                description="Tickets CS routes to your department show up here until a manager acts on them."
              />
            ) : (
              queue.tickets.map((t) => (
                <TableRow
                  key={t.ticket_id}
                  data-testid={`department-queue-row-${t.ticket_id}`}
                  onClick={() => setDetailTicket(t)}
                  className="cursor-pointer hover:bg-muted/50 transition-colors duration-150"
                >
                  <TableCell className="font-semibold text-primary whitespace-nowrap">{t.ticket_number}</TableCell>
                  <TableCell>
                    <p className="font-medium text-foreground truncate max-w-[18rem]" title={t.title}>{t.title}</p>
                    {/* Every ticket here belongs to the team lead's department, so the category is left out. */}
                    {t.on_hold && (
                      <p className="flex items-center gap-2">
                        <Badge variant="outline" data-testid={`department-queue-on-hold-${t.ticket_id}`}>On Hold</Badge>
                      </p>
                    )}
                    {t.note && <p className="text-xs text-muted-foreground italic line-clamp-2">Note: {t.note}</p>}
                  </TableCell>
                  <TableCell>
                    {t.priority ? <PriorityBadge priority={t.priority} color={t.priority_color} /> : <span className="text-muted-foreground">None</span>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={getStatusBadgeVariant(t.sla_label)}>{t.sla_label}</Badge>
                  </TableCell>
                  <TableCell>
                    <p className="text-foreground">{t.routed_by}</p>
                    <p className="text-xs text-muted-foreground">{t.routed_at ? formatDisplayDate(t.routed_at) : ''}</p>
                  </TableCell>
                  <TableCell className="text-right">
                    {/* One button keeps the row short; the ticket modal it opens offers Assign Members,
                        and Accept, Escalate and Return under More actions. */}
                    <Button
                      size="sm"
                      onClick={(e) => { e.stopPropagation(); setNotice(null); setDetailTicket(t); }}
                      className="text-xs h-8 px-3 cursor-pointer"
                      data-testid={`department-queue-assign-${t.ticket_id}`}
                    >
                      <Users className="w-4 h-4 mr-1" /> Assign
                    </Button>
                  </TableCell>
                </TableRow>
              )).concat(extraTickets.map((t) => {
                const escalated = Boolean(t.is_escalated);
                return (
                  <TableRow
                    key={`extra-${t.ticket_ID}`}
                    data-testid={`department-queue-row-${t.ticket_ID}`}
                    onClick={() => onOpenExtra?.(t)}
                    className="cursor-pointer hover:bg-muted/50 transition-colors duration-150"
                  >
                    <TableCell className="font-semibold text-primary whitespace-nowrap">
                      {t.id || `TKT-${String(t.ticket_ID).padStart(4, '0')}`}
                    </TableCell>
                    <TableCell>
                      <p className="font-medium text-foreground truncate max-w-[18rem]" title={t.title}>{t.title}</p>
                      <p className="flex items-center gap-2">
                        <Badge variant={escalated ? 'destructive' : 'outline'} data-testid={`department-queue-kind-${t.ticket_ID}`}>
                          {escalated ? 'Escalated' : 'Assigned to You'}
                        </Badge>
                      </p>
                      {escalated && t.escalation_reason && (
                        <p className="text-xs text-muted-foreground italic line-clamp-2">Reason: {t.escalation_reason}</p>
                      )}
                    </TableCell>
                    <TableCell>
                      {t.priority ? <PriorityBadge priority={t.priority} color={t.priority_color} /> : <span className="text-muted-foreground">None</span>}
                    </TableCell>
                    <TableCell>
                      <SlaStatusBadge ticket={t} dueDate={t.dueDate} />
                    </TableCell>
                    <TableCell>
                      <p className="text-foreground">{escalated ? 'Escalated to you' : 'Assigned to you'}</p>
                    </TableCell>
                    <TableCell className="text-right">
                      {renderExtraActions ? renderExtraActions(t) : null}
                    </TableCell>
                  </TableRow>
                );
              }))
            )}
          </TableBody>
        </Table>
      </div>

      <ConfirmationModal
        isOpen={Boolean(claimTicket)}
        onClose={() => !busy && setClaimTicket(null)}
        onConfirm={handleClaim}
        title="Accept this ticket?"
        description={claimTicket
          ? (claimTicket.on_hold
            ? `${claimTicket.ticket_number} is On Hold. You become its owner and it stays On Hold; when it resumes it goes In Progress with you. It leaves the other managers' queues.`
            : `${claimTicket.ticket_number} moves to In Progress under your name, and it leaves the other managers' queues.`)
          : ''}
        confirmLabel="Accept Ticket"
        variant="primary"
        loading={busy}
      />

      {delegateTicket && (
        <DelegateDialog
          ticket={delegateTicket}
          departmentName={queue.department?.name || ''}
          onClose={() => setDelegateTicket(null)}
          onDone={(text, tone) => { setDelegateTicket(null); finish(text, tone); }}
        />
      )}

      {returnTicket && (
        <ReturnDialog
          ticket={returnTicket}
          onClose={() => setReturnTicket(null)}
          onDone={(text, tone) => { setReturnTicket(null); finish(text, tone); }}
        />
      )}

      {detailTicket && (
        <CustomerTicketDetailModal
          ticket={{
            ...detailTicket,
            ticket_ID: detailTicket.ticket_id,
            id: detailTicket.ticket_number,
            status: detailTicket.on_hold ? 'On Hold' : 'Pending Assignment',
          }}
          isOpen
          onClose={() => setDetailTicket(null)}
          hideMessageButton
          assignLabel="Assign Members"
          onAssign={() => {
            const t = detailTicket;
            setDetailTicket(null);
            setNotice(null);
            setDelegateTicket(t);
          }}
          // Less frequent actions share one menu, as in the CS Incoming modal. A routed ticket that
          // nobody has accepted cannot go to the branch admin yet (the server allows it only on a
          // ticket escalated to the team lead or In Progress with them), so Escalate shows why.
          extraActions={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 px-3.5 text-xs font-semibold gap-1.5 cursor-pointer"
                  data-testid="department-queue-more-actions"
                >
                  <span>More actions</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="min-w-[220px]">
                <DropdownMenuItem
                  onSelect={() => {
                    const t = detailTicket;
                    setDetailTicket(null);
                    setNotice(null);
                    setClaimTicket(t);
                  }}
                  data-testid="department-queue-action-accept"
                >
                  <UserCheck className="w-4 h-4 mr-2" />
                  Accept
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled
                  title="Accept the ticket first. Only a ticket In Progress with you can be escalated to the branch admin."
                  data-testid="department-queue-action-escalate"
                >
                  <ArrowUpCircle className="w-4 h-4 mr-2" />
                  Escalate to Branch Admin
                </DropdownMenuItem>
                {/* An On Hold ticket cannot go back to CS: its SLA is paused. */}
                {!detailTicket.on_hold && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      destructive
                      onSelect={() => {
                        const t = detailTicket;
                        setDetailTicket(null);
                        setNotice(null);
                        setReturnTicket(t);
                      }}
                      data-testid="department-queue-action-return"
                    >
                      <Undo2 className="w-4 h-4 mr-2" />
                      Return to CS
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
      )}
    </div>
  );
}

/**
 * AC-8: pick one or more active people of the manager's own department. People outside the
 * category track can be picked only with an override reason.
 */
function DelegateDialog({ ticket, departmentName, onClose, onDone }) {
  const { user } = useAuth();
  const selfId = Number(user?.emp_id ?? user?.id ?? 0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [people, setPeople] = useState([]);
  const [selected, setSelected] = useState([]);
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await getEligibleEmployees({ ticket_ID: ticket.ticket_id, category: ticket.category });
        const sameDept = (e) => String(e.department || '').trim().toLowerCase() === departmentName.trim().toLowerCase();
        const notSelf = (e) => Number(e.id ?? e.emp_id) !== selfId;
        const eligible = (data?.eligible_employees || []).filter(sameDept).filter(notSelf).map((e) => ({ ...e, eligible: true }));
        const ineligible = (data?.ineligible_employees || []).filter(sameDept).filter(notSelf).map((e) => ({ ...e, eligible: false }));
        if (!cancelled) setPeople([...eligible, ...ineligible]);
      } catch (err) {
        if (!cancelled) setLoadError(departmentRoutingErrorMessage(err, 'Failed to load your team.'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [ticket.ticket_id, ticket.category, departmentName, selfId]);

  const needsOverride = useMemo(
    () => selected.some((id) => people.find((p) => Number(p.id) === id && !p.eligible)),
    [selected, people]
  );

  const toggle = (id) => {
    setError('');
    if (people.some((p) => Number(p.id) === id && p.on_leave)) {
      setError('This person is on leave and cannot be given the ticket.');
      return;
    }
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submit = async () => {
    if (selected.length === 0) {
      setError('Pick at least one person.');
      return;
    }
    if (needsOverride && !overrideReason.trim()) {
      setError('Someone you picked is outside the category track. Add an override reason.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await delegateDepartmentTicket({
        ticketId: ticket.ticket_id,
        employeeIds: selected,
        overrideReason: needsOverride ? overrideReason.trim() : undefined,
      });
      onDone(`${ticket.ticket_number} was assigned to your team. They will see it as a pending assignment.`);
    } catch (err) {
      const code = err?.response?.data?.code;
      if (code === 'DEPARTMENT_ALREADY_CLAIMED' || err?.response?.status === 403) {
        onDone(departmentRoutingErrorMessage(err), 'error');
        return;
      }
      setError(departmentRoutingErrorMessage(err, 'Failed to assign the ticket.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      isOpen
      onClose={onClose}
      onSubmit={submit}
      title="Assign Members"
      subtitle={`${ticket.ticket_number}: ${ticket.title}`}
      icon={Users}
      confirmLabel="Assign Members"
      loading={saving}
      maxWidth="max-w-xl"
    >
      <div className="space-y-4">
        <p className="text-xs text-slate-muted">Only active people in {departmentName || 'your department'} are listed.</p>

        {loading && (
          <div className="space-y-2" aria-busy="true">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-xl" />)}
          </div>
        )}

        {!loading && loadError && (
          <p className="text-xs text-destructive flex items-center gap-2"><AlertCircle className="w-4 h-4" /> {loadError}</p>
        )}

        {!loading && !loadError && people.length === 0 && (
          <div className="p-6 border border-dashed border-border rounded-xl text-center text-xs text-slate-muted">
            Nobody else in your department can take this ticket right now. Accept it yourself or return it to CS.
          </div>
        )}

        {!loading && !loadError && people.length > 0 && (
          <div className="max-h-72 overflow-auto bg-page border border-border rounded-xl p-2 space-y-2">
            {people.map((p) => {
              const id = Number(p.id);
              const isSelected = selected.includes(id);
              // Someone on approved leave can never be given the ticket, override or not.
              const onLeave = Boolean(p.on_leave);
              return (
                <label
                  key={id}
                  data-testid={`delegate-person-${id}`}
                  className={`flex items-start justify-between gap-2 px-4 py-2 rounded-lg border transition-all ${
                    onLeave ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                  } ${
                    isSelected ? 'bg-primary/5 border-primary/30' : 'border-transparent hover:bg-card hover:border-border'
                  }`}
                >
                  <span className="flex items-start gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={onLeave}
                      onChange={() => toggle(id)}
                      className="mt-1 w-4 h-4 rounded border-border text-primary focus:ring-accent"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-bold text-slate-dark">{p.name}</span>
                      <span className="block text-[11px] text-slate-muted">
                        {p.technical_role || p.role || p.position_level || 'Employee'}
                      </span>
                    </span>
                  </span>
                  {onLeave ? (
                    <Badge variant="outline" size="sm" className="shrink-0">On Leave</Badge>
                  ) : !p.eligible && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-1 shrink-0">
                      <AlertTriangle className="w-3 h-3" /> Outside Track
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        )}

        {needsOverride && (
          <div>
            <label htmlFor="delegate-override" className="block text-xs font-medium text-slate-dark mb-2">
              Override reason <span className="text-destructive">*</span>
            </label>
            <textarea
              id="delegate-override"
              value={overrideReason}
              maxLength={RETURN_REASON_MAX}
              onChange={(e) => { setOverrideReason(e.target.value); setError(''); }}
              rows={2}
              placeholder="Why this person should take a ticket outside their category track"
              className="w-full px-4 py-2 text-sm bg-card border border-border rounded-xl text-slate-dark focus:ring-2 focus:ring-accent outline-none resize-none"
            />
          </div>
        )}

        {error && (
          <p className="text-xs font-semibold text-destructive flex items-center gap-2 bg-destructive/10 p-2 rounded-lg border border-destructive/20" role="alert">
            <AlertCircle className="w-4 h-4 shrink-0" /> {error}
          </p>
        )}
      </div>
    </FormModal>
  );
}

/**
 * AC-9: send the ticket back to CS with a reason of 10 to 500 characters.
 */
function ReturnDialog({ ticket, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const length = reason.trim().length;

  const submit = async () => {
    if (length < RETURN_REASON_MIN) {
      setError(`Give a reason of at least ${RETURN_REASON_MIN} characters.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await returnDepartmentTicket({ ticketId: ticket.ticket_id, reason: reason.trim() });
      onDone(`${ticket.ticket_number} went back to CS with your reason.`);
    } catch (err) {
      const code = err?.response?.data?.code;
      if (code === 'DEPARTMENT_ALREADY_CLAIMED' || err?.response?.status === 403) {
        onDone(departmentRoutingErrorMessage(err), 'error');
        return;
      }
      setError(departmentRoutingErrorMessage(err, 'Failed to return the ticket.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      isOpen
      onClose={onClose}
      onSubmit={submit}
      title="Return to CS"
      subtitle={`${ticket.ticket_number}: ${ticket.title}`}
      icon={Undo2}
      confirmLabel="Return to CS"
      loading={saving}
      maxWidth="max-w-lg"
      tone="destructive"
    >
      <div className="space-y-2">
        <label htmlFor="department-return-reason" className="block text-xs font-medium text-slate-dark">
          Reason <span className="text-destructive">*</span>
        </label>
        <textarea
          id="department-return-reason"
          value={reason}
          maxLength={RETURN_REASON_MAX}
          onChange={(e) => { setReason(e.target.value); setError(''); }}
          rows={4}
          placeholder="Tell CS why your department should not take this ticket"
          className="w-full px-4 py-2 text-sm bg-card border border-border rounded-xl text-slate-dark focus:ring-2 focus:ring-accent outline-none resize-none"
        />
        <p className={`text-[11px] text-right ${length > 0 && length < RETURN_REASON_MIN ? 'text-destructive' : 'text-slate-muted'}`}>
          {length}/{RETURN_REASON_MAX} (at least {RETURN_REASON_MIN})
        </p>
        {error && (
          <p className="text-xs font-semibold text-destructive flex items-center gap-2" role="alert">
            <AlertCircle className="w-4 h-4 shrink-0" /> {error}
          </p>
        )}
      </div>
    </FormModal>
  );
}

export default DepartmentQueueSwitch;
