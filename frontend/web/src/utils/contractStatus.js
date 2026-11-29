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

/** Days before the end date when a contract counts as expiring; matches the server rule. */
export const EXPIRING_WINDOW_DAYS = 30;

function pad(n) {
  return String(n).padStart(2, '0');
}

function isoDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Today in the browser's local time zone, as "YYYY-MM-DD". */
export function localToday(now = new Date()) {
  return isoDate(now);
}

/**
 * Preview of a manual contract's status from the dates typed in a form, using the same order as
 * the server rule (cms_active is always empty for manual contracts):
 * no dates, none; end before today, expired; start after today, upcoming; end within the next
 * 30 days, expiring; otherwise active.
 *
 * Display only. The browser date can differ from the server date by a day around midnight; lists
 * always show the status the server saved.
 *
 * @param {string} start "YYYY-MM-DD" or empty
 * @param {string} end "YYYY-MM-DD" or empty
 * @param {string} [today] "YYYY-MM-DD", defaults to the browser's local date
 */
export function contractStatusFor(start, end, today = localToday()) {
  const s = start ? String(start).slice(0, 10) : '';
  const e = end ? String(end).slice(0, 10) : '';
  if (!s && !e) return 'none';

  if (e && e < today) return 'expired';
  if (s && s > today) return 'upcoming';

  if (e) {
    const [y, m, d] = today.split('-').map(Number);
    const windowEnd = isoDate(new Date(y, m - 1, d + EXPIRING_WINDOW_DAYS));
    if (e <= windowEnd) return 'expiring';
  }
  return 'active';
}

/** Where an item came from (machines.source), as a Title Case badge. */
export const ITEM_SOURCE_LABEL = {
  manual: 'Manual',
  cms: 'CMS',
  crms: 'CRMS',
  seed: 'System',
};

export const ITEM_SOURCE_VARIANT = {
  manual: 'medium-success',
  cms: 'medium-info',
  crms: 'medium-violet',
  seed: 'medium-muted',
};

/** Why an item that is not manual cannot be edited here. */
export const ITEM_SOURCE_NOTE = {
  cms: 'Managed by CMS',
  crms: 'Managed by CRMS',
  seed: 'System starter software',
};

export function itemSourceLabel(source) {
  return ITEM_SOURCE_LABEL[source] || ITEM_SOURCE_LABEL.crms;
}

export function itemSourceVariant(source) {
  return ITEM_SOURCE_VARIANT[source] || ITEM_SOURCE_VARIANT.crms;
}

/** Only hand made items can be edited or deleted by a Super Admin. */
export function isManualItem(item) {
  return item?.source === 'manual';
}

export function itemSourceNote(source) {
  return ITEM_SOURCE_NOTE[source] || ITEM_SOURCE_NOTE.crms;
}
