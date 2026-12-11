import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Inbox,
  ListChecks,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton, DataTablePagination } from '@/components/ui/data-table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { useToast } from '@/context/ToastContext';
import BranchContext from '@/context/BranchContext';
import {
  getTicketingDepartments,
  saveTicketingDepartments,
  getTicketingEmployees,
  setTicketingEmployee,
  bulkDesignateTicketingEmployees,
  updateDepartment,
} from '@/services/ticketService';

/**
 * Ticketing Access workspace.
 *
 * Section 1 (Allowed Departments): controls which departments Customer Service can assign or
 * route tickets to. Editable by superadmin only; branch admins view it read-only.
 * Section 2 (Ticketing Employees): controls which individual staff in allowed departments can
 * be assigned tickets. Branch admins are scoped to their own branch on the server.
 */

const PER_PAGE = 25;

const STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'designated', label: 'Ticketing Employee' },
  { value: 'requestor', label: 'Requestor' },
  { value: 'pending', label: 'Not Yet Designated' },
];

const STATUS_BADGE = {
  designated: { label: 'Ticketing Employee', variant: 'medium-success' },
  requestor: { label: 'Requestor', variant: 'medium-muted' },
  pending: { label: 'Not Yet Designated', variant: 'medium-warning' },
};

const SELECT_CLASS =
  'h-10 rounded-lg border border-slate-200 bg-surface px-4 text-sm text-dark-slate shadow-sm outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20';

const errorMessage = (err, fallback) => err?.response?.data?.message || fallback;

function getInitials(nameOrEmail) {
  const text = String(nameOrEmail || '').trim();
  if (!text) return '?';
  const parts = text.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return text.slice(0, 2).toUpperCase();
}

// ─── Blocking tickets modal ──────────────────────────────────────────────────

