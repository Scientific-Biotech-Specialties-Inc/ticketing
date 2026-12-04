/**
 * SERMS (Smart Expense Reimbursement Management System) integration helpers.
 *
 * Claims are filed and tracked through ticket-service (/tickets/{id}/reimbursement), which
 * forwards them to SERMS and keeps the latest SERMS status. Nothing is stored in the browser.
 */

/** SERMS expense categories (the ticket-service validates against the same list). */
export const EXPENSE_CATEGORIES = ['Transportation', 'Travel', 'Meals', 'Accommodation', 'Supplies', 'Others'];

/** SERMS limits, mirrored for early client-side feedback. */
export const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
export const MAX_RECEIPTS = 10;
export const MAX_DESCRIPTION_LENGTH = 255;
export const RECEIPT_ACCEPT = '.pdf,.png,.jpg,.jpeg';

const STATUS_LABELS = {
  submitted: 'Submitted',
  pending: 'Pending Review',
  processing: 'Processing',
  for_review: 'Pending Review',
  revise: 'Returned for Revision',
  approved: 'Approved',
  granted: 'Granted',
  released: 'Released',
  rejected: 'Rejected',
};

/** Title Case label for a SERMS status (for example "for_review" -> "Pending Review"). */
export function formatReimbursementStatus(status) {
  const key = String(status || '').toLowerCase();
  if (STATUS_LABELS[key]) return STATUS_LABELS[key];
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ') || 'Submitted';
}

/** Visual tone for a SERMS status: 'success' | 'danger' | 'warning' | 'pending'. */
export function reimbursementStatusTone(status) {
  const key = String(status || '').toLowerCase();
  if (['approved', 'granted', 'released'].includes(key)) return 'success';
  if (key === 'rejected') return 'danger';
  if (key === 'revise') return 'warning';
  return 'pending';
}

/** Maps the ticket-service claim payload to the shape the ticket views render. */
export function normalizeReimbursement(claim) {
  if (!claim) return null;
  return {
    claimNumber: claim.reference_no || 'Pending reference',
    reimbursementId: claim.reimbursement_id,
    status: formatReimbursementStatus(claim.status),
    statusKey: String(claim.status || '').toLowerCase(),
    tone: reimbursementStatusTone(claim.status),
    message: claim.message,
    amount: claim.amount ?? 0,
    category: claim.expense_category || '—',
    description: claim.description,
    date: claim.expense_date,
    receiptCount: claim.receipt_count ?? (Array.isArray(claim.receipts) ? claim.receipts.length : 0),
    receipts: Array.isArray(claim.receipts || claim.attachments || claim.files)
      ? (claim.receipts || claim.attachments || claim.files).map((r, idx) =>
          typeof r === 'string'
            ? { name: r.split('/').pop() || `Receipt #${idx + 1}`, url: r }
            : {
                name: r?.name || r?.file_name || r?.original_name || `Receipt #${idx + 1}`,
                url: r?.url || r?.file_url || r?.path || null,
                size: r?.size || r?.file_size || null,
              }
        )
      : [],
    rejectionComment: claim.rejection_comment,
    approvedAt: claim.approved_at,
    submittedAt: claim.submitted_at,
    updatedAt: claim.updated_at,
    canResubmit: Boolean(claim.can_resubmit),
    history: Array.isArray(claim.history) ? claim.history : null,
  };
}

/**
 * Sample SERMS reimbursement payloads for UI previewing via `?mockReimbursement=1`
 * (or `approved` | `rejected` | `revise` | `pending`).
 */
export function getMockReimbursementSample(variant = 'pending') {
  const key = String(variant || 'pending').toLowerCase();
  const base = {
    reimbursement_id: 42,
    reference_no: 'SERMS-2026-0042',
    expense_category: 'Transportation',
    amount: 1850.5,
    expense_date: '2026-12-03',
    receipt_count: 2,
    receipts: [
      { name: 'grab_receipt_20261203.pdf', size: 245760 },
      { name: 'toll_receipt_slex.jpg', size: 184320 },
    ],
    description: 'On-site hospital visit travel and toll fees for printer diagnostics.',
    submitted_at: '2026-12-03T09:30:00Z',
    updated_at: '2026-12-03T11:15:00Z',
  };

  const baseHistory = [
    {
      id: 'serms-evt-1',
      label: 'Reimbursement Requested',
      actor_name: 'Juan Dela Cruz',
      actor_role: 'Assigned Employee',
      is_system: false,
      timestamp: '2026-12-03T09:30:00Z',
      text: 'Submitted Transportation reimbursement claim #SERMS-2026-0042 for PHP 1,850.50 with 2 receipt(s).',
      before_status: null,
      after_status: 'Submitted',
    },
    {
      id: 'serms-evt-2',
      label: 'SERMS Sync',
      actor_name: 'SERMS Integration',
      actor_role: 'System',
      is_system: true,
      timestamp: '2026-12-03T09:31:00Z',
      text: 'Claim queued for Finance verification in SERMS.',
      before_status: 'Submitted',
      after_status: 'Pending Review',
    },
  ];

  if (key === 'approved') {
    return normalizeReimbursement({
      ...base,
      status: 'approved',
      message: 'Approved by Finance. Scheduled for disbursement.',
      approved_at: '2026-12-03T11:15:00Z',
      history: [
        {
          id: 'serms-evt-3',
          label: 'Claim Approved',
          actor_name: 'Finance Approver',
          actor_role: 'SERMS Finance',
          is_system: false,
          timestamp: '2026-12-03T11:15:00Z',
          text: 'Approved by Finance. Scheduled for disbursement.',
          before_status: 'Pending Review',
          after_status: 'Approved',
        },
        ...[...baseHistory].reverse(),
      ],
    });
  }
  if (key === 'rejected') {
    return normalizeReimbursement({
      ...base,
      status: 'rejected',
      rejection_comment: 'Missing official receipt for toll fee.',
      can_resubmit: true,
      history: [
        {
          id: 'serms-evt-3',
          label: 'Claim Rejected',
          actor_name: 'Finance Approver',
          actor_role: 'SERMS Finance',
          is_system: false,
          timestamp: '2026-12-03T11:15:00Z',
          text: 'Missing official receipt for toll fee.',
          before_status: 'Pending Review',
          after_status: 'Rejected',
        },
        ...[...baseHistory].reverse(),
      ],
    });
  }
  if (key === 'revise') {
    return normalizeReimbursement({
      ...base,
      status: 'revise',
      rejection_comment: 'Please upload a clearer photo of the Grab receipt.',
      history: [
        {
          id: 'serms-evt-3',
          label: 'Returned for Revision',
          actor_name: 'Finance Approver',
          actor_role: 'SERMS Finance',
          is_system: false,
          timestamp: '2026-12-03T11:15:00Z',
          text: 'Please upload a clearer photo of the Grab receipt.',
          before_status: 'Pending Review',
          after_status: 'Returned for Revision',
        },
        ...[...baseHistory].reverse(),
      ],
    });
  }
  return normalizeReimbursement({
    ...base,
    status: 'for_review',
    message: 'Submitted to SERMS and awaiting Finance review.',
    history: [...baseHistory].reverse(),
  });
}
