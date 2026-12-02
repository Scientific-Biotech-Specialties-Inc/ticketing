/**
 * Date range and branch scope for the Super Admin overview, kept in the URL query string
 * (?branch=all&range=7d, or ?range=custom&from=2026-11-01&to=2026-11-27) so a view can be shared and
 * survives a refresh.
 */

export const RANGE_OPTIONS = [
  { id: 'today', label: 'Today', days: 1, preset: 'today', longLabel: 'Today' },
  { id: '7d', label: '7 Days', days: 7, preset: 'last_7_days', longLabel: 'Last 7 Days' },
  { id: '30d', label: '30 Days', days: 30, preset: 'last_30_days', longLabel: 'Last 30 Days' },
  { id: '90d', label: '90 Days', days: 90, preset: 'last_90_days', longLabel: 'Last 90 Days' },
  { id: 'custom', label: 'Custom', days: null, preset: 'custom', longLabel: 'Custom Range' },
];

export const DEFAULT_RANGE_ID = '7d';
export const ALL_BRANCHES = 'all';

/** Older period names (labels and preset keys) that still arrive through saved links. */
const LEGACY_RANGE_IDS = {
  today: 'today',
  'this week': '7d',
  this_week: '7d',
  'last 7 days': '7d',
  last_7_days: '7d',
  'this month': '30d',
  this_month: '30d',
  'last 30 days': '30d',
  last_30_days: '30d',
  'last 90 days': '90d',
  last_90_days: '90d',
  'custom range': 'custom',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeRangeId(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (RANGE_OPTIONS.some((o) => o.id === raw)) return raw;
  return LEGACY_RANGE_IDS[raw] ?? DEFAULT_RANGE_ID;
}

export function getRangeOption(id) {
  return RANGE_OPTIONS.find((o) => o.id === id) ?? RANGE_OPTIONS.find((o) => o.id === DEFAULT_RANGE_ID);
}

/**
 * Reads { rangeId, from, to, branches } from URLSearchParams. `branches` is an array so a multi select
 * can be added later; an empty array means all branches.
 */
export function readDashboardParams(searchParams) {
  let rangeId = normalizeRangeId(searchParams.get('range'));
  let from = searchParams.get('from') || '';
  let to = searchParams.get('to') || '';

  if (rangeId === 'custom') {
    if (!ISO_DATE.test(from) || !ISO_DATE.test(to) || from > to) {
      rangeId = DEFAULT_RANGE_ID;
      from = '';
      to = '';
    }
  } else {
    from = '';
    to = '';
  }

  const branchParam = (searchParams.get('branch') || ALL_BRANCHES).trim();
  const branches = branchParam.toLowerCase() === ALL_BRANCHES
    ? []
    : branchParam.split(',').map((b) => b.trim()).filter(Boolean);

  return { rangeId, from, to, branches };
}

/** Writes the state back into a fresh URLSearchParams, keeping unrelated keys. */
export function writeDashboardParams(current, { rangeId, from, to, branches }) {
  const next = new URLSearchParams(current);
  next.set('branch', branches && branches.length > 0 ? branches.join(',') : ALL_BRANCHES);
  next.set('range', rangeId);
  if (rangeId === 'custom' && from && to) {
    next.set('from', from);
    next.set('to', to);
  } else {
    next.delete('from');
    next.delete('to');
  }
  return next;
}

/** Query parameters for GET /superadmin/system-dashboard. */
export function toDashboardApiParams({ rangeId, from, to, branches }) {
  const params = {};
  if (rangeId === 'custom') {
    params.preset = 'custom';
    params.date_from = from;
    params.date_to = to;
  } else {
    params.preset = getRangeOption(rangeId).preset;
  }
  // The endpoint takes one branch today; the array keeps the state ready for several.
  if (branches && branches.length > 0) params.branch = branches[0];
  return params;
}

const shortDate = (iso) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** "Nov 1 – Nov 27" for a custom range. */
export function formatCustomRangeLabel(from, to) {
  if (!from || !to) return 'Custom';
  return `${shortDate(from)} – ${shortDate(to)}`;
}

/** Human label for the period, used in exports ("Last 7 Days", "Nov 1 – Nov 27"). */
export function describeRange({ rangeId, from, to }) {
  if (rangeId === 'custom') return formatCustomRangeLabel(from, to);
  return getRangeOption(rangeId).longLabel;
}

/** Number of days the range covers (inclusive), or null when unknown. */
export function rangeLengthDays({ rangeId, from, to }) {
  if (rangeId === 'custom') {
    if (!from || !to) return null;
    const ms = new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`);
    return Math.round(ms / 86400000) + 1;
  }
  return getRangeOption(rangeId).days;
}

/** "previous day", "previous 7 days", ... for the period-over-period comparison. */
export function previousPeriodLabel(range) {
  const days = rangeLengthDays(range);
  if (!days) return 'previous period';
  return days === 1 ? 'previous day' : `previous ${days} days`;
}
