import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, Edit3, Layers, Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { FormModal } from '@/components/ui/form-modal';
import { Skeleton } from '@/components/ui/skeleton';
import {
  BASE_STATE_LABELS,
  CUSTOM_STATUS_LIMIT,
  archiveCustomStatus,
  createCustomStatus,
  reorderCustomStatuses,
  updateCustomStatus,
} from '@/services/customStatusService';

const DEFAULT_COLOR = '#2E85D8';
const HEX = /^#[0-9A-Fa-f]{6}$/;

/**
 * The Workflow Statuses strip on the Transition Matrix tab: the system statuses (read only) and
 * the superadmin's custom statuses, with Add, Edit, reorder and archive.
 *
 * A custom status "works like" On Hold or In Progress, chosen once at creation. Its matrix rules
 * use a stable key, so renaming or recoloring never breaks them.
 */
export default function CustomStatusManager({
  systemStates = [],
  customStatuses = [],
  loaded = false,
  hasUnsavedMatrixChanges = false,
  onChanged,
  showError,
  showSuccess,
  showConfirm,
  closeConfirm,
}) {
  const [modal, setModal] = useState(null); // { mode: 'create' } | { mode: 'edit', status }
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const ordered = [...customStatuses].sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
  const atLimit = ordered.length >= CUSTOM_STATUS_LIMIT;

  const handleSave = async (form) => {
    setSaving(true);
    try {
      if (modal?.mode === 'edit') {
        await updateCustomStatus(modal.status.id, { name: form.name, color_code: form.color_code });
        await onChanged?.({});
        showSuccess?.('Status Updated', `"${form.name}" was saved. Tickets using it show the new name and color.`);
      } else {
        const res = await createCustomStatus(form);
        await onChanged?.({ transitions: res?.transitions });
        showSuccess?.(
          'Status Added',
          `"${form.name}" works like ${BASE_STATE_LABELS[form.base_state]}. It starts allowed from every status that can move into ${BASE_STATE_LABELS[form.base_state]}; adjust its column in the matrix.`
        );
      }
      setModal(null);
      return null;
    } catch (err) {
      const data = err?.response?.data;
      return data?.errors?.name?.[0] || data?.message || 'Could not save this status. Try again.';
    } finally {
      setSaving(false);
    }
  };

  const move = async (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= ordered.length) return;
    const ids = ordered.map((s) => s.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setBusyId(ordered[index].id);
    try {
      await reorderCustomStatuses(ids);
      await onChanged?.({});
    } catch (err) {
      showError?.('Reorder Failed', err?.response?.data?.message || 'Could not save the new order.');
    } finally {
      setBusyId(null);
    }
  };

  const confirmArchive = (status) => {
    const count = Number(status.open_ticket_count || 0);
    const base = BASE_STATE_LABELS[status.base_state];
    showConfirm?.(
      `Delete "${status.name}"?`,
      count > 0
        ? `${count} open ticket${count === 1 ? '' : 's'} using it will go back to plain ${base}. Its matrix rules are removed. Ticket history keeps the old name.`
        : `It disappears from the strip, pickers and matrix. Ticket history keeps the old name.`,
      async () => {
        closeConfirm?.();
        setBusyId(status.id);
        try {
          const res = await archiveCustomStatus(status.id);
          await onChanged?.({});
          showSuccess?.(
            'Status Deleted',
            res?.tickets_cleared
              ? `"${status.name}" was removed and ${res.tickets_cleared} ticket${res.tickets_cleared === 1 ? '' : 's'} went back to ${base}.`
              : `"${status.name}" was removed.`
          );
        } catch (err) {
          showError?.('Delete Failed', err?.response?.data?.message || 'Could not delete this status.');
        } finally {
          setBusyId(null);
        }
      },
      { confirmText: 'Delete Status', confirmClassName: 'bg-red-600 hover:bg-red-700' }
    );
  };

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm flex flex-col gap-4" data-testid="workflow-statuses-strip">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Layers size={18} className="text-primary" />
            <h3 className="text-base font-bold text-dark-slate">Workflow Statuses</h3>
          </div>
          <p className="text-xs text-muted-slate mt-1">
            System statuses are fixed. Add your own, like "Pending Parts", that work like On Hold or In Progress. Reports keep counting them as their base.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModal({ mode: 'create' })}
          disabled={!loaded || atLimit}
          title={atLimit ? `You can have up to ${CUSTOM_STATUS_LIMIT} custom statuses.` : undefined}
          className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer shrink-0"
        >
          <Plus size={14} />
          <span>Add Status</span>
        </button>
      </div>

      {hasUnsavedMatrixChanges && (
        <p className="text-xs text-muted-slate">You have unsaved matrix changes. Adding a status keeps them; remember to save.</p>
      )}

      <div className="flex flex-wrap gap-2">
        {systemStates.map((st) => (
          <span
            key={st.id}
            className="inline-flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1 text-xs font-semibold"
            style={{ backgroundColor: st.bgColor, color: st.textColor }}
          >
            <ShieldCheck size={12} />
            {st.name}
          </span>
        ))}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-eyebrow">
            Custom ({ordered.length} of {CUSTOM_STATUS_LIMIT})
          </span>
        </div>

        {!loaded ? (
          <div className="flex flex-col gap-2" data-testid="custom-status-skeleton">
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-full rounded-xl" />
          </div>
        ) : ordered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-gray-200 bg-page px-4 py-4 text-sm text-muted-slate">
            No custom statuses yet. Use Add Status to create one.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {ordered.map((status, index) => (
              <li
                key={status.id}
                className="flex flex-wrap items-center gap-4 rounded-xl border border-gray-200 px-4 py-2"
                data-testid={`custom-status-row-${status.id}`}
              >
                <span className="h-4 w-4 rounded-full shrink-0 border border-gray-200" style={{ backgroundColor: status.color_code }} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-semibold text-dark-slate truncate">{status.name}</span>
                  <span className="text-xs text-muted-slate">
                    Custom · Works like {BASE_STATE_LABELS[status.base_state]} · {Number(status.open_ticket_count || 0)} open ticket{Number(status.open_ticket_count || 0) === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {busyId === status.id && <Loader2 size={14} className="animate-spin text-muted-slate" />}
                  <button
                    type="button"
                    onClick={() => move(index, -1)}
                    disabled={index === 0 || busyId !== null}
                    aria-label={`Move ${status.name} up`}
                    className="rounded-lg p-2 text-muted-slate hover:bg-page hover:text-primary disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(index, 1)}
                    disabled={index === ordered.length - 1 || busyId !== null}
                    aria-label={`Move ${status.name} down`}
                    className="rounded-lg p-2 text-muted-slate hover:bg-page hover:text-primary disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal({ mode: 'edit', status })}
                    disabled={busyId !== null}
                    aria-label={`Edit ${status.name}`}
                    className="rounded-lg p-2 text-muted-slate hover:bg-page hover:text-primary disabled:opacity-40 cursor-pointer"
                  >
                    <Edit3 size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => confirmArchive(status)}
                    disabled={busyId !== null}
                    aria-label={`Delete ${status.name}`}
                    className="rounded-lg p-2 text-muted-slate hover:bg-red-50 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <CustomStatusFormModal
        isOpen={modal !== null}
        mode={modal?.mode || 'create'}
        status={modal?.status}
        saving={saving}
        onCancel={() => setModal(null)}
        onSave={handleSave}
      />
    </div>
  );
}

function CustomStatusFormModal({ isOpen, mode, status, saving, onCancel, onSave }) {
  const isEdit = mode === 'edit';
  const [name, setName] = useState('');
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [base, setBase] = useState('on_hold');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setName(status?.name || '');
    setColor(status?.color_code || DEFAULT_COLOR);
    setBase(status?.base_state || 'on_hold');
    setError('');
  }, [isOpen, status]);

  const submit = async () => {
    const trimmed = name.trim().replace(/\s+/g, ' ');
    if (trimmed.length < 1 || trimmed.length > 40) {
      setError('The name must be 1 to 40 characters.');
      return;
    }
    if (!HEX.test(color)) {
      setError('The color must be a hex value like #2E85D8.');
      return;
    }
    const payload = isEdit
      ? { name: trimmed, color_code: color.toUpperCase() }
      : { name: trimmed, color_code: color.toUpperCase(), base_state: base };
    const serverError = await onSave(payload);
    if (serverError) setError(serverError);
  };

  return (
    <FormModal
      isOpen={isOpen}
      onClose={onCancel}
      onSubmit={submit}
      title={isEdit ? 'Edit Custom Status' : 'Add Custom Status'}
      subtitle={isEdit ? 'Rename or recolor. Its matrix rules keep working.' : 'A status your team picks while a ticket is on hold or in progress.'}
      icon={Layers}
      confirmLabel={isEdit ? 'Save Changes' : 'Add Status'}
      loading={saving}
      maxWidth="max-w-lg"
    >
      <div className="flex flex-col gap-6 py-2">
        {error && (
          <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-2 text-xs text-red-700">
            <AlertCircle size={16} className="shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <label htmlFor="custom-status-name" className="text-sm font-semibold text-dark-slate">
            Name <span className="text-red-500">*</span>
          </label>
          <input
            id="custom-status-name"
            type="text"
            value={name}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            placeholder="e.g. Pending Parts"
            maxLength={40}
            autoFocus
            className="w-full rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm text-dark-slate outline-none focus:border-accent focus:ring-2 focus:ring-accent"
          />
          <span className="text-xs text-muted-slate">{name.trim().length} / 40</span>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="custom-status-color" className="text-sm font-semibold text-dark-slate">
            Color <span className="text-red-500">*</span>
          </label>
          <div className="flex items-center gap-2">
            <input
              id="custom-status-color"
              type="color"
              value={HEX.test(color) ? color : DEFAULT_COLOR}
              onChange={(e) => { setColor(e.target.value.toUpperCase()); setError(''); }}
              className="h-10 w-16 cursor-pointer rounded-lg border border-gray-200 bg-white"
              aria-label="Pick a color"
            />
            <input
              type="text"
              value={color}
              onChange={(e) => { setColor(e.target.value.trim()); setError(''); }}
              maxLength={7}
              aria-label="Color hex value"
              className="w-32 rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-mono text-dark-slate outline-none focus:border-accent focus:ring-2 focus:ring-accent"
            />
            <span
              className="inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold"
              style={HEX.test(color) ? { backgroundColor: `${color}1A`, color, borderColor: `${color}66` } : undefined}
            >
              {name.trim() || 'Preview'}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="custom-status-base" className="text-sm font-semibold text-dark-slate">
            Works like <span className="text-red-500">*</span>
          </label>
          <select
            id="custom-status-base"
            value={base}
            onChange={(e) => setBase(e.target.value)}
            disabled={isEdit}
            className="w-full rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm text-dark-slate outline-none focus:border-accent focus:ring-2 focus:ring-accent disabled:bg-page disabled:text-muted-slate"
          >
            <option value="on_hold">On Hold (SLA paused, needs a hold reason)</option>
            <option value="in_progress">In Progress (SLA keeps running)</option>
          </select>
          <span className="text-xs text-muted-slate">
            {isEdit
              ? 'The base cannot be changed after a status is created.'
              : 'The ticket engine, SLA timer and reports treat it exactly like this status. You cannot change it later.'}
          </span>
        </div>
      </div>
    </FormModal>
  );
}