export function BlockingTicketsModal({ open, onClose, tickets = [], message }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-dark-slate">
            <AlertTriangle className="h-5 w-5 text-warning" aria-hidden="true" />
            Reassign Open Tickets First
          </DialogTitle>
          <DialogDescription className="text-muted-slate">
            {message || 'These tickets are still open. Reassign them, then try again. Nothing was changed.'}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
          <Table>
            <TableHeader>
              <TableRow className="bg-page">
                <TableHead className="text-th-header">Ticket</TableHead>
                <TableHead className="text-th-header">Title</TableHead>
                <TableHead className="text-th-header">Assignee</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tickets.map((t) => (
                <TableRow key={`${t.ticket_ID}-${t.assignee_id}`}>
                  <TableCell className="font-semibold text-dark-slate">{t.ticket_number || `#${t.ticket_ID}`}</TableCell>
                  <TableCell className="text-muted-slate">{t.title || 'Untitled'}</TableCell>
                  <TableCell className="text-muted-slate">
                    {t.assignee_name}
                    {t.department ? <span className="block text-xs">{t.department}</span> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Newly enabled departments: add everyone or pick people ──────────────────

/**
 * Shown after a save that switched departments on. Lets the superadmin either designate every
 * active, not-yet-designated person at once, or jump to the employee list filtered to that
 * department's Not Yet Designated people.
 */
export function NewDepartmentsModal({ open, departments = [], onClose, onPick, onAddedAll }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [added, setAdded] = useState({});

  useEffect(() => {
    if (open) setAdded({});
  }, [open]);

  const handleAddAll = async (d) => {
    setBusy(d.department_name);
    try {
      const res = await bulkDesignateTicketingEmployees(d.department_name);
      const count = res?.designated_count ?? 0;
      const nextAdded = { ...added, [d.department_name]: count };
      setAdded(nextAdded);
      toast.success(`${count} people in ${d.department_name} are now ticketing employees.`, 'Saved');
      const remaining = departments.filter((x) => nextAdded[x.department_name] === undefined).length;
      onAddedAll(d.department_name, remaining);
    } catch (err) {
      toast.error(errorMessage(err, `Could not add everyone in ${d.department_name}.`));
    } finally {
      setBusy(null);
    }
  };

  const single = departments.length === 1;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-dark-slate">
            <UserPlus className="h-5 w-5 text-primary" aria-hidden="true" />
            {single ? `Who in ${departments[0].department_name} Handles Tickets?` : 'Who in These Departments Handles Tickets?'}
          </DialogTitle>
          <DialogDescription className="text-muted-slate">
            Turning a department on does not give anyone tickets yet. Add everyone in it now, or pick only the people who should work tickets.
          </DialogDescription>
        </DialogHeader>

        <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto">
          {departments.map((d) => {
            const waiting = Math.max(0, (d.active_staff_count || 0) - (d.designated_count || 0));
            const doneCount = added[d.department_name];
            return (
              <li
                key={d.department_name}
                className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-page px-4 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-dark-slate">{d.department_name}</p>
                  <p className="text-xs text-muted-slate">
                    {doneCount !== undefined
                      ? `${doneCount} added as ticketing employees`
                      : waiting > 0
                        ? `${waiting} active staff not yet designated`
                        : 'No active staff waiting to be designated'}
                  </p>
                </div>
                {doneCount !== undefined ? (
                  <Badge variant="medium-success">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Added
                  </Badge>
                ) : (
                  <div className="flex gap-2">
                    <Button variant="outline" disabled={waiting === 0 || busy !== null} onClick={() => onPick(d.department_name)}>
                      <ListChecks className="h-4 w-4" aria-hidden="true" />
                      Pick People
                    </Button>
                    <Button
                      disabled={waiting === 0 || (busy !== null && busy !== d.department_name)}
                      loading={busy === d.department_name}
                      onClick={() => handleAddAll(d)}
                    >
                      <UserPlus className="h-4 w-4" aria-hidden="true" />
                      Add Everyone
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy !== null}>
            {Object.keys(added).length === departments.length ? 'Done' : 'Decide Later'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Confirm switching departments off ───────────────────────────────────────

const sameName = (typed, name) => typed.trim().toLowerCase() === String(name).trim().toLowerCase();

/**
 * Switching a department off removes ticketing employee status from everyone in it.
 * The superadmin must type each department name to confirm so a stray click cannot do it.
 */
export function DisableDepartmentsModal({ open, departments = [], saving, onCancel, onConfirm }) {
  const [typed, setTyped] = useState({});

  useEffect(() => {
    if (open) setTyped({});
  }, [open]);

  const allTyped = departments.length > 0 && departments.every((d) => sameName(typed[d.department_name] || '', d.department_name));
  const affected = departments.reduce((sum, d) => sum + (d.designated_count || 0), 0);
  const single = departments.length === 1;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onCancel()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-dark-slate">
            <AlertTriangle className="h-5 w-5 text-destructive" aria-hidden="true" />
            {single ? `Turn Off ${departments[0].department_name}?` : `Turn Off ${departments.length} Departments?`}
          </DialogTitle>
          <DialogDescription className="text-muted-slate">
            {affected > 0
              ? `${affected} ${affected === 1 ? 'person loses' : 'people lose'} ticketing employee status and can no longer be assigned tickets. They can still raise and follow their own tickets.`
              : 'Nobody in here is a ticketing employee right now, but new staff will no longer be able to be designated.'}
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-slate-200 bg-page px-4 py-2 text-sm text-muted-slate">
          No tickets are deleted. If anyone here still holds an open ticket, nothing is saved and you will see the tickets to reassign first.
          Turning the department back on later does not restore who was designated.
        </div>

        <ul className="flex max-h-72 flex-col gap-4 overflow-y-auto">
          {departments.map((d) => {
            const id = `ta-confirm-${d.department_name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
            return (
              <li key={d.department_name} className="flex flex-col gap-2">
                <label htmlFor={id} className="text-sm text-dark-slate">
                  Type <span className="font-semibold">{d.department_name}</span> to confirm
                  <span className="block text-xs text-muted-slate">{d.designated_count || 0} designated · {d.active_staff_count || 0} active staff</span>
                </label>
                <Input
                  id={id}
                  autoComplete="off"
                  spellCheck={false}
                  value={typed[d.department_name] || ''}
                  disabled={saving}
                  onChange={(e) => setTyped((prev) => ({ ...prev, [d.department_name]: e.target.value }))}
                />
              </li>
            );
          })}
        </ul>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>
          <Button variant="destructive" disabled={!allTyped} loading={saving} onClick={onConfirm}>
            {single ? 'Turn Off Department' : 'Turn Off Departments'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Section 1: Allowed Departments ──────────────────────────────────────────

const DEPARTMENT_CODE_PATTERN = /^[A-Z0-9_-]{2,16}$/;
const CODE_RULE_MESSAGE = 'Code must be 2 to 16 characters: letters, digits, hyphens, or underscores.';

/** Ready, Needs attention or Off, from the (draft) switch and the team lead count. */
export function departmentStatus(enabled, department) {
  if (!enabled) return 'off';
  return (department.manager_count || 0) > 0 ? 'ready' : 'attention';
}

function DepartmentStatus({ status }) {
  if (status === 'ready') {
    return (
      <Badge variant="medium-success" className="inline-flex items-center gap-1">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        Ready
      </Badge>
    );
  }
  if (status === 'attention') {
    return (
      <Badge variant="medium-warning" className="inline-flex items-center gap-1">
        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
        No Team Lead
      </Badge>
    );
  }
  return <Badge variant="medium-muted">Off</Badge>;
}

function DepartmentsSection({
  canEdit,
  departments,
  loading,
  selectedDepartment,
  onViewStaff,
  onSaved,
  onBlocked,
  onCodeSaved,
}) {
  const toast = useToast();
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState([]);
  const [editingName, setEditingName] = useState(null);
  const [editCode, setEditCode] = useState('');
  const [savingCode, setSavingCode] = useState(false);
  const [codeError, setCodeError] = useState('');
  const [otherSearch, setOtherSearch] = useState('');
  const [showOthersReadOnly, setShowOthersReadOnly] = useState(false);

  const startEditCode = (d) => {
    setEditingName(d.department_name);
    setEditCode(String(d.code || '').toUpperCase());
    setCodeError('');
  };

  const handleSaveCode = async (d) => {
    const code = editCode.trim().toUpperCase();
    setCodeError('');
    if (!DEPARTMENT_CODE_PATTERN.test(code)) {
      setCodeError(CODE_RULE_MESSAGE);
      return;
    }
    const owner = departments.find((o) => o.department_id && o.department_id !== d.department_id && String(o.code || '').toUpperCase() === code);
    if (owner) {
      setCodeError(`Code ${code} is already used by ${owner.department_name}.`);
      return;
    }
    setSavingCode(true);
    try {
      await updateDepartment(d.department_id, { code });
      setEditingName(null);
      toast.success(`${d.department_name} code saved.`, 'Saved');
      onCodeSaved();
    } catch (err) {
      setCodeError(errorMessage(err, 'Could not save the code.'));
    } finally {
      setSavingCode(false);
    }
  };

  useEffect(() => {
    setDraft(Object.fromEntries(departments.map((d) => [d.department_name, d.is_enabled])));
  }, [departments]);

  // Group by saved state so toggling a switch does not move a row away mid-interaction.
  const { enabledRows, disabledRows } = useMemo(() => {
    const enabled = [];
    const disabled = [];
    for (const d of departments) {
      if (d.is_enabled) enabled.push(d);
      else disabled.push(d);
    }
    return { enabledRows: enabled, disabledRows: disabled };
  }, [departments]);

  const filteredDisabledRows = useMemo(() => {
    const q = otherSearch.trim().toLowerCase();
    if (!q) return disabledRows;
    return disabledRows.filter((d) => d.department_name.toLowerCase().includes(q));
  }, [disabledRows, otherSearch]);

  const dirty = departments.some((d) => draft[d.department_name] !== undefined && draft[d.department_name] !== d.is_enabled);

  // Switching any department off requires typed confirmation first.
  const requestSave = () => {
    const turningOff = departments.filter((d) => d.is_enabled && !draft[d.department_name]);
    if (turningOff.length > 0) {
      setConfirmDisable(turningOff);
      return;
    }
    handleSave();
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload = departments.map((d) => ({ department_name: d.department_name, is_enabled: Boolean(draft[d.department_name]) }));
      const newlyEnabled = departments.filter((d) => !d.is_enabled && draft[d.department_name]).map((d) => d.department_name);
      const saved = await saveTicketingDepartments(payload);
      toast.success('Ticketing departments saved.', 'Saved');
      onSaved(saved, newlyEnabled);
    } catch (err) {
      if (err?.response?.status === 409) {
        onBlocked(err.response.data);
      } else {
        toast.error(errorMessage(err, 'Could not save the departments. Try again.'));
      }
    } finally {
      setSaving(false);
      setConfirmDisable([]);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-surface p-6 shadow-sm" aria-labelledby="ta-departments-title">
      <DisableDepartmentsModal
        open={confirmDisable.length > 0}
        departments={confirmDisable}
        saving={saving}
        onCancel={() => setConfirmDisable([])}
        onConfirm={handleSave}
      />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="ta-departments-title" className="flex items-center gap-2 text-base font-semibold text-dark-slate">
              <Building2 className="h-5 w-5 text-primary" aria-hidden="true" />
              Allowed Departments
            </h3>
            {canEdit && dirty && (
              <Badge variant="medium-warning">Unsaved Changes</Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-slate">
            {canEdit
              ? 'Turn on the departments Customer Service can assign tickets to. Staff in off departments can still submit their own tickets.'
              : 'Departments Customer Service can assign tickets to. Only a superadmin can change this list.'}
          </p>
        </div>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              disabled={!dirty || saving}
              onClick={() => setDraft(Object.fromEntries(departments.map((d) => [d.department_name, d.is_enabled])))}
            >
              Discard
            </Button>
            <Button onClick={requestSave} disabled={!dirty} loading={saving}>
              Save Changes
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      ) : departments.length === 0 ? (
        <p className="text-sm text-muted-slate">No departments found yet. They appear once staff sync from the auth module.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {/* Allowed (enabled) departments table */}
          {enabledRows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 bg-page px-4 py-6 text-center text-sm text-muted-slate">
              No departments are allowed yet. Turn on a department below so Customer Service can assign tickets to its staff.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <Table>
                <TableHeader>
                  <TableRow className="bg-page">
                    <TableHead className="text-th-header">Department</TableHead>
                    <TableHead className="text-th-header">Ticketing Staff</TableHead>
                    <TableHead className="text-th-header">CS Routing</TableHead>
                    <TableHead className="text-right text-th-header">Access</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {enabledRows.map((d) => {
                    const on = Boolean(draft[d.department_name]);
                    const isEditing = editingName === d.department_name;
                    const status = departmentStatus(on, d);
                    const isSelected = selectedDepartment === d.department_name;
                    const leads = d.manager_count || 0;
                    return (
                      <TableRow
                        key={d.department_name}
                        data-testid={`department-row-${d.department_name}`}
                        className={!on ? 'bg-red-50/40' : isSelected ? 'bg-brand-bg/50' : undefined}
                      >
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-dark-slate">{d.department_name}</span>
                            {isEditing ? (
                              <span className="inline-flex items-center gap-1">
                                <Input
                                  aria-label={`${d.department_name} code`}
                                  value={editCode}
                                  maxLength={16}
                                  disabled={savingCode}
                                  onChange={(e) => setEditCode(e.target.value.toUpperCase())}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSaveCode(d);
                                    if (e.key === 'Escape') setEditingName(null);
                                  }}
                                  className="h-7 w-20 font-mono text-xs"
                                />
                                <button type="button" onClick={() => handleSaveCode(d)} disabled={savingCode} aria-label="Save code" className="rounded p-1 hover:bg-page">
                                  {savingCode ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5 text-success" />}
                                </button>
                                <button type="button" onClick={() => setEditingName(null)} disabled={savingCode} aria-label="Cancel" className="rounded p-1 hover:bg-page">
                                  <X className="h-3.5 w-3.5 text-muted-slate" />
                                </button>
                              </span>
                            ) : d.code ? (
                              <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-page px-2 py-0.5 font-mono text-xs text-dark-slate">
                                {d.code}
                                {canEdit && d.department_id && (
                                  <button
                                    type="button"
                                    onClick={() => startEditCode(d)}
                                    aria-label={`Edit ${d.department_name} code`}
                                    className="rounded p-0.5 text-muted-slate hover:text-dark-slate"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                )}
                              </span>
                            ) : null}
                          </div>
                          {status === 'attention' && (
                            <p className="mt-1 text-xs text-amber-800">
                              No team lead — CS can assign staff individually, but cannot route to the whole department.
                            </p>
                          )}
                          {!on && (
                            <p className="mt-1 text-xs font-medium text-destructive">
                              Will turn off when you save changes
                            </p>
                          )}
                        </TableCell>
                        <TableCell>
                          <p className="text-sm font-medium text-dark-slate">
                            {d.designated_count} of {d.active_staff_count} assigned
                          </p>
                          <p className="text-xs text-muted-slate">
                            {leads > 0 ? `${leads} team ${leads === 1 ? 'lead' : 'leads'}` : 'No team lead'}
                          </p>
                        </TableCell>
                        <TableCell>
                          <DepartmentStatus status={status} />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-4">
                            {d.active_staff_count > 0 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => onViewStaff(d.department_name)}
                                className="text-xs font-semibold text-primary hover:text-primary-hover"
                              >
                                View staff
                                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                            )}
                            {canEdit ? (
                              <Switch
                                checked={on}
                                label={`Allow ${d.department_name} to handle tickets`}
                                onCheckedChange={(next) => setDraft((prev) => ({ ...prev, [d.department_name]: next }))}
                              />
                            ) : (
                              <Badge variant={on ? 'medium-success' : 'medium-muted'}>{on ? 'Allowed' : 'Off'}</Badge>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {codeError && (
            <p role="alert" className="text-xs font-semibold text-destructive">{codeError}</p>
          )}

          {/* Other (disabled) departments */}
          {disabledRows.length > 0 && (
            canEdit ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h4 className="text-sm font-semibold text-dark-slate">
                      Other Departments ({disabledRows.length})
                    </h4>
                    <p className="text-xs text-muted-slate">
                      Off for ticket assignment — staff here can only submit and track their own tickets.
                    </p>
                  </div>
                  {disabledRows.length > 6 && (
                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-slate" aria-hidden="true" />
                      <Input
                        aria-label="Filter other departments"
                        placeholder="Filter departments..."
                        className="h-9 pl-9 text-xs"
                        value={otherSearch}
                        onChange={(e) => setOtherSearch(e.target.value)}
                      />
                    </div>
                  )}
                </div>

                {filteredDisabledRows.length === 0 ? (
                  <p className="text-xs text-muted-slate">No departments match &ldquo;{otherSearch.trim()}&rdquo;.</p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredDisabledRows.map((d) => {
                      const on = Boolean(draft[d.department_name]);
                      return (
                        <div
                          key={d.department_name}
                          data-testid={`department-row-${d.department_name}`}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-4 py-2 transition-colors ${
                            on ? 'border-primary/40 bg-brand-bg' : 'border-slate-200 bg-page'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-dark-slate">{d.department_name}</p>
                            <p className={`text-xs ${on ? 'font-medium text-primary' : 'text-muted-slate'}`}>
                              {on ? 'Will allow when saved' : `${d.active_staff_count} active staff`}
                            </p>
                          </div>
                          <Switch
                            checked={on}
                            label={`Allow ${d.department_name} to handle tickets`}
                            onCheckedChange={(next) => setDraft((prev) => ({ ...prev, [d.department_name]: next }))}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => setShowOthersReadOnly((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-slate hover:text-dark-slate cursor-pointer"
                >
                  {showOthersReadOnly ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  {showOthersReadOnly ? 'Hide' : 'Show'} {disabledRows.length} other {disabledRows.length === 1 ? 'department' : 'departments'} (requestors only)
                </button>
                {showOthersReadOnly && (
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {disabledRows.map((d) => (
                      <div
                        key={d.department_name}
                        data-testid={`department-row-${d.department_name}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-page px-4 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-dark-slate">{d.department_name}</p>
                          <p className="text-xs text-muted-slate">{d.active_staff_count} active staff</p>
                        </div>
                        <Badge variant="medium-muted">Off</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}

// ─── Section 2: Ticketing Employees ──────────────────────────────────────────

function EmployeesSection({
  isSuperAdmin,
  enabledDepartmentObjects,
  refreshKey,
  focusRequest,
  externalDepartment,
  onDepartmentSelect,
  onChanged,
  onBlocked,
  onPendingCount,
}) {
  const toast = useToast();
  const branchCtx = useContext(BranchContext);
  const branches = (branchCtx?.branches || []).filter((b) => b && b.id !== null && b.id !== undefined);
  const sectionRef = useRef(null);

  const [filters, setFilters] = useState({ department: '', branchId: '', status: '', search: '' });
  const [searchInput, setSearchInput] = useState('');

  const enabledDepartments = useMemo(
    () => enabledDepartmentObjects.map((d) => d.department_name),
    [enabledDepartmentObjects]
  );

  // Sync department filter when the user clicks "View staff" on a department row above.
  useEffect(() => {
    if (!externalDepartment) return undefined;
    setFilters((f) => ({ ...f, department: externalDepartment.name, status: '' }));
    setPage(1);
    const t = setTimeout(() => {
      sectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }, 100);
    return () => clearTimeout(t);
  }, [externalDepartment]);

  // From the new departments modal: "Pick People" shows that department's Not Yet Designated staff,
  // "Add Everyone" shows who was just designated, then slides down to this section.
  useEffect(() => {
    if (!focusRequest) return undefined;
    setSearchInput('');
    setFilters({ department: focusRequest.department, branchId: '', status: focusRequest.status || 'pending', search: '' });
    onDepartmentSelect?.(focusRequest.department);
    setPage(1);
    const t = setTimeout(() => {
      sectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }, 350);
    return () => clearTimeout(t);
  }, [focusRequest, onDepartmentSelect]);

  const [page, setPage] = useState(1);
  const [result, setResult] = useState({ data: [], total: 0, last_page: 1, pending_count: 0 });
  const [loading, setLoading] = useState(true);
  const [busyRow, setBusyRow] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [pendingToggle, setPendingToggle] = useState(null);
  const [confirmBulkOpen, setConfirmBulkOpen] = useState(false);

  // Debounce name or email search.
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((f) => (f.search === searchInput.trim() ? f : { ...f, search: searchInput.trim() }));
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const data = await getTicketingEmployees({ ...filters, page, perPage: PER_PAGE });
      setResult({
        data: data?.data || [],
        total: data?.total || 0,
        last_page: data?.last_page || 1,
        pending_count: data?.pending_count || 0,
      });
      onPendingCount(data?.pending_count || 0);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not load ticketing employees.'));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [filters, page, onPendingCount, toast]);

  const prevRefreshKeyRef = useRef(refreshKey);
  const prevLoadRef = useRef(load);

  useEffect(() => {
    const onlyRefreshChanged = prevLoadRef.current === load && prevRefreshKeyRef.current !== refreshKey;
    prevLoadRef.current = load;
    prevRefreshKeyRef.current = refreshKey;
    load({ silent: onlyRefreshChanged });
  }, [load, refreshKey]);

  const updateFilter = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }));
    if (key === 'department') onDepartmentSelect?.(value);
    setPage(1);
  };

  const hasActiveFilters = Boolean(filters.department || filters.branchId || filters.status || searchInput.trim());

  const resetFilters = () => {
    setSearchInput('');
    setFilters({ department: '', branchId: '', status: '', search: '' });
    onDepartmentSelect?.('');
    setPage(1);
  };

  const handleToggle = async (row, next) => {
    setBusyRow(row.emp_id);
    try {
      const updated = await setTicketingEmployee(row.emp_id, next);
      // Update the row in place so toggling an employee off keeps them visible in the department tab as Requestor without flashing a loading skeleton.
      setResult((prev) => ({
        ...prev,
        data: prev.data.map((item) =>
          item.emp_id === row.emp_id
            ? {
                ...item,
                ...(updated || {}),
                is_ticketing_employee: updated?.is_ticketing_employee ?? next,
                designation_status:
                  updated?.designation_status ?? (next ? 'designated' : 'requestor'),
              }
            : item
        ),
      }));
      toast.success(next ? `${row.name} is now a ticketing employee.` : `${row.name} is now a requestor.`, 'Saved');
      onChanged();
    } catch (err) {
      if (err?.response?.status === 409) {
        onBlocked(err.response.data);
      } else {
        toast.error(errorMessage(err, 'Could not update this person.'));
      }
    } finally {
      setBusyRow(null);
    }
  };

  const handleBulk = async () => {
    if (!filters.department) return;
    setBulkBusy(true);
    try {
      const res = await bulkDesignateTicketingEmployees(filters.department);
      toast.success(`${res?.designated_count ?? 0} people in ${filters.department} are now ticketing employees.`, 'Saved');
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not add everyone in this department.'));
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <section ref={sectionRef} className="scroll-mt-6 rounded-xl border border-slate-200 bg-surface p-6 shadow-sm" aria-labelledby="ta-employees-title">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="ta-employees-title" className="flex items-center gap-2 text-base font-semibold text-dark-slate">
              <Users className="h-5 w-5 text-primary" aria-hidden="true" />
              Ticketing Employees
            </h3>
            {result.pending_count > 0 && (
              <button
                type="button"
                onClick={() => updateFilter('status', 'pending')}
                className="cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Badge variant="medium-warning">{result.pending_count} Not Yet Designated</Badge>
              </button>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-slate">
            Turn on the staff members Customer Service can assign tickets to. Everyone else can still raise and follow their own tickets.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => setConfirmBulkOpen(true)}
          disabled={!filters.department}
          loading={bulkBusy}
          title={filters.department ? undefined : 'Pick a department first'}
        >
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          {filters.department ? `Add Everyone in ${filters.department}` : 'Add Everyone in This Department'}
        </Button>
      </div>

      {/* Quick department pills */}
      {enabledDepartmentObjects.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Filter by allowed department">
          <button
            type="button"
            onClick={() => updateFilter('department', '')}
            className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
              filters.department === ''
                ? 'border-primary bg-primary text-white'
                : 'border-slate-200 bg-page text-dark-slate hover:bg-slate-100'
            }`}
          >
            All Allowed
          </button>
          {enabledDepartmentObjects.map((d) => {
            const active = filters.department === d.department_name;
            return (
              <button
                key={d.department_name}
                type="button"
                onClick={() => updateFilter('department', active ? '' : d.department_name)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'border-primary bg-primary text-white'
                    : 'border-slate-200 bg-page text-dark-slate hover:bg-slate-100'
                }`}
              >
                <span>{d.department_name}</span>
                <span className={`text-[11px] ${active ? 'text-white/80' : 'text-muted-slate'}`}>
                  {d.designated_count}/{d.active_staff_count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-slate" aria-hidden="true" />
          <Input
            aria-label="Search by name or email"
            placeholder="Search name or email"
            className="pl-10"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <select aria-label="Department" className={SELECT_CLASS} value={filters.department} onChange={(e) => updateFilter('department', e.target.value)}>
          <option value="">All Allowed Departments</option>
          {enabledDepartments.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        {isSuperAdmin ? (
          <select aria-label="Branch" className={SELECT_CLASS} value={filters.branchId} onChange={(e) => updateFilter('branchId', e.target.value)}>
            <option value="">All Branches</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        ) : (
          <div className="flex h-10 items-center rounded-lg border border-slate-200 bg-page px-4 text-sm text-muted-slate">
            Your branch only
          </div>
        )}
        <div className="flex gap-2">
          <select aria-label="Status" className={`${SELECT_CLASS} flex-1 min-w-0`} value={filters.status} onChange={(e) => updateFilter('status', e.target.value)}>
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          {hasActiveFilters && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={resetFilters}
              aria-label="Reset filters"
              title="Reset filters"
              className="h-10 gap-1.5 text-xs text-muted-foreground hover:text-destructive shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <Table>
          <TableHeader>
            <TableRow className="bg-page">
              <TableHead className="text-th-header">Employee</TableHead>
              <TableHead className="text-th-header">Department</TableHead>
              <TableHead className="text-th-header">Branch</TableHead>
              <TableHead className="text-th-header">Ticketing Role</TableHead>
              <TableHead className="text-th-header">Status</TableHead>
              <TableHead className="text-right text-th-header">Can Be Assigned</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <DataTableSkeleton columns={6} rows={5} />
            ) : result.data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center">
                  <Inbox className="mx-auto mb-2 h-8 w-8 text-th-header" aria-hidden="true" />
                  <p className="text-sm text-muted-slate">
                    {enabledDepartments.length === 0
                      ? 'No department is allowed to work tickets yet. Turn one on above first.'
                      : 'No staff match these filters.'}
                  </p>
                </TableCell>
              </TableRow>
            ) : (
              result.data.map((row) => {
                const badge = STATUS_BADGE[row.designation_status] || STATUS_BADGE.pending;
                return (
                  <TableRow key={row.emp_id}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-avatar-circle/30 text-xs font-semibold text-primary">
                          {getInitials(row.name || row.email)}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-dark-slate">{row.name || row.email}</p>
                          <p className="truncate text-xs text-muted-slate">{row.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-slate">{row.department || 'None'}</TableCell>
                    <TableCell className="text-muted-slate">{row.branch || 'None'}</TableCell>
                    <TableCell className="text-muted-slate">{row.ticketing_role}</TableCell>
                    <TableCell>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Switch
                        checked={row.is_ticketing_employee}
                        disabled={busyRow === row.emp_id}
                        label={`${row.name || row.email} is a ticketing employee`}
                        onCheckedChange={(next) => setPendingToggle({ row, next })}
                      />
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <DataTablePagination
        currentPage={page}
        totalPages={result.last_page}
        totalItems={result.total}
        pageSize={PER_PAGE}
        onPageChange={setPage}
      />

      <ConfirmationModal
        isOpen={Boolean(pendingToggle)}
        onClose={() => { if (!busyRow) setPendingToggle(null); }}
        onConfirm={async () => {
          if (!pendingToggle) return;
          const { row, next } = pendingToggle;
          await handleToggle(row, next);
          setPendingToggle(null);
        }}
        loading={Boolean(pendingToggle && busyRow === pendingToggle.row?.emp_id)}
        variant={pendingToggle?.next ? 'primary' : 'warning'}
        title={pendingToggle?.next ? 'Designate Ticketing Employee?' : 'Remove Ticketing Employee Status?'}
        description={
          pendingToggle?.next
            ? `Grant ticketing employee status to ${pendingToggle.row?.name || pendingToggle.row?.email}? They will be eligible to be assigned tickets.`
            : `Remove ticketing employee status from ${pendingToggle?.row?.name || pendingToggle?.row?.email}? They will no longer be eligible for new ticket assignments.`
        }
        confirmLabel={pendingToggle?.next ? 'Designate' : 'Remove Status'}
      />

      <ConfirmationModal
        isOpen={confirmBulkOpen}
        onClose={() => { if (!bulkBusy) setConfirmBulkOpen(false); }}
        onConfirm={async () => {
          await handleBulk();
          setConfirmBulkOpen(false);
        }}
        loading={bulkBusy}
        variant="primary"
        title={`Add Everyone in ${filters.department}?`}
        description={`Designate all active staff in ${filters.department} as ticketing employees? They will become eligible to receive ticket assignments.`}
        confirmLabel="Designate All"
      />
    </section>
  );
}

// ─── Panel ───────────────────────────────────────────────────────────────────

export default function TicketingAccessPanel({ isSuperAdmin = false, onPendingCountChange }) {
  const toast = useToast();
  const [departments, setDepartments] = useState([]);
  const [deptLoading, setDeptLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [blocked, setBlocked] = useState(null);
  const [newDepartments, setNewDepartments] = useState([]);
  const [focusRequest, setFocusRequest] = useState(null);
  const [externalDeptFilter, setExternalDeptFilter] = useState(null);
  const [selectedDepartment, setSelectedDepartment] = useState('');

  const setPendingCount = useCallback((count) => {
    onPendingCountChange?.(count);
  }, [onPendingCountChange]);

  const loadDepartments = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setDeptLoading(true);
    try {
      setDepartments(await getTicketingDepartments());
    } catch (err) {
      toast.error(errorMessage(err, 'Could not load ticketing departments.'));
    } finally {
      if (!silent) setDeptLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadDepartments();
  }, [loadDepartments]);

  const enabledDepartmentObjects = useMemo(
    () => departments.filter((d) => d.is_enabled),
    [departments]
  );

  const handleChanged = useCallback(() => {
    setRefreshKey((k) => k + 1);
    loadDepartments({ silent: true });
  }, [loadDepartments]);

  const handleViewStaff = useCallback((departmentName) => {
    setSelectedDepartment(departmentName);
    setExternalDeptFilter({ name: departmentName, nonce: Date.now() });
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <DepartmentsSection
        canEdit={isSuperAdmin}
        departments={departments}
        loading={deptLoading}
        selectedDepartment={selectedDepartment}
        onViewStaff={handleViewStaff}
        onSaved={(saved, newlyEnabled = []) => {
          setDepartments(saved);
          setRefreshKey((k) => k + 1);
          const names = new Set(newlyEnabled);
          const fresh = (saved || []).filter((d) => names.has(d.department_name) && d.is_enabled);
          if (fresh.length > 0) setNewDepartments(fresh);
        }}
        onBlocked={setBlocked}
        onCodeSaved={loadDepartments}
      />

      <EmployeesSection
        isSuperAdmin={isSuperAdmin}
        enabledDepartmentObjects={enabledDepartmentObjects}
        refreshKey={refreshKey}
        focusRequest={focusRequest}
        externalDepartment={externalDeptFilter}
        onDepartmentSelect={setSelectedDepartment}
        onChanged={handleChanged}
        onBlocked={setBlocked}
        onPendingCount={setPendingCount}
      />

      <p className="flex items-center gap-2 text-xs text-muted-slate">
        <ShieldCheck className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
        Superadmin and admin accounts always have full access and are not listed here.
      </p>

      <BlockingTicketsModal
        open={Boolean(blocked)}
        onClose={() => setBlocked(null)}
        tickets={blocked?.blocking_tickets || []}
        message={blocked?.message}
      />

      <NewDepartmentsModal
        open={newDepartments.length > 0}
        departments={newDepartments}
        onClose={() => setNewDepartments([])}
        onAddedAll={(department, remaining) => {
          handleChanged();
          if (remaining === 0) {
            setNewDepartments([]);
            setSelectedDepartment(department);
            setFocusRequest({ department, status: 'designated', nonce: Date.now() });
          }
        }}
        onPick={(department) => {
          setNewDepartments([]);
          setSelectedDepartment(department);
          setFocusRequest({ department, status: 'pending', nonce: Date.now() });
        }}
      />
    </div>
  );
}
