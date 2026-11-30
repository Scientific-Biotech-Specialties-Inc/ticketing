import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, FileText, Plus, Pencil, Trash2, ListChecks, ChevronDown, ChevronRight, Lock } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DataTableSkeleton } from '@/components/ui/skeleton';
import { FormModal } from '@/components/ui/form-modal';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { useToast } from '@/context/ToastContext';
import {
  getOrganizationContracts,
  getOrganizationEquipment,
  createContract,
  updateContract,
  deleteContract,
  setContractItems,
} from '@/services/superadminCustomerService';
import { peekOrganizationSection } from '@/services/organizationDetailCache';
import { contractStatusLabel, contractStatusVariant, formatContractDate } from '@/utils/contractStatus';

const emptyForm = { contractCode: '', branchId: '', startDate: '', endDate: '' };

/** The confirmation text for deleting a manual contract. */
export function deleteContractMessage(contract) {
  const n = contract?.items?.length || 0;
  return n === 0
    ? `Delete ${contract?.contract_code}? It covers no items.`
    : `Delete ${contract?.contract_code}? ${n} item${n === 1 ? '' : 's'} will be left with no contract.`;
}

/**
 * Contracts the hospital owns or that cover its items. Manual contracts can be created, edited,
 * deleted and given items; CMS contracts are read only, and a contract owned by another hospital
 * is flagged and managed from that hospital.
 */
