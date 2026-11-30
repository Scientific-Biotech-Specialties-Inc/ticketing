import React from 'react';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { contractStatusFor, contractStatusLabel, contractStatusVariant } from '@/utils/contractStatus';

/**
 * Validates the optional contract fields of the item forms. Both dates or neither, start on or
 * before end, and no CMS- codes. Returns { contractCode?, contractStartDate?, contractEndDate? }.
 */
export function contractFieldErrors({ contractCode, contractStartDate, contractEndDate }) {
  const errors = {};
  const code = (contractCode || '').trim();
  if (code.toUpperCase().startsWith('CMS-')) errors.contractCode = 'Codes starting with CMS- are reserved for the CMS.';
  if (contractStartDate && !contractEndDate) errors.contractEndDate = 'Enter the contract end date too.';
  if (contractEndDate && !contractStartDate) errors.contractStartDate = 'Enter the contract start date too.';
  if (contractStartDate && contractEndDate && contractStartDate > contractEndDate) {
    errors.contractEndDate = 'End date must be on or after the start date.';
  }
  return errors;
}

/** Server field names to form field names for 422 responses. */
export const CONTRACT_ERROR_FIELDS = {
  contract_code: 'contractCode',
  contract_start_date: 'contractStartDate',
  contract_end_date: 'contractEndDate',
};

/**
 * Contract Code, Contract Start Date and Contract End Date, with a live status badge that follows
 * the typed dates. The badge is a preview only and never blocks saving.
 */
export default function ContractFields({ idPrefix, values, errors = {}, onChange, disabled = false, codePlaceholder = 'Leave empty to use MAN-<item id>' }) {
  const status = contractStatusFor(values.contractStartDate, values.contractEndDate);
  const hasDates = !!(values.contractStartDate || values.contractEndDate);

  return (
    <fieldset className="space-y-4 rounded-xl border border-slate-200 p-4" disabled={disabled}>
      <legend className="px-2 font-semibold text-slate-700">Contract (optional)</legend>
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-slate">Leave both dates empty for no contract.</p>
        <span className="flex items-center gap-2" aria-live="polite">
          <span className="text-muted-slate">Status</span>
          <Badge variant={contractStatusVariant(status)} size="sm" data-testid={`${idPrefix}-contract-status`}>
            {hasDates ? contractStatusLabel(status) : contractStatusLabel('none')}
          </Badge>
        </span>
      </div>

      <FieldBlock id={`${idPrefix}-contract-code`} label="Contract Code" error={errors.contractCode}>
        <Input
          id={`${idPrefix}-contract-code`}
          type="text"
          value={values.contractCode}
          onChange={(e) => onChange({ contractCode: e.target.value })}
          placeholder={codePlaceholder}
          maxLength={64}
          className="text-xs font-mono"
          error={!!errors.contractCode}
          aria-invalid={!!errors.contractCode}
        />
      </FieldBlock>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FieldBlock id={`${idPrefix}-contract-start`} label="Contract Start Date" error={errors.contractStartDate}>
          <Input
            id={`${idPrefix}-contract-start`}
            type="date"
            value={values.contractStartDate}
            onChange={(e) => onChange({ contractStartDate: e.target.value })}
            className="text-xs"
            error={!!errors.contractStartDate}
            aria-invalid={!!errors.contractStartDate}
          />
        </FieldBlock>
        <FieldBlock id={`${idPrefix}-contract-end`} label="Contract End Date" error={errors.contractEndDate}>
          <Input
            id={`${idPrefix}-contract-end`}
            type="date"
            value={values.contractEndDate}
            onChange={(e) => onChange({ contractEndDate: e.target.value })}
            className="text-xs"
            error={!!errors.contractEndDate}
            aria-invalid={!!errors.contractEndDate}
          />
        </FieldBlock>
      </div>
    </fieldset>
  );
}

function FieldBlock({ id, label, error, children }) {
  return (
    <div>
      <label htmlFor={id} className="font-semibold text-slate-700 block mb-2">{label}</label>
      {children}
      {error && <p className="text-xs text-destructive mt-2" role="alert">{error}</p>}
    </div>
  );
}
