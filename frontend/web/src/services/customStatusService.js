import { ticketClient } from '@/services/ticketService';

/**
 * Custom ticket statuses (ticket-service). A custom status is a label on top of a system status
 * ("works like" On Hold or In Progress). Transition rules refer to it by its key "custom:<id>",
 * never by name, so renames never break a rule.
 */

export const CUSTOM_STATUS_KEY_PREFIX = 'custom:';
export const CUSTOM_STATUS_LIMIT = 20;

export const customStatusKey = (id) => `${CUSTOM_STATUS_KEY_PREFIX}${id}`;
export const isCustomStatusKey = (value) => typeof value === 'string' && value.startsWith(CUSTOM_STATUS_KEY_PREFIX);

export const BASE_STATE_LABELS = {
  on_hold: 'On Hold',
  in_progress: 'In Progress',
};

/** Superadmin list, each row with its open ticket count. */
export const listCustomStatuses = async ({ includeArchived = false } = {}) => {
  const response = await ticketClient.get('/superadmin/custom-statuses', {
    params: includeArchived ? { include_archived: 1 } : {},
  });
  return response.data?.data || [];
};

/** Create: { name, color_code, base_state, sort_order? }. Returns { data, transitions }. */
export const createCustomStatus = async (payload) => {
  const response = await ticketClient.post('/superadmin/custom-statuses', payload);
  clearActiveCustomStatusCache();
  return response.data;
};

/** Rename, recolor or reorder. The base cannot change. */
export const updateCustomStatus = async (id, payload) => {
  const response = await ticketClient.put(`/superadmin/custom-statuses/${Number(id)}`, payload);
  clearActiveCustomStatusCache();
  return response.data?.data;
};

/** Full ordered list of active ids. */
export const reorderCustomStatuses = async (ids) => {
  const response = await ticketClient.put('/superadmin/custom-statuses/order', { ids: ids.map(Number) });
  clearActiveCustomStatusCache();
  return response.data?.data || [];
};

/** Archives it: open tickets drop back to the plain base status. Returns { archived, tickets_cleared }. */
export const archiveCustomStatus = async (id) => {
  const response = await ticketClient.delete(`/superadmin/custom-statuses/${Number(id)}`);
  clearActiveCustomStatusCache();
  return response.data;
};

/**
 * Reset the Transition Matrix through ticket-service, which restores the system rules and then
 * copies each active custom status column from its base again.
 */
export const resetTransitionsWithCustomStatuses = async () => {
  const response = await ticketClient.post('/superadmin/transitions/reset');
  return response.data?.value || response.data?.transitions || response.data;
};

let activeCache = null;
let activeCacheAt = 0;
const ACTIVE_TTL_MS = 60 * 1000;

/**
 * Active custom statuses for staff pickers, cached briefly in memory:
 * { statuses: [{id, name, color_code, base_state, sort_order}], allowedFrom: { "<state>": [ids] } }.
 */
export const getActiveCustomStatuses = async ({ force = false } = {}) => {
  if (!force && activeCache && Date.now() - activeCacheAt < ACTIVE_TTL_MS) {
    return activeCache;
  }
  const response = await ticketClient.get('/custom-statuses');
  activeCache = {
    statuses: response.data?.data || [],
    allowedFrom: response.data?.allowed_from || {},
  };
  activeCacheAt = Date.now();
  return activeCache;
};

export function clearActiveCustomStatusCache() {
  activeCache = null;
  activeCacheAt = 0;
}

/** Switch the label inside the ticket's base, or clear it with null. */
export const changeTicketCustomStatus = async (ticketId, customStatusId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/custom-status`, {
    custom_status_id: customStatusId === null || customStatusId === undefined ? null : Number(customStatusId),
  });
  return response.data;
};

/**
 * The custom statuses a ticket may move into from its current state (e.g. "On Hold/Pending"),
 * limited to one base when given. `active` is the getActiveCustomStatuses() result.
 */
export const allowedCustomStatuses = (active, state, baseState) => {
  const allowedIds = new Set((active?.allowedFrom?.[state] || []).map(Number));
  return (active?.statuses || []).filter(
    (s) => (!baseState || s.base_state === baseState) && allowedIds.has(Number(s.id))
  );
};

/**
 * The ticket's state name as the Transition Matrix knows it, from a ticket payload.
 */
export const ticketMatrixState = (ticket) => {
  const statusId = Number(ticket?.ticket_status_ID ?? ticket?.ticket_status_id ?? 0);
  const owner = ticket?.in_progress_owner;
  if (statusId === 1) return 'Open';
  if (statusId === 10) return 'Assigned';
  if (statusId === 11 || statusId === 7) return 'On Hold/Pending';
  if (statusId === 2) {
    return owner === 'cs' ? 'In Progress (CS-owned)' : 'In Progress (Employee-owned)';
  }
  if (ticket?.state) return ticket.state;

  // Rows without a status id: fall back to the system status name.
  const text = String(ticket?.status || '').toLowerCase();
  if (text === 'open') return 'Open';
  if (text === 'pending assignment') return 'Assigned';
  if (text === 'on hold' || text === 'pending') return 'On Hold/Pending';
  if (text === 'in progress') {
    if (owner === 'cs') return 'In Progress (CS-owned)';
    if (owner === 'employee') return 'In Progress (Employee-owned)';
    const assigned = ticket?.assigned_to || (Array.isArray(ticket?.assigned) && ticket.assigned.length > 0);
    return assigned ? 'In Progress (Employee-owned)' : 'In Progress (CS-owned)';
  }
  return null;
};