export default function ContractsTab({ organizationId, branches = [], reloadKey = 0, onChanged }) {
  const toast = useToast();
  const cachedContracts = peekOrganizationSection('contracts', organizationId);
  const [contracts, setContracts] = useState(cachedContracts || []);
  const [loading, setLoading] = useState(!cachedContracts);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [expanded, setExpanded] = useState({});

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const formRef = useRef(null);

  const [deleting, setDeleting] = useState(null);
  const [picking, setPicking] = useState(null);
  const [equipment, setEquipment] = useState([]);
  const [equipmentLoading, setEquipmentLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  // Client side branch filter over the loaded contracts: 'all', a branch slug, or 'none'.
  const [branchFilter, setBranchFilter] = useState('all');

  const branchOptions = useMemo(
    () => (branches || []).filter((b) => b && b.is_active !== false && b.is_active !== 0).map((b) => ({ slug: String(b.slug || b.id), name: b.name })),
    [branches]
  );

  const visibleContracts = useMemo(() => {
    if (branchFilter === 'all') return contracts;
    if (branchFilter === 'none') return contracts.filter((c) => !c.branch_id);
    return contracts.filter((c) => String(c.branch_id || '') === branchFilter);
  }, [contracts, branchFilter]);

  useEffect(() => {
    const hit = peekOrganizationSection('contracts', organizationId);
    if (hit) {
      setContracts(hit);
      setFailed(false);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    getOrganizationContracts(organizationId)
      .then((data) => {
        if (!cancelled) setContracts(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, reloadKey, retryKey]);

  const reload = () => {
    setRetryKey((k) => k + 1);
    onChanged?.();
  };

  const apiError = (err, fallback) => {
    const data = err?.response?.data;
    if (data?.code === 'code_taken') return 'Another contract already uses this code.';
    if (data?.code === 'cms_contract_read_only') return 'This contract is managed by the CMS.';
    if (data?.code === 'item_on_cms_contract') return 'An item is covered by a CMS contract and cannot be moved.';
    if (data?.code === 'item_not_in_hospital') return 'Every item must belong to this hospital.';
    return data?.message || fallback;
  };

  // ── create and edit ────────────────────────────────────────────────────────
  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setFormErrors({});
    setFormOpen(true);
  };

  const openEdit = (contract) => {
    setEditing(contract);
    setForm({
      contractCode: contract.contract_code || '',
      branchId: contract.branch_id || '',
      startDate: contract.start_date || '',
      endDate: contract.end_date || '',
    });
    setFormErrors({});
    setFormOpen(true);
  };

  const validate = () => {
    const errors = {};
    const code = form.contractCode.trim();
    if (!code) errors.contractCode = 'Contract code is required.';
    else if (code.toUpperCase().startsWith('CMS-')) errors.contractCode = 'Codes starting with CMS- are reserved for the CMS.';
    if (!form.startDate) errors.startDate = 'Start date is required.';
    if (!form.endDate) errors.endDate = 'End date is required.';
    if (form.startDate && form.endDate && form.startDate > form.endDate) errors.endDate = 'End date must be on or after the start date.';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const submitForm = async (e) => {
    e.preventDefault();
    if (saving || !validate()) return;
    setSaving(true);
    const payload = {
      contract_code: form.contractCode.trim(),
      branch_id: form.branchId || null,
      start_date: form.startDate,
      end_date: form.endDate,
    };
    try {
      if (editing) {
        await updateContract(editing.id, payload);
        toast.success(`Saved ${payload.contract_code}.`, 'CONTRACT UPDATED');
      } else {
        await createContract({ ...payload, organization_id: organizationId });
        toast.success(`Created ${payload.contract_code}.`, 'CONTRACT CREATED');
      }
      setFormOpen(false);
      reload();
    } catch (err) {
      const fieldMap = { contract_code: 'contractCode', branch_id: 'branchId', start_date: 'startDate', end_date: 'endDate' };
      const serverErrors = err?.response?.data?.errors || {};
      const mapped = {};
      Object.entries(serverErrors).forEach(([k, v]) => {
        if (fieldMap[k]) mapped[fieldMap[k]] = Array.isArray(v) ? v[0] : String(v);
      });
      if (err?.response?.data?.code === 'code_taken') mapped.contractCode = 'Another contract already uses this code.';
      setFormErrors((prev) => ({ ...prev, ...mapped }));
      if (Object.keys(mapped).length === 0) toast.error(apiError(err, 'Could not save the contract.'), 'SAVE FAILED');
    } finally {
      setSaving(false);
    }
  };

  // ── delete ─────────────────────────────────────────────────────────────────
  const confirmDelete = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      await deleteContract(deleting.id);
      toast.success(`Deleted ${deleting.contract_code}.`, 'CONTRACT DELETED');
      setDeleting(null);
      reload();
    } catch (err) {
      toast.error(apiError(err, 'Could not delete the contract.'), 'DELETE FAILED');
    } finally {
      setSaving(false);
    }
  };

  // ── items picker ───────────────────────────────────────────────────────────
  const openPicker = async (contract) => {
    setPicking(contract);
    setSelectedIds((contract.items || []).map((i) => i.machine_id));
    setEquipmentLoading(true);
    try {
      const { data } = await getOrganizationEquipment(organizationId);
      setEquipment(data);
    } catch {
      setEquipment([]);
      toast.error('Could not load this hospital’s items.', 'LOAD FAILED');
    } finally {
      setEquipmentLoading(false);
    }
  };

  const cmsContractIds = useMemo(
    () => new Set(contracts.filter((c) => c.source === 'cms').map((c) => c.id)),
    [contracts]
  );

  const toggleItem = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const saveItems = async () => {
    if (!picking) return;
    setSaving(true);
    try {
      await setContractItems(picking.id, selectedIds);
      toast.success(`Updated the items on ${picking.contract_code}.`, 'ITEMS SAVED');
      setPicking(null);
      reload();
    } catch (err) {
      toast.error(apiError(err, 'Could not save the items.'), 'SAVE FAILED');
    } finally {
      setSaving(false);
    }
  };

  // ── render ─────────────────────────────────────────────────────────────────
  if (loading) {
    return <div data-testid="contracts-tab-skeleton"><DataTableSkeleton columns={6} rows={3} /></div>;
  }

  if (failed) {
    return (
      <div className="py-12 text-center" role="alert">
        <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
        <p className="text-sm font-semibold text-dark-slate">Could not load contracts.</p>
        <Button variant="outline" size="sm" onClick={() => setRetryKey((k) => k + 1)} className="mt-4 gap-2">
          <RotateCcw className="w-4 h-4" />
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative">
          <label htmlFor="contracts-branch-filter" className="sr-only">Filter contracts by branch</label>
          <select
            id="contracts-branch-filter"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            className="h-8 appearance-none rounded-lg border border-slate-200 bg-white pl-2 pr-8 text-xs font-medium text-dark-slate outline-none focus:ring-2 focus:ring-accent cursor-pointer"
          >
            <option value="all">All branches</option>
            {branchOptions.map((b) => <option key={b.slug} value={b.slug}>{b.name}</option>)}
            <option value="none">No branch</option>
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        </div>
        <Button size="sm" onClick={openCreate} className="h-8 px-4 gap-2 text-xs">
          <Plus className="w-4 h-4" />
          Add Manual Contract
        </Button>
      </div>

      {contracts.length === 0 ? (
        <div className="py-12 text-center">
          <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <p className="text-sm text-muted-slate">No contracts yet.</p>
        </div>
      ) : visibleContracts.length === 0 ? (
        <div className="py-12 text-center">
          <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <p className="text-sm text-muted-slate">No contracts for this branch.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {visibleContracts.map((c) => {
            const isCms = c.source === 'cms';
            const editable = !isCms && !c.shared_with_other_hospital;
            const open = !!expanded[c.id];
            return (
              <li key={c.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2" data-testid={`contract-${c.contract_code}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-dark-slate">{c.contract_code}</span>
                    <Badge variant={contractStatusVariant(c.status)} size="sm">{contractStatusLabel(c.status)}</Badge>
                    <Badge variant="medium-muted" size="sm">{isCms ? 'CMS' : 'Manual'}</Badge>
                    {c.shared_with_other_hospital && <Badge variant="medium-warning" size="sm">Shared with another hospital</Badge>}
                  </div>
                  {editable ? (
                    <div className="flex items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={() => openPicker(c)} className="h-8 px-2 gap-2 text-xs" aria-label={`Choose items for ${c.contract_code}`}>
                        <ListChecks className="w-4 h-4" />
                        Items
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => openEdit(c)} className="h-8 w-8 p-0" aria-label={`Edit ${c.contract_code}`}>
                        <Pencil className="w-4 h-4" />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setDeleting(c)} className="h-8 w-8 p-0 text-rose-600 hover:bg-rose-50" aria-label={`Delete ${c.contract_code}`}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  ) : isCms ? (
                    <span className="flex items-center gap-2 text-xs text-muted-slate"><Lock className="w-4 h-4" />Managed by CMS</span>
                  ) : null}
                </div>

                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div><dt className="text-muted-slate">Start Date</dt><dd className="font-medium text-dark-slate">{formatContractDate(c.start_date)}</dd></div>
                  <div><dt className="text-muted-slate">End Date</dt><dd className="font-medium text-dark-slate">{formatContractDate(c.end_date)}</dd></div>
                  <div><dt className="text-muted-slate">Branch</dt><dd className="font-medium text-dark-slate">{c.branch_name || c.branch_id || '—'}</dd></div>
                  <div>
                    <dt className="text-muted-slate">Covered Items</dt>
                    <dd>
                      <button
                        type="button"
                        onClick={() => setExpanded((prev) => ({ ...prev, [c.id]: !open }))}
                        className="flex items-center gap-2 font-medium text-accent hover:underline focus:outline-none focus:ring-2 focus:ring-accent rounded"
                        aria-expanded={open}
                      >
                        {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        {(c.items || []).length} item{(c.items || []).length === 1 ? '' : 's'}
                      </button>
                    </dd>
                  </div>
                </dl>

                {open && (
                  <ul className="rounded-lg bg-slate-50 border border-slate-100 p-2 space-y-2 text-xs">
                    {(c.items || []).length === 0 ? (
                      <li className="text-muted-slate">No items on this contract.</li>
                    ) : (
                      c.items.map((i) => (
                        <li key={i.machine_id} className="flex justify-between gap-2">
                          <span className="text-dark-slate">{i.item_name}</span>
                          <span className="font-mono text-slate-600">{i.serial_number || '—'}</span>
                        </li>
                      ))
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Create / edit */}
      <FormModal
        isOpen={formOpen}
        onClose={() => !saving && setFormOpen(false)}
        onSubmit={() => formRef.current?.requestSubmit()}
        title={editing ? `Edit ${editing.contract_code}` : 'Add Manual Contract'}
        subtitle="Manual contracts cover items the CMS does not send."
        icon={FileText}
        confirmLabel={editing ? 'Save' : 'Create Contract'}
        cancelLabel="Cancel"
        loading={saving}
        maxWidth="max-w-lg"
      >
        <form ref={formRef} onSubmit={submitForm} noValidate className="space-y-4 text-xs">
          <FormField id="contract-code" label="Contract Code" error={formErrors.contractCode}>
            <Input id="contract-code" value={form.contractCode} onChange={(e) => setForm((p) => ({ ...p, contractCode: e.target.value }))} className="text-xs font-mono" aria-invalid={!!formErrors.contractCode} required />
          </FormField>
          <FormField id="contract-branch" label="SBSI Branch (optional)" error={formErrors.branchId}>
            <select
              id="contract-branch"
              value={form.branchId}
              onChange={(e) => setForm((p) => ({ ...p, branchId: e.target.value }))}
              className="w-full h-10 rounded-lg border border-slate-200 bg-white px-4 text-xs text-dark-slate focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="">No branch</option>
              {branchOptions.map((b) => <option key={b.slug} value={b.slug}>{b.name}</option>)}
            </select>
          </FormField>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField id="contract-start" label="Start Date" error={formErrors.startDate}>
              <Input id="contract-start" type="date" value={form.startDate} onChange={(e) => setForm((p) => ({ ...p, startDate: e.target.value }))} className="text-xs" aria-invalid={!!formErrors.startDate} required />
            </FormField>
            <FormField id="contract-end" label="End Date" error={formErrors.endDate}>
              <Input id="contract-end" type="date" value={form.endDate} onChange={(e) => setForm((p) => ({ ...p, endDate: e.target.value }))} className="text-xs" aria-invalid={!!formErrors.endDate} required />
            </FormField>
          </div>
        </form>
      </FormModal>

      {/* Items picker */}
      <FormModal
        isOpen={!!picking}
        onClose={() => !saving && setPicking(null)}
        onSubmit={saveItems}
        title={picking ? `Items on ${picking.contract_code}` : 'Items'}
        subtitle="Only this hospital's items can be covered. Items on a CMS contract cannot be moved."
        icon={ListChecks}
        confirmLabel="Save Items"
        cancelLabel="Cancel"
        loading={saving}
        maxWidth="max-w-lg"
      >
        {equipmentLoading ? (
          <DataTableSkeleton columns={2} rows={4} />
        ) : equipment.length === 0 ? (
          <p className="text-xs text-muted-slate">This hospital has no items.</p>
        ) : (
          <ul className="max-h-80 overflow-y-auto space-y-2 text-xs">
            {equipment.map((item) => {
              const onCms = item.contract_id && item.contract_id !== picking?.id && cmsContractIds.has(item.contract_id);
              const checked = selectedIds.includes(item.machine_id);
              return (
                <li key={item.machine_id}>
                  <label className={`flex items-center gap-2 rounded-lg border border-slate-200 p-2 ${onCms ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:bg-slate-50'}`}>
                    <input type="checkbox" checked={checked} disabled={onCms} onChange={() => toggleItem(item.machine_id)} className="accent-primary" />
                    <span className="flex-1 text-dark-slate">{item.item_name}</span>
                    <span className="font-mono text-slate-600">{item.serial_number || '—'}</span>
                    {onCms && <Badge variant="medium-muted" size="sm">On CMS contract</Badge>}
                    {!onCms && item.contract_id && item.contract_id !== picking?.id && (
                      <Badge variant="medium-info" size="sm">On {item.contract_code}</Badge>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </FormModal>

      <ConfirmationModal
        isOpen={!!deleting}
        onClose={() => !saving && setDeleting(null)}
        onConfirm={confirmDelete}
        title="Delete this contract?"
        description={deleteContractMessage(deleting)}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="destructive"
        loading={saving}
      />
    </div>
  );
}

function FormField({ id, label, error, children }) {
  return (
    <div>
      <label htmlFor={id} className="font-semibold text-slate-700 block mb-2">{label}</label>
      {children}
      {error && <p className="text-xs text-destructive mt-2" role="alert">{error}</p>}
    </div>
  );
}
