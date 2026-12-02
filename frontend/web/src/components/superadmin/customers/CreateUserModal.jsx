import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { UserPlus, UserCheck } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { FormModal } from '@/components/ui/form-modal';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { useToast } from '@/context/ToastContext';
import { searchOrganizations, checkCustomer, createCustomerItem } from '@/services/superadminCustomerService';
import ContractFields, { contractFieldErrors, CONTRACT_ERROR_FIELDS } from './ContractFields';

const SEARCH_DEBOUNCE_MS = 300;

function emptyForm(branchSlug) {
  return {
    assetType: 'equipment',
    itemName: '',
    brand: '',
    serialNumber: '',
    email: '',
    branchId: branchSlug || '',
    contractCode: '',
    contractStartDate: '',
    contractEndDate: '',
  };
}

function errorMessage(err, fallback) {
  return err?.response?.data?.message || fallback;
}

/**
 * Create a customer login and the item it reports problems on.
 *
 * With lockedOrganization ({ id, name }) the hospital is fixed (read only field) and the account
 * is created for that hospital; an item is still required and the duplicate email, same hospital
 * and serial checks still apply.
 */
export default function CreateUserModal({ isOpen, onClose, onCreated, branches = [], defaultBranchSlug = '', lockedOrganization = null }) {
  const toast = useToast();
  const formRef = useRef(null);
  const [form, setForm] = useState(() => emptyForm(defaultBranchSlug));
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  // Customer Name (hospital) combobox
  const [hospitalText, setHospitalText] = useState('');
  const [hospital, setHospital] = useState(null); // { id, name } existing, or { isNew: true, name }
  const [hospitalQuery, setHospitalQuery] = useState('');
  const [hospitalOptions, setHospitalOptions] = useState([]);
  const [hospitalLoading, setHospitalLoading] = useState(false);

  // Duplicate check modals
  const [existingAccount, setExistingAccount] = useState(null);
  const [sameHospital, setSameHospital] = useState(null);

  const branchOptions = useMemo(
    () =>
      (branches || [])
        .filter((b) => b && b.is_active !== false && b.is_active !== 0)
        .map((b) => ({ slug: String(b.slug || b.id), name: b.name })),
    [branches]
  );

  const reset = useCallback(() => {
    setForm(emptyForm(defaultBranchSlug));
    setFieldErrors({});
    setHospitalText(lockedOrganization?.name || '');
    setHospital(lockedOrganization ? { id: lockedOrganization.id, name: lockedOrganization.name } : null);
    setHospitalQuery('');
    setHospitalOptions([]);
    setExistingAccount(null);
    setSameHospital(null);
  }, [defaultBranchSlug, lockedOrganization]);

  // Fresh form every time the modal opens.
  useEffect(() => {
    if (isOpen) reset();
  }, [isOpen, reset]);

  // Debounced hospital search for the combobox.
  useEffect(() => {
    const text = hospitalQuery.trim();
    if (!text || lockedOrganization) {
      setHospitalOptions([]);
      setHospitalLoading(false);
      return undefined;
    }
    setHospitalLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchOrganizations(text, { limit: 20, signal: controller.signal })
        .then((data) => setHospitalOptions(data))
        .catch((err) => {
          if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
          setHospitalOptions([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setHospitalLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [hospitalQuery, lockedOrganization]);

  const isSoftware = form.assetType === 'software';
  const itemNoun = isSoftware ? 'Software' : 'Service item';

  const close = () => {
    if (submitting) return;
    onClose?.();
  };

  const updateForm = (patch) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setFieldErrors((prev) => {
      const next = { ...prev };
      Object.keys(patch).forEach((k) => delete next[k]);
      return next;
    });
  };

  // The hospital to submit. A name typed without picking from the list is used as is:
  // an exact (case insensitive) match in the loaded results reuses that hospital, anything
  // else is sent as a new name. The server matches names by their normalized form, so a
  // hospital that exists but was not in the loaded results is still linked, not duplicated.
  const resolveHospital = () => {
    if (hospital) return hospital;
    const name = hospitalText.trim().replace(/\s+/g, ' ');
    if (!name) return null;
    const match = hospitalOptions.find((o) => (o?.name || '').trim().toLowerCase() === name.toLowerCase());
    return match ? { id: match.id, name: match.name } : { isNew: true, name };
  };

  const hospitalPayload = (target = hospital) =>
    target && !target.isNew ? { organization_id: target.id } : { organization_name: target?.name || '' };

  const validate = (resolvedHospital) => {
    const errors = {};
    if (!form.itemName.trim()) errors.itemName = isSoftware ? 'Software Name is required.' : 'Equipment Name is required.';
    if (!isSoftware && !form.brand.trim()) errors.brand = 'Brand and Model is required.';
    if (!isSoftware && !form.serialNumber.trim()) errors.serialNumber = 'Serial Number is required.';
    if (!resolvedHospital) errors.hospital = 'Customer Name is required.';
    if (!form.email.trim()) errors.email = 'Customer Email is required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) errors.email = 'Enter a valid email address.';
    if (!form.branchId) errors.branchId = 'Choose an SBSI branch.';
    Object.assign(errors, contractFieldErrors(form));
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleConflict = (data) => {
    switch (data?.code) {
      case 'email_exists':
        setSameHospital(null);
        setExistingAccount(data.account || null);
        return true;
      case 'hospital_has_accounts':
        setExistingAccount(null);
        setSameHospital({ organization: data.organization, accounts: data.accounts || [] });
        return true;
      case 'serial_taken':
        setExistingAccount(null);
        setSameHospital(null);
        setFieldErrors((prev) => ({ ...prev, serialNumber: data.message }));
        return true;
      case 'code_taken':
        setExistingAccount(null);
        setSameHospital(null);
        setFieldErrors((prev) => ({ ...prev, contractCode: data.message || 'Another contract already uses this code.' }));
        return true;
      case 'attach_mismatch':
        setExistingAccount(null);
        toast.error('That email no longer belongs to the selected account. Please submit again.', 'ACCOUNT CHANGED');
        return true;
      default:
        return false;
    }
  };

  const submitItem = async (mode, extra = {}, target = hospital) => {
    setSubmitting(true);
    try {
      const payload = {
        asset_type: form.assetType,
        item_name: form.itemName.trim(),
        brand: form.brand.trim() || null,
        serial_number: isSoftware ? null : form.serialNumber.trim(),
        branch_id: form.branchId,
        email: form.email.trim(),
        contract_code: form.contractCode.trim() || null,
        contract_start_date: form.contractStartDate || null,
        contract_end_date: form.contractEndDate || null,
        mode,
        ...(mode === 'new' ? hospitalPayload(target) : {}),
        ...extra,
      };
      const res = await createCustomerItem(payload);
      const hospitalName = res?.item?.hospital_name || target?.name || 'the customer';
      toast.success(
        res?.account_status === 'attached'
          ? `Added the ${itemNoun.toLowerCase()} to the existing account for ${hospitalName}.`
          : `Created a new account for ${hospitalName}.`,
        res?.account_status === 'attached' ? 'ITEM ADDED' : 'ACCOUNT CREATED'
      );
      setExistingAccount(null);
      setSameHospital(null);
      onCreated?.(res);
      onClose?.();
    } catch (err) {
      const status = err?.response?.status;
      const data = err?.response?.data;
      if (status === 409 && handleConflict(data)) return;
      setExistingAccount(null);
      setSameHospital(null);
      if (status === 422 && data?.errors) {
        const map = {
          item_name: 'itemName',
          brand: 'brand',
          serial_number: 'serialNumber',
          email: 'email',
          branch_id: 'branchId',
          organization_name: 'hospital',
          organization_id: 'hospital',
          ...CONTRACT_ERROR_FIELDS,
        };
        const errors = {};
        Object.entries(data.errors).forEach(([key, messages]) => {
          if (map[key]) errors[map[key]] = Array.isArray(messages) ? messages[0] : String(messages);
        });
        setFieldErrors((prev) => ({ ...prev, ...errors }));
        toast.error('Please fix the highlighted fields.', 'CHECK THE FORM');
        return;
      }
      toast.error(errorMessage(err, 'Customer service is unavailable, please try again.'), 'SAVE FAILED');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const resolved = resolveHospital();
    if (!validate(resolved)) return;
    // Keep the typed name as the chosen hospital so the follow-up confirmation modals
    // (same hospital, existing account) submit against it.
    if (resolved !== hospital) {
      setHospital(resolved);
      setHospitalText(resolved.name);
    }

    setSubmitting(true);
    let result;
    try {
      result = await checkCustomer({ email: form.email.trim(), ...hospitalPayload(resolved) });
    } catch (err) {
      setSubmitting(false);
      toast.error(errorMessage(err, 'Customer service is unavailable, please try again.'), 'CHECK FAILED');
      return;
    }
    setSubmitting(false);

    if (result?.email_match) {
      setExistingAccount(result.email_match);
      return;
    }
    if (Array.isArray(result?.organization_accounts) && result.organization_accounts.length > 0) {
      setSameHospital({ organization: result.organization, accounts: result.organization_accounts });
      return;
    }
    await submitItem('new', {}, resolved);
  };

  const handleHospitalSelect = (choice) => {
    if (choice.isNew) {
      setHospital({ isNew: true, name: choice.name });
      setHospitalText(choice.name);
    } else {
      setHospital({ id: choice.option.id, name: choice.option.name });
      setHospitalText(choice.option.name);
    }
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.hospital;
      return next;
    });
  };

  return (
    <>
      <FormModal
        isOpen={isOpen}
        onClose={close}
        onSubmit={() => formRef.current?.requestSubmit()}
        title="Create User"
        subtitle={lockedOrganization
          ? `Add a login for ${lockedOrganization.name} and the item it will report problems on.`
          : 'Add a customer account and the item they will report problems on.'}
        icon={UserPlus}
        confirmLabel="Create User"
        cancelLabel="Cancel"
        loading={submitting}
        maxWidth="max-w-xl"
      >
        <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-4 text-xs">
          <Field id="create-type" label="Type" required>
            <select
              id="create-type"
              value={form.assetType}
              onChange={(e) => updateForm({ assetType: e.target.value, serialNumber: '' })}
              className="w-full h-10 rounded-lg border border-slate-200 bg-white px-4 text-xs text-dark-slate focus:outline-none focus:ring-1 focus:ring-accent"
              required
            >
              <option value="equipment">Service</option>
              <option value="software">Software</option>
            </select>
          </Field>

          <Field id="create-item-name" label={isSoftware ? 'Software Name' : 'Equipment Name'} error={fieldErrors.itemName} required>
            <Input
              id="create-item-name"
              type="text"
              value={form.itemName}
              onChange={(e) => updateForm({ itemName: e.target.value })}
              placeholder={isSoftware ? 'e.g. Laboratory Information System' : 'e.g. Automated Hematology Analyzer'}
              className="text-xs"
              error={!!fieldErrors.itemName}
              aria-invalid={!!fieldErrors.itemName}
              required
            />
          </Field>

          <div className={isSoftware ? '' : 'grid grid-cols-1 sm:grid-cols-2 gap-4'}>
            <Field id="create-brand" label={isSoftware ? 'Vendor / Version (optional)' : 'Brand and Model'} error={fieldErrors.brand} required={!isSoftware}>
              <Input
                id="create-brand"
                type="text"
                value={form.brand}
                onChange={(e) => updateForm({ brand: e.target.value })}
                placeholder={isSoftware ? 'e.g. LabSoft 4.2' : 'e.g. Sysmex XN-1000'}
                className="text-xs"
                error={!!fieldErrors.brand}
                aria-invalid={!!fieldErrors.brand}
                required={!isSoftware}
              />
            </Field>

            {!isSoftware && (
              <Field id="create-serial-number" label="Serial Number" error={fieldErrors.serialNumber} required>
                <Input
                  id="create-serial-number"
                  type="text"
                  value={form.serialNumber}
                  onChange={(e) => updateForm({ serialNumber: e.target.value })}
                  placeholder="e.g. SN-XN1K-44921"
                  className="text-xs font-mono"
                  error={!!fieldErrors.serialNumber}
                  aria-invalid={!!fieldErrors.serialNumber}
                  required
                />
              </Field>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field id="create-customer-name" label="Customer Name" error={fieldErrors.hospital} required={!lockedOrganization}>
              {lockedOrganization ? (
                <Input
                  id="create-customer-name"
                  type="text"
                  value={lockedOrganization.name}
                  readOnly
                  aria-readonly="true"
                  className="text-xs bg-slate-50 text-dark-slate"
                />
              ) : (
                <Combobox
                  id="create-customer-name"
                  value={hospitalText}
                  onInputChange={(text) => {
                    setHospitalText(text);
                    setHospital(null);
                  }}
                  onSearch={setHospitalQuery}
                  options={hospitalOptions}
                  loading={hospitalLoading}
                  onSelect={handleHospitalSelect}
                  renderOption={(o) => (
                    <span className="flex items-center justify-between gap-2">
                      <span>{o.name}</span>
                      <span className="text-muted-slate">{o.account_count} account{o.account_count === 1 ? '' : 's'}</span>
                    </span>
                  )}
                  createLabel={(text) => `Add new hospital: ${text}`}
                  placeholder="Search hospitals, e.g. St. Luke's"
                  className="text-xs"
                  error={!!fieldErrors.hospital}
                  aria-invalid={!!fieldErrors.hospital}
                  required
                />
              )}
            </Field>

            <Field id="create-customer-email" label="Customer Email" error={fieldErrors.email} required>
              <Input
                id="create-customer-email"
                type="email"
                value={form.email}
                onChange={(e) => updateForm({ email: e.target.value })}
                placeholder="e.g. contact@hospital.com.ph"
                className="text-xs"
                error={!!fieldErrors.email}
                aria-invalid={!!fieldErrors.email}
                required
              />
            </Field>
          </div>

          <Field id="create-sbsi-branch" label="SBSI Branch" error={fieldErrors.branchId} required>
            <select
              id="create-sbsi-branch"
              value={form.branchId}
              onChange={(e) => updateForm({ branchId: e.target.value })}
              aria-invalid={!!fieldErrors.branchId}
              className={`w-full h-10 rounded-lg border bg-white px-4 text-xs text-dark-slate focus:outline-none focus:ring-1 ${
                fieldErrors.branchId ? 'border-destructive focus:ring-destructive/20' : 'border-slate-200 focus:ring-accent'
              }`}
              required
            >
              <option value="" disabled>
                Select a branch
              </option>
              {branchOptions.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>

          <ContractFields idPrefix="create" values={form} errors={fieldErrors} onChange={updateForm} disabled={submitting} />
        </form>
      </FormModal>

      {/* Existing Account modal: the email already has an account */}
      <ConfirmationModal
        isOpen={!!existingAccount}
        onClose={() => !submitting && setExistingAccount(null)}
        onConfirm={() => submitItem('attach', { attach_client_id: existingAccount?.client_id })}
        title="This is an existing account"
        description={existingAccount ? `Should we add this ${itemNoun} to ${existingAccount.client_name} (${existingAccount.email})?` : ''}
        confirmLabel="Add to this account"
        cancelLabel="Cancel"
        variant="primary"
        icon={<UserCheck className="h-6 w-6" />}
        loading={submitting}
      >
        {existingAccount && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-left text-xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-dark-slate">{existingAccount.client_name}</span>
              {existingAccount.status === 'inactive' && (
                <Badge variant="medium-muted" size="sm">Inactive</Badge>
              )}
            </div>
            <div className="text-muted-slate break-all">{existingAccount.email}</div>
          </div>
        )}
      </ConfirmationModal>

      {/* Same hospital warning: a new email for a hospital that already has accounts */}
      <ConfirmationModal
        isOpen={!!sameHospital}
        onClose={() => !submitting && setSameHospital(null)}
        onConfirm={() => submitItem('new', { confirm_same_hospital: true })}
        title={sameHospital?.organization?.name || hospital?.name || 'Existing hospital'}
        description={sameHospital ? `This hospital already has ${sameHospital.accounts.length} account(s). Create another account for it?` : ''}
        confirmLabel="Continue"
        cancelLabel="Go back"
        variant="warning"
        loading={submitting}
      >
        {sameHospital && (
          <ul className="mt-4 max-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-4 text-left text-xs space-y-2">
            {sameHospital.accounts.map((a) => (
              <li key={a.client_id} className="text-dark-slate break-all">{a.email}</li>
            ))}
          </ul>
        )}
      </ConfirmationModal>
    </>
  );
}

function Field({ id, label, error, required = false, children }) {
  return (
    <div>
      <div className="mb-2">
        <label htmlFor={id} className="font-semibold text-slate-700">
          {label}
        </label>
        {required && (
          <span className="font-semibold text-destructive ml-1" aria-hidden="true">*</span>
        )}
      </div>
      {children}
      {error && (
        <p className="text-xs text-destructive mt-2" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
