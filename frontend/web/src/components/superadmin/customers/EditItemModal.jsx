import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, AlertTriangle, Lock } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { FormModal } from '@/components/ui/form-modal';
import { useToast } from '@/context/ToastContext';
import { updateItem } from '@/services/superadminCustomerService';
import ContractFields, { contractFieldErrors, CONTRACT_ERROR_FIELDS } from './ContractFields';

const TYPE_LABEL = { service: 'Service', software: 'Software' };

function formFromItem(item) {
  return {
    itemName: item?.item_name || '',
    brand: item?.brand || '',
    serialNumber: item?.serial_number || '',
    branchId: item?.branch_id || '',
    contractCode: item?.contract_code || '',
    contractStartDate: item?.contract_start_date || '',
    contractEndDate: item?.contract_end_date || '',
  };
}

/**
 * Edit one hand made item (source manual): name, brand, serial (equipment without tickets only),
 * SBSI branch, and its manual contract. Type and the registering account are read only.
 *
 * Works with rows from both the All Items list and the hospital Equipment tab; the registering
 * email is `email` on the first and `registered_by_email` on the second.
 */
export default function EditItemModal({ item, isOpen, onClose, onSaved, branches = [] }) {
  const toast = useToast();
  const formRef = useRef(null);
  const [form, setForm] = useState(() => formFromItem(item));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setForm(formFromItem(item));
      setErrors({});
    }
  }, [isOpen, item]);

  const isSoftware = item?.type === 'software';
  const ticketCount = Number(item?.ticket_count || 0);
  const serialLocked = ticketCount > 0;
  const sharedCount = Number(item?.contract_shared_count || 0);
  const original = useMemo(() => formFromItem(item), [item]);
  const datesChanged = form.contractStartDate !== original.contractStartDate || form.contractEndDate !== original.contractEndDate;
  const showSharedWarning = !!item?.contract_id && sharedCount > 0 && datesChanged && !!form.contractStartDate && !!form.contractEndDate;

  const branchOptions = useMemo(() => {
    const active = (branches || [])
      .filter((b) => b && b.is_active !== false && b.is_active !== 0)
      .map((b) => ({ slug: String(b.slug || b.id), name: b.name }));
    if (item?.branch_id && !active.some((b) => b.slug === item.branch_id)) {
      active.unshift({ slug: item.branch_id, name: item.branch_name || item.branch_id });
    }
    return active;
  }, [branches, item]);

  const update = (patch) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setErrors((prev) => {
      const next = { ...prev };
      Object.keys(patch).forEach((k) => delete next[k]);
      return next;
    });
  };

  const validate = () => {
    const next = {};
    if (!form.itemName.trim()) next.itemName = isSoftware ? 'Software Name is required.' : 'Equipment Name is required.';
    if (!isSoftware && !form.serialNumber.trim()) next.serialNumber = 'Serial Number is required.';
    if (!form.branchId) next.branchId = 'Choose an SBSI branch.';
    Object.assign(next, contractFieldErrors(form));
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  /** Only the fields that changed, so an untouched branch or serial is never resent. */
  const buildPayload = () => {
    const payload = {};
    if (form.itemName.trim() !== original.itemName) payload.item_name = form.itemName.trim();
    if (form.brand.trim() !== original.brand) payload.brand = form.brand.trim() || null;
    if (!isSoftware && !serialLocked && form.serialNumber.trim() !== original.serialNumber) payload.serial_number = form.serialNumber.trim();
    if (form.branchId !== original.branchId) payload.branch_id = form.branchId;

    const code = form.contractCode.trim();
    if (datesChanged) {
      payload.contract_start_date = form.contractStartDate || null;
      payload.contract_end_date = form.contractEndDate || null;
    }
    if (code !== original.contractCode && code !== '') payload.contract_code = code;
    // A new contract needs its dates in the same request.
    if (payload.contract_code && !item?.contract_id && !datesChanged) {
      payload.contract_start_date = form.contractStartDate || null;
      payload.contract_end_date = form.contractEndDate || null;
    }
    return payload;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving || !validate()) return;

    const payload = buildPayload();
    if (Object.keys(payload).length === 0) {
      onClose?.();
      return;
    }

    setSaving(true);
    try {
      const updated = await updateItem(item.machine_id, payload);
      toast.success(`Saved ${updated?.item_name || form.itemName.trim()}.`, 'ITEM UPDATED');
      onSaved?.(updated);
      onClose?.();
    } catch (err) {
      const status = err?.response?.status;
      const data = err?.response?.data || {};
      if (status === 422 && data.errors) {
        const map = { item_name: 'itemName', brand: 'brand', serial_number: 'serialNumber', branch_id: 'branchId', ...CONTRACT_ERROR_FIELDS };
        const mapped = {};
        Object.entries(data.errors).forEach(([key, messages]) => {
          if (map[key]) mapped[map[key]] = Array.isArray(messages) ? messages[0] : String(messages);
        });
        setErrors((prev) => ({ ...prev, ...mapped }));
        return;
      }
      if (status === 409) {
        if (data.code === 'serial_locked' || data.code === 'serial_taken') {
          setErrors((prev) => ({ ...prev, serialNumber: data.message }));
          return;
        }
        if (data.code === 'code_taken') {
          setErrors((prev) => ({ ...prev, contractCode: data.message || 'Another contract already uses this code.' }));
          return;
        }
      }
      toast.error(data.message || 'The item could not be saved. Please try again.', 'SAVE FAILED');
    } finally {
      setSaving(false);
    }
  };

  const registeredBy = item?.email ?? item?.registered_by_email ?? null;

  return (
    <FormModal
      isOpen={isOpen}
      onClose={() => !saving && onClose?.()}
      onSubmit={() => formRef.current?.requestSubmit()}
      title="Edit Item"
      subtitle={item?.item_name ? `Change the details of ${item.item_name}.` : 'Change the details of this item.'}
      icon={Pencil}
      confirmLabel="Save Changes"
      cancelLabel="Cancel"
      loading={saving}
      maxWidth="max-w-xl"
    >
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-4 text-xs">
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-100 bg-slate-50 p-4">
          <div>
            <dt className="text-muted-slate">Type</dt>
            <dd className="font-medium text-dark-slate">{TYPE_LABEL[item?.type] || '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-slate">Registered By</dt>
            <dd className="font-medium text-dark-slate break-all">{registeredBy || '—'}</dd>
          </div>
        </dl>

        <Field id="edit-item-name" label={isSoftware ? 'Software Name' : 'Equipment Name'} error={errors.itemName}>
          <Input
            id="edit-item-name"
            type="text"
            value={form.itemName}
            onChange={(e) => update({ itemName: e.target.value })}
            className="text-xs"
            error={!!errors.itemName}
            aria-invalid={!!errors.itemName}
            required
          />
        </Field>

        <div className={isSoftware ? '' : 'grid grid-cols-1 sm:grid-cols-2 gap-4'}>
          <Field id="edit-brand" label={isSoftware ? 'Vendor / Version (optional)' : 'Brand and Model'} error={errors.brand}>
            <Input
              id="edit-brand"
              type="text"
              value={form.brand}
              onChange={(e) => update({ brand: e.target.value })}
              className="text-xs"
              error={!!errors.brand}
              aria-invalid={!!errors.brand}
            />
          </Field>

          {!isSoftware && (
            <Field id="edit-serial-number" label="Serial Number" error={errors.serialNumber}>
              <Input
                id="edit-serial-number"
                type="text"
                value={form.serialNumber}
                onChange={(e) => update({ serialNumber: e.target.value })}
                readOnly={serialLocked}
                aria-readonly={serialLocked ? 'true' : undefined}
                aria-describedby={serialLocked ? 'edit-serial-locked' : undefined}
                className={`text-xs font-mono ${serialLocked ? 'bg-slate-50 text-muted-slate' : ''}`}
                error={!!errors.serialNumber}
                aria-invalid={!!errors.serialNumber}
                required
              />
              {serialLocked && (
                <p id="edit-serial-locked" className="text-xs text-muted-slate mt-2 flex items-center gap-2">
                  <Lock className="w-3 h-3" />
                  Locked because this item has tickets
                </p>
              )}
            </Field>
          )}
        </div>

        <Field id="edit-sbsi-branch" label="SBSI Branch" error={errors.branchId}>
          <select
            id="edit-sbsi-branch"
            value={form.branchId}
            onChange={(e) => update({ branchId: e.target.value })}
            aria-invalid={!!errors.branchId}
            className="w-full h-10 rounded-lg border border-slate-200 bg-white px-4 text-xs text-dark-slate focus:outline-none focus:ring-1 focus:ring-accent"
            required
          >
            <option value="" disabled>Select a branch</option>
            {branchOptions.map((b) => (
              <option key={b.slug} value={b.slug}>{b.name}</option>
            ))}
          </select>
        </Field>

        <ContractFields
          idPrefix="edit"
          values={form}
          errors={errors}
          onChange={update}
          disabled={saving}
          codePlaceholder={item?.contract_id ? 'Keep the current code' : 'Leave empty to use MAN-<item id>'}
        />

        {showSharedWarning && (
          <div role="status" className="px-4 py-2 rounded-lg text-xs text-amber-900 bg-amber-50 border border-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            This contract also covers {sharedCount} other item{sharedCount === 1 ? '' : 's'}. Their dates change too.
          </div>
        )}
      </form>
    </FormModal>
  );
}

function Field({ id, label, error, children }) {
  return (
    <div>
      <label htmlFor={id} className="font-semibold text-slate-700 block mb-2">{label}</label>
      {children}
      {error && <p className="text-xs text-destructive mt-2" role="alert">{error}</p>}
    </div>
  );
}
