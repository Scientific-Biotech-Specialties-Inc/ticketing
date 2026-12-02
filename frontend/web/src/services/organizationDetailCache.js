/**
 * Short lived in-memory cache for the hospital detail modal tabs (equipment, contracts, users).
 *
 * The modal mounts only the active tab, so without this every tab switch refetches and flashes a
 * skeleton. The service layer writes here after a successful fetch and clears everything after any
 * write, so edits always show fresh data; tabs read synchronously to render cached rows on mount.
 */

const TTL_MS = 60 * 1000;
const entries = new Map();

const keyFor = (section, organizationId) => `${section}:${organizationId}`;

/** Fresh cached value for one tab of one hospital, or undefined. */
export const peekOrganizationSection = (section, organizationId) => {
  const entry = entries.get(keyFor(section, organizationId));
  if (!entry) return undefined;
  if (Date.now() - entry.at > TTL_MS) {
    entries.delete(keyFor(section, organizationId));
    return undefined;
  }
  return entry.value;
};

export const storeOrganizationSection = (section, organizationId, value) => {
  entries.set(keyFor(section, organizationId), { value, at: Date.now() });
};

/** Drop every cached tab. Called after any write, since one edit can touch several tabs. */
export const clearOrganizationDetailCache = () => {
  entries.clear();
};
