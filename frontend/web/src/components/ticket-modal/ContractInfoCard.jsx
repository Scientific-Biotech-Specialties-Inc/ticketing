import React from 'react';
import { FileText } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  contractStatusLabel,
  contractStatusVariant,
  formatContractDate,
  daysLeftText,
} from '@/utils/contractStatus';

/**
 * The contract of a ticket's item.
 *
 * staff:    status badge, code, start and end dates, days left, branch, and the status when the
 *           ticket was opened (only when it differs from today's).
 * customer: status badge and end date only.
 *
 * Renders nothing for a ticket with no item (contract is null).
 */
export default function ContractInfoCard({ contract, variant = 'staff', className = '' }) {
  if (!contract) return null;

  const status = contract.status || 'none';
  const isStaff = variant === 'staff';
  const atOpen = isStaff && contract.status_at_open && contract.status_at_open !== status
    ? contract.status_at_open
    : null;

  return (
    <section
      aria-label="Contract"
      data-testid="contract-info-card"
      className={`rounded-xl border border-slate-200 bg-white p-4 space-y-4 ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-bold text-dark-slate">
          <FileText className="w-4 h-4 text-accent" aria-hidden="true" />
          Contract
        </h4>
        <Badge variant={contractStatusVariant(status)} size="sm">
          {contractStatusLabel(status)}
        </Badge>
      </div>

      {isStaff ? (
        <dl className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
          <Field label="Contract Code" value={contract.code || '—'} mono />
          <Field label="Start Date" value={formatContractDate(contract.start_date)} />
          <Field label="End Date" value={formatContractDate(contract.end_date)} />
          <Field label="Days Left" value={daysLeftText(contract.days_left)} />
          <Field label="Branch" value={contract.branch_name || '—'} />
          {atOpen && (
            <Field label="At Ticket Open" value={`At ticket open: ${contractStatusLabel(atOpen)}`} />
          )}
        </dl>
      ) : (
        <dl className="grid grid-cols-2 gap-4 text-xs">
          <Field label="End Date" value={formatContractDate(contract.end_date)} />
        </dl>
      )}
    </section>
  );
}

function Field({ label, value, mono = false }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-slate">{label}</dt>
      <dd className={`font-medium text-dark-slate break-words ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}

/** "Expired contract" flag for a ticket opened while its item's contract was expired. */
export function ExpiredAtOpenBadge({ ticket, size = 'sm', className = 'w-fit' }) {
  const atOpen = ticket?.contract_status_at_open ?? ticket?.contract?.status_at_open;
  if (atOpen !== 'expired') return null;

  return (
    <Badge variant="medium-destructive" size={size} className={className} data-testid="expired-contract-badge">
      Expired contract
    </Badge>
  );
}
