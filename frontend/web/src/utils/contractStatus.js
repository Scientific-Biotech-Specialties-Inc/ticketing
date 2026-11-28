/**
 * Contract status labels and badge variants. The status itself is derived on the server
 * (active, expiring, expired, upcoming, none); the UI only names and colors it.
 */
export const CONTRACT_STATUS_LABEL = {
  active: 'Active',
  expiring: 'Expiring',
  expired: 'Expired',
  upcoming: 'Upcoming',
  none: 'No Contract',
};

export const CONTRACT_STATUS_VARIANT = {
  active: 'medium-success',
  expiring: 'medium-warning',
  expired: 'medium-destructive',
  upcoming: 'medium-info',
  none: 'medium-muted',
};

/** Filter and display order used by lists. */
export const CONTRACT_STATUSES = ['active', 'expiring', 'expired', 'upcoming', 'none'];

export function contractStatusLabel(status) {
  return CONTRACT_STATUS_LABEL[status] || CONTRACT_STATUS_LABEL.none;
}

export function contractStatusVariant(status) {
  return CONTRACT_STATUS_VARIANT[status] || CONTRACT_STATUS_VARIANT.none;
}

/** "2026-12-31" to "Dec 31, 2026"; anything empty becomes an em dash placeholder. */
export function formatContractDate(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return String(value);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Days left as text: "12 days left", "Ends today", "Ended 3 days ago". */
export function daysLeftText(daysLeft) {
  if (daysLeft === null || daysLeft === undefined || Number.isNaN(Number(daysLeft))) return '—';
  const n = Number(daysLeft);
  if (n === 0) return 'Ends today';
  if (n > 0) return `${n} day${n === 1 ? '' : 's'} left`;
  const ago = Math.abs(n);
  return `Ended ${ago} day${ago === 1 ? '' : 's'} ago`;
}
