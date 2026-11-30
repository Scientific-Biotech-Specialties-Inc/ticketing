import { ticketClient } from '@/services/ticketService';
import { storeOrganizationSection, clearOrganizationDetailCache } from '@/services/organizationDetailCache';

/**
 * Super Admin Customers page API (ticket-service). The browser only talks to ticket-service;
 * ticket-service asks customer-service for hospitals and accounts.
 */

/** One page of customer items. Params: search, type, contract_status, branch_id, page, per_page. */
export const listCustomers = async (params = {}) => {
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== 'all')
  );
  const response = await ticketClient.get('/superadmin/customers', { params: clean });
  return {
    rows: response.data?.data || [],
    meta: response.data?.meta || { total: 0, page: 1, per_page: clean.per_page || 10 },
  };
};

/** Hospitals matching the typed text (normalized match on the server), up to 20. */
export const searchOrganizations = async (search, { limit = 20, signal } = {}) => {
  const response = await ticketClient.get('/superadmin/customers/organizations', {
    params: { search, limit },
    signal,
  });
  return response.data?.data || [];
};

/** Does this email already have an account, and does the chosen hospital already have logins? */
export const checkCustomer = async (payload) => {
  const response = await ticketClient.post('/superadmin/customers/check', payload);
  return response.data;
};

/** Create the item, plus the account when mode is "new". Throws on 409 with `code` in the body. */
export const createCustomerItem = async (payload) => {
  const response = await ticketClient.post('/superadmin/customers', payload);
  clearOrganizationDetailCache();
  return response.data;
};

/**
 * One page of hospitals (one row per hospital). Params: search, branch_id, page, per_page, and
 * status ('active' default, 'inactive' for deactivated hospitals, 'all').
 */
export const listDirectory = async ({ status, ...params } = {}) => {
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== 'all')
  );
  // "all" is a real status value here, unlike the branch filter's "all".
  if (status) clean.status = status;
  const response = await ticketClient.get('/superadmin/customers/directory', { params: clean });
  return {
    rows: response.data?.data || [],
    meta: response.data?.meta || { total: 0, page: 1, per_page: clean.per_page || 10 },
  };
};

/** Drawer header for one hospital. */
export const getOrganization = async (organizationId) => {
  const response = await ticketClient.get(`/superadmin/customers/organizations/${organizationId}`);
  return response.data;
};

/** Every item of the hospital. Returns { data, directory_available }. */
export const getOrganizationEquipment = async (organizationId) => {
  const response = await ticketClient.get(`/superadmin/customers/organizations/${organizationId}/equipment`);
  const result = { data: response.data?.data || [], directoryAvailable: response.data?.directory_available !== false };
  storeOrganizationSection('equipment', organizationId, result);
  return result;
};

/** Contracts the hospital owns or that cover its items. */
export const getOrganizationContracts = async (organizationId) => {
  const response = await ticketClient.get(`/superadmin/customers/organizations/${organizationId}/contracts`);
  const rows = response.data?.data || [];
  storeOrganizationSection('contracts', organizationId, rows);
  return rows;
};

/** Every login of the hospital with its ticket count. */
export const getOrganizationUsers = async (organizationId) => {
  const response = await ticketClient.get(`/superadmin/customers/organizations/${organizationId}/users`);
  const rows = response.data?.data || [];
  storeOrganizationSection('users', organizationId, rows);
  return rows;
};

/** Create a manual contract. Body: organization_id, contract_code, branch_id, start_date, end_date, machine_ids. */
export const createContract = async (payload) => {
  const response = await ticketClient.post('/superadmin/contracts', payload);
  clearOrganizationDetailCache();
  return response.data;
};

/** Edit a manual contract (CMS contracts answer 409 cms_contract_read_only). */
export const updateContract = async (contractId, payload) => {
  const response = await ticketClient.patch(`/superadmin/contracts/${contractId}`, payload);
  clearOrganizationDetailCache();
  return response.data;
};

export const deleteContract = async (contractId) => {
  await ticketClient.delete(`/superadmin/contracts/${contractId}`);
  clearOrganizationDetailCache();
};

/** Replace the full set of items a manual contract covers. */
export const setContractItems = async (contractId, machineIds) => {
  const response = await ticketClient.put(`/superadmin/contracts/${contractId}/items`, { machine_ids: machineIds });
  clearOrganizationDetailCache();
  return response.data;
};

/**
 * Deactivate (active=false, a soft delete) or reactivate a hospital. CMS hospitals answer 409
 * cms_hospital when deactivated.
 */
export const setOrganizationStatus = async (organizationId, active) => {
  const response = await ticketClient.patch(`/superadmin/customers/organizations/${organizationId}/status`, { active });
  clearOrganizationDetailCache();
  return response.data;
};

/**
 * Permanently delete a deactivated, hand made hospital with no items, contracts or tickets, along
 * with its logins. Refusals answer 409 with `code` and `delete_blockers`.
 */
export const deleteOrganization = async (organizationId) => {
  const response = await ticketClient.delete(`/superadmin/customers/organizations/${organizationId}`);
  clearOrganizationDetailCache();
  return response.data;
};

/** Deactivate (active=false) or reactivate one customer login. */
export const setAccountStatus = async (clientId, active) => {
  const response = await ticketClient.patch(`/superadmin/customers/accounts/${clientId}/status`, { active });
  clearOrganizationDetailCache();
  return response.data;
};

/**
 * Edit a hand made item. Send only changed fields; send both contract dates as null to remove the
 * contract. Returns the updated row. Throws on 409 (item_read_only, serial_locked, serial_taken,
 * code_taken) with `code` in the body.
 */
export const updateItem = async (machineId, payload) => {
  const response = await ticketClient.patch(`/superadmin/customers/items/${machineId}`, payload);
  clearOrganizationDetailCache();
  return response.data;
};

/** Delete a hand made item with no tickets (409 item_has_tickets otherwise). */
export const deleteItem = async (machineId) => {
  await ticketClient.delete(`/superadmin/customers/items/${machineId}`);
  clearOrganizationDetailCache();
};
