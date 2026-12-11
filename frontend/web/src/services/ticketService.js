import axios from 'axios';
import axiosInstance from '@/api/axiosInstance';
import { TICKET_API_URL, EMPLOYEE_API_URL, AUTH_ENDPOINTS, AI_API_URL, NOTIFICATION_API_URL, ANALYTICS_API_URL } from '@/config/api.config';
import tokenStore from '@/auth/tokenStore';
import { refreshAccessToken } from '@/auth/refreshSession';
import { syncPriorityColorMap } from '@/utils/priorityColor';

const ticketClient = axios.create({
  baseURL: TICKET_API_URL,
  withCredentials: true,
  headers: {
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  },
});

// Spec 0050: reporting endpoints (predictive insights, ETL sync, and later performance and reports) live in
// analytics-service. Same headers and the same token, refresh and error handling as ticketClient.
const analyticsClient = axios.create({
  baseURL: ANALYTICS_API_URL,
  withCredentials: true,
  headers: {
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  },
});

const getStoredClientId = () => {
  for (const key of ['user', 'auth_user']) {
    for (const store of [sessionStorage, localStorage]) {
      try {
        const raw = store.getItem(key);
        if (!raw) continue;
        const u = JSON.parse(raw);
        const cid = u?.client_ID || u?.client_id || u?.id || u?.emp_id;
        if (cid) return cid;
      } catch {
        // ignore
      }
    }
  }
  return null;
};

/** Bearer token on every request; on a 401, refresh once and retry, else sign out (shared by ticketClient and analyticsClient). */
const attachTicketInterceptors = (client) => {
  client.interceptors.request.use((config) => {
    const token = tokenStore.getToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // Spec 0034: identity comes only from the verified token. No X-Client-Id or X-User-Id headers.
    return config;
  });

  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config;
      if (
        error.response?.status === 401 &&
        originalRequest &&
        !originalRequest._retry
      ) {
        originalRequest._retry = true;
        const refreshed = await refreshAccessToken();
        const currentToken = tokenStore.getToken();
        if (refreshed && currentToken) {
          originalRequest.headers.Authorization = `Bearer ${currentToken}`;
          return client(originalRequest);
        }

        tokenStore.clearToken();
        sessionStorage.removeItem('user');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('auth:unauthorized'));
        }
      }

      return Promise.reject(error);
    }
  );
};

attachTicketInterceptors(ticketClient);

// Shared with feature service modules that call ticket-service with the same auth handling.
export { ticketClient };
attachTicketInterceptors(analyticsClient);

const employeeClient = axios.create({
  baseURL: EMPLOYEE_API_URL || '/api/ticketing/employee',
  withCredentials: true,
  headers: {
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  },
});

employeeClient.interceptors.request.use((config) => {
  const token = tokenStore.getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

employeeClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (
      error.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry
    ) {
      originalRequest._retry = true;
      const refreshed = await refreshAccessToken();
      const currentToken = tokenStore.getToken();
      if (refreshed && currentToken) {
        originalRequest.headers.Authorization = `Bearer ${currentToken}`;
        return employeeClient(originalRequest);
      }

      tokenStore.clearToken();
      sessionStorage.removeItem('user');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('auth:unauthorized'));
      }
    }

    return Promise.reject(error);
  }
);

// Notification bell API (notification-service owns the notifications table and its read routes).
const notificationClient = axios.create({
  baseURL: NOTIFICATION_API_URL || '/api/ticketing/notification',
  withCredentials: true,
  headers: {
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  },
});

notificationClient.interceptors.request.use((config) => {
  const token = tokenStore.getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

notificationClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (
      error.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry
    ) {
      originalRequest._retry = true;
      const refreshed = await refreshAccessToken();
      const currentToken = tokenStore.getToken();
      if (refreshed && currentToken) {
        originalRequest.headers.Authorization = `Bearer ${currentToken}`;
        return notificationClient(originalRequest);
      }

      tokenStore.clearToken();
      sessionStorage.removeItem('user');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('auth:unauthorized'));
      }
    }

    return Promise.reject(error);
  }
);

const attachmentClient = axios.create({
  baseURL: '/api/ticketing/attachment',
  withCredentials: true,
  headers: {
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'application/json',
  },
});

attachmentClient.interceptors.request.use((config) => {
  const token = tokenStore.getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export const uploadAttachments = async (files, isProof = false) => {
  if (!files || files.length === 0) return [];
  const formData = new FormData();
  files.forEach((file) => {
    formData.append('attachments[]', file);
  });
  if (isProof) {
    formData.append('is_proof', 'true');
  }

  const response = await attachmentClient.post('/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  return response.data?.attachments ?? [];
};

export const getTicketAttachments = async (ticketId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  if (!numericId) return [];
  try {
    const res = await attachmentClient.get(`/attachments?ticket_id=${numericId}`);
    return res.data?.attachments || [];
  } catch (err) {
    console.warn(`Failed to fetch attachments for ticket ${ticketId}:`, err);
    return [];
  }
};

const processPayloadAndUpload = async (payload, isProof = false) => {
  let files = [];
  let existingAttachmentIds = [];
  let fields = {};

  if (payload instanceof FormData) {
    for (const [key, value] of payload.entries()) {
      if (key === 'attachments[]' || key === 'attachments') {
        if (value instanceof File || value instanceof Blob) {
          files.push(value);
        } else if (value !== null && value !== undefined && value !== '') {
          const num = Number(value);
          if (!isNaN(num) && num > 0) existingAttachmentIds.push(num);
        }
      } else if (key === 'file' && value) {
        if (value instanceof File || value instanceof Blob) {
          files.push(value);
        }
      } else {
        fields[key] = value;
      }
    }
  } else if (payload && typeof payload === 'object') {
    fields = { ...payload };
    const rawAttachments = Array.isArray(payload.attachments)
      ? payload.attachments
      : payload.attachments !== undefined && payload.attachments !== null
      ? [payload.attachments]
      : [];

    rawAttachments.forEach((item) => {
      if (item instanceof File || item instanceof Blob) {
        files.push(item);
      } else if (item !== null && item !== undefined && item !== '') {
        const num = Number(item);
        if (!isNaN(num) && num > 0) existingAttachmentIds.push(num);
      }
    });
    delete fields.attachments;

    if (payload.file) {
      if (payload.file instanceof File || payload.file instanceof Blob) {
        files.push(payload.file);
      }
      delete fields.file;
    }
  } else {
    return payload;
  }

  let uploadedIds = [];
  if (files.length > 0) {
    const uploaded = await uploadAttachments(files, isProof);
    uploadedIds = (uploaded || []).map((a) => a.id || a.attachment_ID).filter(Boolean);
  }

  fields.attachments = [...existingAttachmentIds, ...uploadedIds];

  return fields;
};

let optionsCache = null;
let optionsCacheAt = 0;
let optionsInFlight = null;
const OPTIONS_CACHE_TTL_MS = 5 * 60 * 1000;

let dashboardCache = null;
let dashboardCacheAt = 0;
let dashboardInFlight = null;
const DASHBOARD_CACHE_TTL_MS = 30 * 1000;
const CUSTOMER_TICKET_OVERRIDES_KEY = 'customer_ticket_overrides';
const CUSTOMER_TICKET_DETAILS_KEY = 'customer_ticket_details';

let csDashboardCache = null;
let csDashboardCacheAt = 0;
let csDashboardInFlight = null;
const CS_DASHBOARD_CACHE_TTL_MS = 15 * 1000;

export const CS_TICKET_REFRESH_EVENT = 'cs:tickets-changed';

const notifyCsTicketRefresh = () => {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(new Event(CS_TICKET_REFRESH_EVENT));
};

let incomingTicketsCache = null;
let incomingTicketsCacheAt = 0;
let incomingTicketsInFlight = null;
const INCOMING_TICKETS_CACHE_TTL_MS = 10 * 1000;

let employeesCache = {};
let employeesCacheAt = {};
let employeesInFlight = {};
const EMPLOYEES_CACHE_TTL_MS = 5 * 60 * 1000;

let departmentsCache = null;
let departmentsCacheAt = 0;
let departmentsInFlight = null;
const DEPARTMENTS_CACHE_TTL_MS = 5 * 60 * 1000;

let employeeTicketsCache = {};
let employeeTicketsCacheAt = {};
let employeeTicketsInFlight = {};
const EMPLOYEE_TICKETS_CACHE_TTL_MS = 30 * 1000;

export const clearEmployeeTicketsCache = () => {
  employeeTicketsCache = {};
  employeeTicketsCacheAt = {};
  employeeTicketsInFlight = {};
  clearTicketDetailsCache();
};

const isCacheFresh = () => optionsCache && (Date.now() - optionsCacheAt) < OPTIONS_CACHE_TTL_MS;
const isDashboardCacheFresh = () => dashboardCache && (Date.now() - dashboardCacheAt) < DASHBOARD_CACHE_TTL_MS;

const readJsonStore = (key, fallback) => {
  if (typeof window === 'undefined') return fallback;

  try {
    return JSON.parse(window.localStorage.getItem(key) || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
};

const writeJsonStore = (key, value) => {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(key, JSON.stringify(value));
};

const getTicketOverrides = () => readJsonStore(CUSTOMER_TICKET_OVERRIDES_KEY, {});
const getLocalTicketDetailsStore = () => readJsonStore(CUSTOMER_TICKET_DETAILS_KEY, {});

const normalizeCustomerTicket = (ticket = {}) => {
  const overrides = getTicketOverrides()[ticket.id] || {};
  const details = getLocalTicketDetailsStore()[ticket.id] || {};
  // The server status wins: a stale browser override (legacy local store) must never hide or
  // relabel a ticket the backend reports, e.g. an In Progress ticket.
  const status = ticket.status || overrides.status || 'Open';
  const now = new Date().toISOString();
  const assigned_to = ticket.assigned_to || details.assigned_to || null;

  const equipment_type = ticket.equipment_type || ticket.equipmentType || details.equipment_type || details.equipmentType || null;
  const assigned_employee =
    ticket.assigned_employee ||
    ticket.assigned_employee_name ||
    ticket.assigned_to_name ||
    (Array.isArray(ticket.assigned_employees) && ticket.assigned_employees[0]?.name ? ticket.assigned_employees[0].name : null) ||
    details.assigned_employee ||
    (typeof assigned_to === 'string' && assigned_to.trim() && assigned_to.trim().toLowerCase() !== 'unassigned' ? assigned_to : null);

  return {
    ...ticket,
    ticket_ID: ticket.ticket_ID || details.ticket_ID || Number(String(ticket.id || '').replace(/\D/g, '')) || null,
    id: ticket.id,
    title: ticket.title || details.title || 'Untitled ticket',
    category: ticket.category || details.category || 'General',
    priority: ticket.priority || details.priority || 'Medium',
    status,
    machine_ID: ticket.machine_ID || details.machine_ID || null,
    machine_name: ticket.machine_name || details.machine_name || null,
    equipment: ticket.equipment || details.equipment || 'Unspecified equipment',
    equipment_type,
    equipmentType: equipment_type,
    description: ticket.description || details.description || '',
    date_created: ticket.date_created || details.date_created || now,
    last_updated: overrides.last_updated || ticket.last_updated || details.last_updated || ticket.date_created || now,
    can_discard: typeof ticket.can_cancel === 'boolean' ? ticket.can_cancel : status === 'Open' && !assigned_to,
    assigned_to,
    assigned_employee,
    assigned_employee_name: assigned_employee,
    assigned_to_name: ticket.assigned_to_name || assigned_employee,
    resolved_at: ticket.resolved_at || details.resolved_at || null,
    closed_at: ticket.closed_at || details.closed_at || null,
    remarks: ticket.remarks || details.remarks || [],
    remarks_history: ticket.remarks_history || details.remarks_history || [],
  };
};

export const saveCustomerTicketDetail = (ticket = {}) => {
  if (!ticket.id) return;

  const details = getLocalTicketDetailsStore();
  details[ticket.id] = {
    ...(details[ticket.id] || {}),
    ...ticket,
    last_updated: ticket.last_updated || new Date().toISOString(),
  };
  writeJsonStore(CUSTOMER_TICKET_DETAILS_KEY, details);
};

/** Cancels a ticket. Customer Service and admins must pass a reason; customers may omit it. */
export const discardCustomerTicket = async (ticketId, reason = '', expectedUpdatedAt = null) => {
  const trimmed = String(reason || '').trim();
  const body = {};
  if (trimmed) body.reason = trimmed;
  if (expectedUpdatedAt) body.expected_updated_at = expectedUpdatedAt;
  const response = await ticketClient.delete(`/tickets/${ticketId}`, Object.keys(body).length > 0 ? { data: body } : undefined);
  return response.data;
};

export const cancelTicket = discardCustomerTicket;

// Spec 3.1: last recorded CMS equipment sync state. Never calls the CMS itself.
export const getCmsSyncStatus = async () => {
  const response = await ticketClient.get('/integrations/cms/status');
  return response.data;
};

// Spec 3.1: Admin / SuperAdmin "Sync now". Resolves with the outcome even when the CMS is down.
export const triggerCmsSync = async () => {
  try {
    const response = await ticketClient.post('/integrations/cms/sync');
    return response.data;
  } catch (error) {
    if (error?.response?.data) return error.response.data;
    throw error;
  }
};

const fetchTicketFormOptions = async () => {
  const response = await ticketClient.get('/ticket-form-options');
  optionsCache = response.data;
  optionsCacheAt = Date.now();
  if (Array.isArray(response.data?.ticket_priorities)) {
    syncPriorityColorMap(response.data.ticket_priorities);
  }
  return response.data;
};

export const getTicketFormOptions = async ({ forceRefresh = false } = {}) => {
  if (!forceRefresh && isCacheFresh()) {
    return optionsCache;
  }

  if (!forceRefresh && optionsInFlight) {
    return optionsInFlight;
  }

  optionsInFlight = fetchTicketFormOptions().finally(() => {
    optionsInFlight = null;
  });

  return optionsInFlight;
};

export const prefetchTicketFormOptions = async () => getTicketFormOptions();

export const getCachedTicketFormOptions = () => {
  if (!isCacheFresh()) {
    return null;
  }

  return optionsCache;
};

export const clearTicketFormOptionsCache = () => {
  optionsCache = null;
  optionsCacheAt = 0;
  optionsInFlight = null;
};

const fetchCustomerDashboard = async ({ createdBy = 1, limit = 5, forceRefresh = false, ...filters } = {}) => {
  const params = {
    created_by: createdBy,
    limit,
    ...filters,
  };
  // Realtime refreshes skip the server's short cache so a status change shows right away.
  if (forceRefresh) params.forceRefresh = true;
  const response = await ticketClient.get('/customer-dashboard', { params });

  const hasFilters = Object.values(filters).some((v) => v !== undefined && v !== '' && v !== null);
  if (!hasFilters) {
    dashboardCache = response.data;
    dashboardCacheAt = Date.now();
  }
  return response.data;
};

export const getCustomerDashboard = async ({ createdBy = 1, limit = 5, forceRefresh = false, ...filters } = {}) => {
  const hasFilters = Object.values(filters).some((v) => v !== undefined && v !== '' && v !== null);
  if (!hasFilters && !forceRefresh && isDashboardCacheFresh()) {
    return dashboardCache;
  }

  if (!hasFilters && !forceRefresh && dashboardInFlight) {
    return dashboardInFlight;
  }

  const promise = fetchCustomerDashboard({ createdBy, limit, forceRefresh, ...filters }).finally(() => {
    if (!hasFilters) dashboardInFlight = null;
  });

  if (!hasFilters) dashboardInFlight = promise;
  return promise;
};

export const getCustomerTickets = async ({ createdBy = 1, limit = 20, forceRefresh = false, ...filters } = {}) => {
  const data = await getCustomerDashboard({ createdBy, limit, forceRefresh, ...filters });
  return (data?.recent_tickets || []).map(normalizeCustomerTicket);
};

export const getCustomerFilterOptions = async (createdBy = 1) => {
  const response = await ticketClient.get('/customer/filter-options', {
    params: { created_by: createdBy },
  });
  if (Array.isArray(response.data?.priorities)) {
    syncPriorityColorMap(response.data.priorities);
  }
  return response.data;
};

export const getCSFilterOptions = async () => {
  const response = await ticketClient.get('/cs/filter-options');
  return response.data;
};

export const saveTicketDraft = async (data) => {
  let uploadedAttachments = [];
  if (data.attachments && data.attachments.length > 0) {
    const rawFiles = data.attachments.filter((f) => typeof File !== 'undefined' && f instanceof File);
    const existing = data.attachments.filter((f) => !(typeof File !== 'undefined' && f instanceof File));
    if (rawFiles.length > 0) {
      const uploaded = await uploadAttachments(rawFiles);
      uploadedAttachments = [...existing, ...uploaded];
    } else {
      uploadedAttachments = existing;
    }
  }

  const payload = {
    draft_id: data.id || data.draft_id || undefined,
    title: data.title ?? '',
    description: data.description ?? '',
    machine_ID: data.machine_ID || undefined,
    equipment_name: data.equipment_name,
    problem_category_ID: data.problem_category_ID || undefined,
    priority_ID: data.priority_ID || undefined,
    attachments: uploadedAttachments,
  };

  const response = await ticketClient.post('/tickets/draft', payload);
  return response.data;
};

export const getTicketDrafts = async () => {
  try {
    const response = await ticketClient.get('/tickets/drafts');
    return response.data?.drafts ?? [];
  } catch (error) {
    if (error.response?.status === 401) {
      return [];
    }
    throw error;
  }
};

export const getTicketDraft = async (id) => {
  const response = await ticketClient.get(`/tickets/drafts/${id}`);
  return response.data?.draft ?? response.data;
};

export const deleteTicketDraft = async (id) => {
  const response = await ticketClient.delete(`/tickets/drafts/${id}`);
  return response.data;
};

export const getNotificationPreferences = async () => {
  const response = await axiosInstance.get('/notification-preferences');
  return response.data;
};

export const updateNotificationPreferences = async (preferences) => {
  const response = await axiosInstance.put('/notification-preferences', preferences);
  return response.data;
};

export const clearCustomerDashboardCache = () => {
  dashboardCache = null;
  dashboardCacheAt = 0;
  dashboardInFlight = null;
};

const fetchCSDashboard = async ({ limit = 10 } = {}) => {
  const response = await ticketClient.get('/cs-dashboard', {
    params: { limit },
  });

  csDashboardCache = response.data;
  csDashboardCacheAt = Date.now();
  return response.data;
};

const fetchIncomingTickets = async ({ limit = 50, page = 1, forceRefresh = false, ...filters } = {}) => {
  const params = { limit, page, ...filters };
  if (forceRefresh) {
    params.forceRefresh = true;
  }
  const response = await ticketClient.get('/cs-incoming', { params });
  const data = response.data?.incoming_tickets ?? [];
  const pagination = response.data?.pagination ?? null;
  const slaSummary = response.data?.sla_summary ?? null;

  const hasFilters = Object.values(filters).some((v) => v !== undefined && v !== '' && v !== null);
  if (!hasFilters) {
    incomingTicketsCache = { list: data, pagination, slaSummary };
    incomingTicketsCacheAt = Date.now();
  }
  return { list: data, pagination, slaSummary };
};

export const getCSIncomingTickets = async ({ limit = 50, page = 1, paginate = false, forceRefresh = false, ...filters } = {}) => {
  const hasFilters = Object.values(filters).some((v) => v !== undefined && v !== '' && v !== null);
  let result = { list: [], pagination: null, slaSummary: null };
  try {
    if (!hasFilters && !forceRefresh && incomingTicketsCache && (Date.now() - incomingTicketsCacheAt) < INCOMING_TICKETS_CACHE_TTL_MS) {
      result = incomingTicketsCache;
    } else if (!hasFilters && !forceRefresh && incomingTicketsInFlight) {
      result = await incomingTicketsInFlight;
    } else {
      const promise = fetchIncomingTickets({ limit, page, forceRefresh, ...filters }).finally(() => {
        if (!hasFilters) incomingTicketsInFlight = null;
      });
      if (!hasFilters) incomingTicketsInFlight = promise;
      result = await promise;
    }
  } catch (e) {
    console.warn("Failed to fetch incoming tickets from service:", e);
    throw e;
  }

  const rawList = Array.isArray(result) ? result : (result?.list ?? []);
  const pagination = Array.isArray(result) ? null : (result?.pagination ?? null);
  const slaSummary = Array.isArray(result) ? null : (result?.slaSummary ?? null);

  const list = [...rawList];
  if (slaSummary) {
    list.slaSummary = slaSummary;
  }

  if (paginate) {
    return { tickets: list, pagination, sla_summary: slaSummary };
  }
  return list;
};


/** Spec 0037: dropdown label to the server's SLA filter key. */
export const SLA_FILTER_KEYS = {
  Breached: 'breached',
  'At Risk': 'at_risk',
  'On Track': 'on_track',
  Paused: 'paused',
  Compliant: 'compliant',
  'No SLA': 'no_sla',
  'No SLA Configured': 'no_sla',
  'SLA Unavailable': 'unavailable',
};

/**
 * Spec 0037: one page of the CS Incoming or Assigned queue. The server applies the tab,
 * every filter, the SLA filter, sorting, and pagination, and counts the tab badges and
 * SLA summary cards, so the cards always match the rows across every page.
 * (getCSIncomingTickets stays as it was for the pages that need every ticket.)
 */
export const getCSQueuePage = async ({
  scope,
  page = 1,
  limit = 10,
  tab,
  search,
  category,
  customerName,
  machine,
  department,
  type,
  sla,
  assignment,
  sortBy,
  sortDir,
  forceRefresh = false,
} = {}) => {
  const params = { scope, page, limit };
  if (forceRefresh) params.forceRefresh = true;
  const optional = {
    tab,
    search: search?.trim(),
    category,
    customer_name: customerName,
    machine,
    department,
    type: type && type !== 'all' ? type : undefined,
    sla_status: sla ? (SLA_FILTER_KEYS[sla] || sla) : undefined,
    assignment,
    sort_by: sortBy,
    sort_dir: sortDir,
  };
  Object.entries(optional).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params[key] = value;
  });

  const response = await ticketClient.get('/cs-incoming', { params });
  const d = response.data || {};
  return {
    tickets: d.data ?? d.incoming_tickets ?? [],
    total: d.total ?? d.pagination?.total ?? 0,
    page: d.page ?? d.pagination?.current_page ?? page,
    perPage: d.per_page ?? d.pagination?.per_page ?? limit,
    lastPage: Math.max(1, d.last_page ?? d.pagination?.last_page ?? 1),
    slaSummary: d.slaSummary ?? d.sla_summary ?? null,
    tabCounts: d.tab_counts ?? null,
  };
};

export const clearIncomingTicketsCache = () => {
  incomingTicketsCache = null;
  incomingTicketsCacheAt = 0;
  incomingTicketsInFlight = null;
};

const getDeptKey = (dept) => dept || '_all_';

const fetchAssignableEmployees = async ({ department } = {}) => {
  const key = getDeptKey(department);
  const response = await axiosInstance.get('/employee-statuses', {
    params: department ? { department } : {},
  });
  const rawData = response.data?.employees ?? [];
  // Filter to operational departments and exclude superadmin and system administrators
  const excludedDepts = ['super admin', 'superadmin', 'admin'];
  const filtered = rawData.filter(emp => {
    const dept = (emp.department || '').trim().toLowerCase();
    if (excludedDepts.includes(dept)) return false;
    const nameLower = (emp.name || '').toLowerCase();
    const emailLower = (emp.email || '').toLowerCase();
    const roleLower = (emp.role || '').toLowerCase();
    const deptLower = (dept || '').toLowerCase();

    if (
      deptLower.includes('admin') ||
      roleLower.includes('admin') ||
      roleLower.includes('administrator') ||
      nameLower.includes('admin') ||
      nameLower.includes('administrator') ||
      emailLower.includes('admin')
    ) {
      return false;
    }
    return true;
  });
  // The backend now returns is_active as the account flag and a derived `presence`
  // (online | offline | inactive, spec 0035). Existing consumers read is_active as "available now",
  // so keep that contract by deriving it from presence and preserve the account flag separately.
  const normalized = filtered.map((emp) => (
    emp.presence
      ? { ...emp, account_active: emp.is_active, is_active: emp.presence === 'online' }
      : emp
  ));
  employeesCache[key] = normalized;
  employeesCacheAt[key] = Date.now();
  return normalized;
};

export const getAssignableEmployees = async ({ department, forceRefresh = false } = {}) => {
  const key = getDeptKey(department);
  if (!forceRefresh && employeesCache[key] && (Date.now() - employeesCacheAt[key]) < EMPLOYEES_CACHE_TTL_MS) {
    return employeesCache[key];
  }

  if (!forceRefresh && employeesInFlight[key]) {
    return employeesInFlight[key];
  }

  const promise = fetchAssignableEmployees({ department }).finally(() => {
    delete employeesInFlight[key];
  });
  employeesInFlight[key] = promise;

  return promise;
};

export const clearAssignableEmployeesCache = () => {
  employeesCache = {};
  employeesCacheAt = {};
  employeesInFlight = {};
};

export const getEligibleEmployees = async (ticketId, { track } = {}) => {
  const normalizedId = typeof ticketId === 'object' ? (ticketId.ticket_ID || ticketId.id) : ticketId;
  const cleanId = Number(String(normalizedId || 0).replace(/\D/g, ''));
  const resolvedTrack = track || (typeof ticketId === 'object' ? (ticketId.track || ticketId.category) : undefined);
  const params = {};
  if (resolvedTrack) params.track = resolvedTrack;
  if (typeof ticketId === 'object' && ticketId.branch_id) params.branch_id = ticketId.branch_id;
  if (typeof ticketId === 'object' && ticketId.problem_category_ID) params.category_id = ticketId.problem_category_ID;

  let response;
  try {
    response = await employeeClient.get(`/tickets/${cleanId}/eligible-employees`, { params });
  } catch (err) {
    throw err;
  }
  return response.data;
};

const fetchDepartments = async () => {
  const response = await employeeClient.get('/departments');
  const data = response.data?.departments ?? [];
  departmentsCache = data;
  departmentsCacheAt = Date.now();
  return data;
};

export const getDepartments = async ({ forceRefresh = false } = {}) => {
  if (!forceRefresh && departmentsCache && (Date.now() - departmentsCacheAt) < DEPARTMENTS_CACHE_TTL_MS) {
    return departmentsCache;
  }

  if (!forceRefresh && departmentsInFlight) {
    return departmentsInFlight;
  }

  departmentsInFlight = fetchDepartments().finally(() => {
    departmentsInFlight = null;
  });

  return departmentsInFlight;
};

export const clearDepartmentsCache = () => {
  departmentsCache = null;
  departmentsCacheAt = 0;
  departmentsInFlight = null;
};

// ─── Spec 0045: ticketing access (handler departments and designated employees) ───

export const getTicketingDepartments = async () => {
  const response = await employeeClient.get('/ticketing-access/departments');
  return response.data?.departments ?? [];
};

/** A 409 rejects with err.response.data.blocking_tickets listing the open tickets to reassign. */
export const saveTicketingDepartments = async (departments) => {
  const response = await employeeClient.put('/ticketing-access/departments', { departments });
  return response.data?.departments ?? [];
};

export const getTicketingEmployees = async ({ department, branchId, status, search, page = 1, perPage = 25 } = {}) => {
  const params = { page, per_page: perPage };
  if (department) params.department = department;
  if (branchId) params.branch_id = branchId;
  if (status) params.status = status;
  if (search) params.search = search;
  const response = await employeeClient.get('/ticketing-access/employees', { params });
  return response.data;
};

export const setTicketingEmployee = async (empId, isTicketingEmployee) => {
  const response = await employeeClient.put(`/ticketing-access/employees/${empId}`, {
    is_ticketing_employee: Boolean(isTicketingEmployee),
  });
  return response.data?.employee;
};

export const bulkDesignateTicketingEmployees = async (departmentName) => {
  const response = await employeeClient.post('/ticketing-access/employees/bulk-designate', {
    department_name: departmentName,
  });
  return response.data;
};

export const assignTicketToEmployees = async ({ ticketId, employeeIds, assignedByEmail, priorityId } = {}) => {
  const normalizedId = ticketId || Number(String(ticketId || '').replace(/\D/g, ''));
  const payload = {
    employee_ids: employeeIds,
    assigned_by_email: assignedByEmail,
    priority_ID: priorityId,
  };
  const response = await employeeClient.post(`/tickets/${normalizedId}/assign`, payload);
  clearCSDashboardCache();
  notifyCsTicketRefresh();
  return response.data;
};

// ─── Spec 0043: department codes (superadmin; employee-service owns `departments`) ───

/** Every department with its code and active state. */
export const getDepartmentsWithCodes = async () => {
  const response = await employeeClient.get('/departments', { params: { include_inactive: 1 } });
  return response.data?.departments ?? [];
};

/** Server suggested code for a department name (initials, first 3 letters, number suffix if taken). */
export const suggestDepartmentCode = async (name, excludeId = null) => {
  const params = { name };
  if (excludeId) params.exclude_id = excludeId;
  const response = await employeeClient.get('/departments/code-suggestion', { params });
  return response.data?.code ?? '';
};

export const createDepartment = async ({ name, code, description }) => {
  const response = await employeeClient.post('/departments', { name, code: code || undefined, description: description || undefined });
  clearDepartmentsCache();
  return response.data?.department;
};

/** PUT /departments/{id}: any of name, code, description, is_active. */
export const updateDepartment = async (id, fields) => {
  const response = await employeeClient.put(`/departments/${id}`, fields);
  clearDepartmentsCache();
  return response.data?.department;
};

// Spec 0051: department routing with manager triage.
const departmentRoutingDone = () => {
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
};

/**
 * Departments switched on in Ticketing Access that CS may route to, with manager_count and routable flags.
 * With a ticket id the counts only cover team leads in that ticket's branch.
 */
export const getAssignableDepartments = async ({ ticketId } = {}) => {
  const cleanId = Number(String(ticketId || '').replace(/\D/g, ''));
  const params = cleanId > 0 ? { ticket_id: cleanId } : {};
  const response = await employeeClient.get('/assignable-departments', { params });
  return response.data?.departments ?? [];
};

export const routeTicketToDepartment = async ({ ticketId, departmentId, priorityId, note, expectedUpdatedAt } = {}) => {
  const payload = { department_id: departmentId };
  if (priorityId !== undefined && priorityId !== null) payload.priority_ID = priorityId;
  if (note) payload.note = note;
  if (expectedUpdatedAt) payload.expected_updated_at = expectedUpdatedAt;
  const response = await employeeClient.post(`/tickets/${ticketId}/assign-department`, payload);
  departmentRoutingDone();
  return response.data;
};

/** Tickets waiting in the signed in manager's Department queue. */
export const getDepartmentQueue = async ({ page = 1, perPage = 25 } = {}) => {
  const response = await employeeClient.get('/department-queue', { params: { page, per_page: perPage } });
  return response.data;
};

export const claimDepartmentTicket = async (ticketId) => {
  const response = await employeeClient.post(`/tickets/${ticketId}/department-claim`);
  departmentRoutingDone();
  return response.data;
};

export const delegateDepartmentTicket = async ({ ticketId, employeeIds, overrideReason } = {}) => {
  const payload = { employee_ids: employeeIds };
  if (overrideReason) payload.override_reason = overrideReason;
  const response = await employeeClient.post(`/tickets/${ticketId}/department-delegate`, payload);
  departmentRoutingDone();
  return response.data;
};

export const returnDepartmentTicket = async ({ ticketId, reason } = {}) => {
  const response = await employeeClient.post(`/tickets/${ticketId}/department-return`, { reason });
  departmentRoutingDone();
  return response.data;
};

/** Friendly text for the department routing error codes (spec 0051, AC-5 and AC-10). */
export const departmentRoutingErrorMessage = (err, fallback = 'Something went wrong. Please try again.') => {
  const data = err?.response?.data || {};
  const messages = {
    DEPARTMENT_NOT_ROUTABLE: 'This department no longer accepts routed tickets. Pick another one.',
    DEPARTMENT_HAS_NO_MANAGER: 'This department has no active manager right now. Pick another one.',
    DEPARTMENT_MANAGERS_ON_LEAVE: 'Every manager of this department is on leave. Pick another one.',
    TICKET_ON_HOLD: 'This ticket is On Hold. Accept it or assign it to your team instead of returning it to CS.',
    NEEDS_CLASSIFICATION: 'Classify this ticket before you route it.',
    INVALID_TICKET_TRANSITION: 'This ticket cannot be routed from its current status.',
    DEPARTMENT_ALREADY_CLAIMED: 'Another manager already acted on this ticket.',
    ROUTE_MODE_CONFLICT: 'Choose members or a department, not both.',
    OVERRIDE_REASON_REQUIRED: 'Someone you picked is outside the category track. Add an override reason.',
    SELF_DELEGATION: 'To work this ticket yourself, use Accept instead.',
  };
  if (err?.response?.status === 403) return data.message || 'You are not allowed to do this.';
  return messages[data.code] || data.message || fallback;
};

export const acceptTicket = async ({ ticketId, employeeIds, assignedByEmail, priorityId, expectedUpdatedAt } = {}) => {
  const normalizedId = ticketId || Number(String(ticketId || '').replace(/\D/g, ''));
  const payload = {};
  if (employeeIds !== undefined && employeeIds !== null) payload.employee_ids = employeeIds;
  if (assignedByEmail !== undefined && assignedByEmail !== null) payload.assigned_by_email = assignedByEmail;
  if (priorityId !== undefined && priorityId !== null) payload.priority_ID = priorityId;
  if (expectedUpdatedAt) payload.expected_updated_at = expectedUpdatedAt;

  const response = await employeeClient.patch(`/tickets/${normalizedId}/accept`, payload);
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

export const updateTicket = async ({ ticketId, statusId, priorityId, assignedByEmail, proof_rejected, rejection_reason, escalation_reason, escalation_recipient_ids, title, description, machine_ID, problem_category_ID } = {}) => {
  const payload = {};
  if (Array.isArray(escalation_recipient_ids) && escalation_recipient_ids.length > 0) {
    payload.escalation_recipient_ids = escalation_recipient_ids.map(Number).filter(Boolean);
  }
  if (statusId !== undefined) payload.ticket_status_ID = statusId;
  if (priorityId !== undefined) payload.priority_ID = priorityId;
  if (assignedByEmail !== undefined) payload.assigned_by_email = assignedByEmail;
  if (proof_rejected !== undefined) payload.proof_rejected = proof_rejected;
  if (rejection_reason !== undefined) payload.rejection_reason = rejection_reason;
  if (escalation_reason !== undefined) payload.escalation_reason = escalation_reason;
  if (title !== undefined) payload.title = title;
  if (description !== undefined) payload.description = description;
  if (machine_ID !== undefined) payload.machine_ID = machine_ID;
  if (problem_category_ID !== undefined) payload.problem_category_ID = problem_category_ID;

  const response = await ticketClient.patch(`/tickets/${ticketId}`, payload);
  // Clear caches since ticket updates affect customer and CS dashboards
  clearCustomerDashboardCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

export const reopenTicket = async (ticketId, reason) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/reopen`, {
    reason: String(reason || '').trim(),
  });
  // Clear caches since ticket updates affect customer and CS dashboards
  clearCustomerDashboardCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

/**
 * Close a ticket through the state machine (allowed only if the superadmin
 * Transition Matrix permits the current state -> Closed).
 */
export const closeTicket = async (ticketId, remarks, expectedUpdatedAt = null) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const body = remarks && String(remarks).trim() ? { remarks: String(remarks).trim() } : {};
  if (expectedUpdatedAt) body.expected_updated_at = expectedUpdatedAt;
  const response = await ticketClient.post(`/tickets/${numericId}/close`, body);
  clearCustomerDashboardCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

/** Acquire or extend a short-lived CS triage lease for a ticket. */
export const acquireTriageLock = async (ticketId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/triage-lock`);
  return response.data;
};

/** Release a CS triage lease held by the current user. */
export const releaseTriageLock = async (ticketId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.delete(`/tickets/${numericId}/triage-lock`);
  return response.data;
};

export const holdTicket = async (ticketId, reason, customStatusId = null) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/hold`, {
    reason: String(reason || '').trim(),
    // An On Hold based custom status (e.g. Pending Parts) shown instead of plain On Hold.
    ...(customStatusId ? { custom_status_id: Number(customStatusId) } : {}),
  });
  clearCustomerDashboardCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

// ─── Spec 0048: employee On Hold requests, decided by Customer Service ─────────
const afterHoldRequestChange = (ticketId) => {
  if (ticketId) clearTicketDetailsCache(String(ticketId));
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
};

/** CS acknowledges a department manager reassignment; clears the notice for every CS user. */
export const acknowledgeManagerReassignment = async (ticketId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/manager-reassignment/acknowledge`);
  afterHoldRequestChange(numericId);
  return response.data;
};

/**
 * SERMS reimbursement for a ticket: { data: claim | null, eligible, can_submit, categories }.
 * The ticket-service refreshes the claim status from SERMS at most once a minute.
 */
export const getTicketReimbursement = async (ticketId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.get(`/tickets/${numericId}/reimbursement`);
  return response.data;
};

/**
 * Files a SERMS reimbursement claim for a Resolved or Closed ticket.
 * fields: { amount, expense_category, description, expense_date }, receipts: File[] (JPG/PNG/PDF, 2 MB each).
 */
export const submitTicketReimbursement = async (ticketId, fields, receipts) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const formData = new FormData();
  Object.entries(fields).forEach(([key, value]) => formData.append(key, value));
  (receipts || []).forEach((file) => formData.append('receipts[]', file));
  const response = await ticketClient.post(`/tickets/${numericId}/reimbursement`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data;
};

/** Employee asks CS to put an assigned ticket On Hold (remarks 3 to 250 characters). */
export const requestHoldTicket = async (ticketId, remarks, customStatusId = null) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/hold-requests`, {
    remarks: String(remarks || '').trim(),
    ...(customStatusId ? { custom_status_id: Number(customStatusId) } : {}),
  });
  afterHoldRequestChange(numericId);
  return response.data;
};

/** The requesting employee withdraws a pending hold request. */
export const cancelHoldRequest = async (holdRequestId, ticketId) => {
  const response = await ticketClient.post(`/hold-requests/${Number(holdRequestId)}/cancel`);
  afterHoldRequestChange(ticketId ? Number(String(ticketId).replace(/\D/g, '')) : null);
  return response.data;
};

/** CS approves: the ticket goes On Hold with the employee's remark as the reason. */
export const approveHoldRequest = async (holdRequestId, ticketId, note) => {
  const trimmed = String(note || '').trim();
  const response = await ticketClient.post(
    `/hold-requests/${Number(holdRequestId)}/approve`,
    trimmed ? { note: trimmed } : {}
  );
  clearCustomerDashboardCache();
  afterHoldRequestChange(ticketId ? Number(String(ticketId).replace(/\D/g, '')) : null);
  return response.data;
};

/** CS rejects with a required reason (3 to 1000 characters). The ticket is unchanged. */
export const rejectHoldRequest = async (holdRequestId, ticketId, reason) => {
  const response = await ticketClient.post(`/hold-requests/${Number(holdRequestId)}/reject`, {
    reason: String(reason || '').trim(),
  });
  afterHoldRequestChange(ticketId ? Number(String(ticketId).replace(/\D/g, '')) : null);
  return response.data;
};

export const resumeTicket = async (ticketId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/resume`);
  clearCustomerDashboardCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

export const reclassifyTicket = async ({ ticketId, problem_category_ID, priority_ID }) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const payload = {};
  if (problem_category_ID !== undefined && problem_category_ID !== null) {
    payload.problem_category_ID = Number(problem_category_ID);
  }
  if (priority_ID !== undefined && priority_ID !== null) {
    payload.priority_ID = Number(priority_ID);
  }
  const response = await ticketClient.patch(`/tickets/${numericId}/classification`, payload);
  clearCustomerDashboardCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

const fetchEmployeeAssignedTickets = async ({ employeeEmail }) => {
  try {
    const response = await employeeClient.get('/employee-tickets', {
      params: {
        employee_email: employeeEmail,
      },
    });
    const tickets = response.data?.tickets ?? [];

    const overrides = getEmployeeOverrides();
    return tickets.map((t) => {
      // The server owns the reassignment state. A local copy saved when the request was sent would
      // otherwise keep the ticket under Pending Reassignment after CS rejects or approves it.
      const {
        status: _overrideStatus,
        accepted: _overrideAccepted,
        reassignmentRequested: _overrideRequested,
        reassignmentStatus: _overrideReassignStatus,
        reassignmentReason: _overrideReassignReason,
        deniedReassignment: _overrideDenied,
        reassignmentDenied: _overrideReassignDenied,
        disapprovalReason: _overrideDisapprovalReason,
        reassignmentDenyReason: _overrideDenyReason,
        ...overrideFields
      } = overrides[t.id] || {};

      return {
        ...t,
        ...overrideFields,
      };
    });
  } catch (error) {
    console.warn('Failed to fetch assigned tickets from ticket-service:', error);
    throw error;
  }
};

export const getEmployeeAssignedTickets = async ({ employeeEmail, forceRefresh = false } = {}) => {
  const emailKey = employeeEmail || 'default';

  if (forceRefresh) {
    delete employeeTicketsCache[emailKey];
    delete employeeTicketsCacheAt[emailKey];
    delete employeeTicketsInFlight[emailKey];
  }

  if (!forceRefresh && employeeTicketsCache[emailKey] && (Date.now() - employeeTicketsCacheAt[emailKey]) < EMPLOYEE_TICKETS_CACHE_TTL_MS) {
    return employeeTicketsCache[emailKey];
  }

  if (!forceRefresh && employeeTicketsInFlight[emailKey]) {
    return employeeTicketsInFlight[emailKey];
  }

  employeeTicketsInFlight[emailKey] = fetchEmployeeAssignedTickets({ employeeEmail }).then((data) => {
    employeeTicketsCache[emailKey] = data;
    employeeTicketsCacheAt[emailKey] = Date.now();
    return data;
  }).finally(() => {
    employeeTicketsInFlight[emailKey] = null;
  });

  return employeeTicketsInFlight[emailKey];
};

export const getCSDashboard = async ({ limit = 10, forceRefresh = false } = {}) => {
  if (!forceRefresh && csDashboardCache && (Date.now() - csDashboardCacheAt) < CS_DASHBOARD_CACHE_TTL_MS) {
    return csDashboardCache;
  }

  if (!forceRefresh && csDashboardInFlight) {
    return csDashboardInFlight;
  }

  csDashboardInFlight = fetchCSDashboard({ limit }).finally(() => {
    csDashboardInFlight = null;
  });

  return csDashboardInFlight;
};

export const getCSDashboardSummary = async ({ limit = 10 } = {}) => {
  const response = await ticketClient.get('/cs-dashboard-summary', { params: { limit } });
  return response.data;
};

export const clearCSDashboardCache = () => {
  csDashboardCache = null;
  csDashboardCacheAt = 0;
  csDashboardInFlight = null;
};

export const createTicket = async (payload) => {
  const processedPayload = await processPayloadAndUpload(payload, false);
  const response = await ticketClient.post('/tickets', processedPayload);
  clearCustomerDashboardCache();
  clearCSDashboardCache();
  notifyCsTicketRefresh();
  if (response.data?.dashboard_ticket) {
    saveCustomerTicketDetail({
      ...response.data.dashboard_ticket,
      ticket_ID: response.data.ticket?.ticket_ID,
      description: response.data.ticket?.description,
      date_created: response.data.ticket?.created_at,
      last_updated: response.data.ticket?.updated_at,
      attachments: (response.data?.attachments && response.data.attachments.length > 0)
        ? response.data.attachments
        : (processedPayload.attachments || []),
    });
  }
  return response.data;
};

export const createInternalTicket = async (payload) => {
  const processedPayload = await processPayloadAndUpload(payload, false);
  const response = await ticketClient.post('/tickets/internal', processedPayload);
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};
/**
 * Fetch all internal tickets created by the logged-in employee from the backend.
 * Route: GET /employee/tickets/internal  (auth.subsystem required)
 */
export const getEmployeeInternalTickets = async () => {
  const response = await employeeClient.get('/employee/tickets/internal');
  return response.data; // { tickets: [...] }
};

// Local Storage Helper functions for Employee Actions
const EMPLOYEE_OVERRIDE_KEY = 'employee_ticket_overrides_v1';

export const getEmployeeOverrides = () => {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(window.localStorage.getItem(EMPLOYEE_OVERRIDE_KEY) || '{}');
  } catch {
    return {};
  }
};

export const updateEmployeeTicketOverride = (ticketId, override) => {
  if (typeof window === 'undefined') return;
  try {
    const all = getEmployeeOverrides();
    const existing = all[ticketId] || {};

    // Merge internal notes
    let mergedNotes = existing.internalNotes || [];
    if (override.internalNotes) {
      mergedNotes = [...mergedNotes, ...override.internalNotes];
    }

    // Merge timeline
    let mergedTimeline = existing.timeline || [];
    if (override.timeline) {
      mergedTimeline = [...mergedTimeline, ...override.timeline];
    }

    all[ticketId] = {
      ...existing,
      ...override,
      internalNotes: mergedNotes,
      timeline: mergedTimeline,
    };

    window.localStorage.setItem(EMPLOYEE_OVERRIDE_KEY, JSON.stringify(all));
    notifyCsTicketRefresh();
  } catch (err) {
    console.error('Failed to update employee override:', err);
  }
};

export const cleanupCorruptedOverrides = () => {
  if (typeof window === 'undefined') return;
  try {
    const all = getEmployeeOverrides();
    let modified = false;
    Object.keys(all).forEach((key) => {
      if (all[key] && (all[key].reassignmentRequested !== undefined || all[key].reassignmentStatus !== undefined)) {
        delete all[key].reassignmentRequested;
        delete all[key].reassignmentStatus;
        delete all[key].reassignmentDenyReason;
        delete all[key].reassignmentReason;
        modified = true;
      }
    });
    if (modified) {
      window.localStorage.setItem(EMPLOYEE_OVERRIDE_KEY, JSON.stringify(all));
    }
  } catch {
    // Ignore
  }
};
cleanupCorruptedOverrides();

export const requestReassignment = async ({ ticketId, reason }) => {
  const response = await employeeClient.post(`/tickets/${ticketId}/reassign-request`, {
    reason,
  });

  try {
    const all = getEmployeeOverrides();
    const numericId = Number(ticketId);
    const keys = [
      `TKT-${String(numericId).padStart(4, '0')}`,
      `TKT-${String(numericId).padStart(5, '0')}`,
      String(numericId),
      Number(ticketId),
      ...(response.data?.ticket?.id ? [response.data.ticket.id] : []),
    ];
    Object.keys(all).forEach((k) => {
      const matchNum = Number(String(k).replace(/\D/g, ''));
      if (matchNum === numericId && !keys.includes(k)) {
        keys.push(k);
      }
    });

    keys.forEach((k) => {
      if (all[k]) {
        delete all[k].deniedReassignment;
        delete all[k].reassignmentDenied;
        delete all[k].disapprovalReason;
        delete all[k].reassignmentDenyReason;
        all[k].reassignmentRequested = true;
        all[k].reassignmentStatus = 'Pending';
        all[k].reassignmentReason = reason;
        all[k].status = 'Pending Reassignment';
      }
    });
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(EMPLOYEE_OVERRIDE_KEY, JSON.stringify(all));
    }
  } catch {
    // Ignore storage errors
  }

  clearEmployeeTicketsCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  notifyCsTicketRefresh();
  return response.data;
};

export const respondReassignment = async ({ ticketId, action, newEmployeeId, newEmployeeIds, reason }) => {
  const body = { action };
  if (newEmployeeId !== undefined) body.new_employee_id = newEmployeeId;
  // CS can reassign to several employees at once.
  if (Array.isArray(newEmployeeIds) && newEmployeeIds.length > 0) {
    body.new_employee_ids = newEmployeeIds.map(Number);
  }
  if (reason !== undefined) body.reason = reason;
  const response = await employeeClient.post(`/tickets/${ticketId}/reassign-respond`, body);

  try {
    const all = getEmployeeOverrides();
    const numericId = Number(ticketId);
    const keys = [
      `TKT-${String(numericId).padStart(4, '0')}`,
      `TKT-${String(numericId).padStart(5, '0')}`,
      String(numericId),
      Number(ticketId),
    ];
    Object.keys(all).forEach((k) => {
      const matchNum = Number(String(k).replace(/\D/g, ''));
      if (matchNum === numericId && !keys.includes(k)) {
        keys.push(k);
      }
    });

    keys.forEach((k) => {
      if (all[k]) {
        delete all[k].reassignmentRequested;
        delete all[k].reassignmentStatus;
        delete all[k].reassignmentReason;
        delete all[k].reassignmentDenyReason;
      }
    });
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(EMPLOYEE_OVERRIDE_KEY, JSON.stringify(all));
    }
  } catch {
    // Ignore storage errors
  }

  clearEmployeeTicketsCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  notifyCsTicketRefresh();
  return response.data;
};

export const getReassignmentRequests = async (params = {}) => {
  const response = await employeeClient.get('/reassignment-requests', {
    params,
  });
  return response.data?.requests ?? [];
};

const ticketDetailsCache = {};
const ticketDetailsCacheAt = {};
const ticketDetailsInFlight = {};
const TICKET_DETAILS_CACHE_TTL_MS = 30000;

export const clearTicketDetailsCache = (ticketId) => {
  if (ticketId) {
    const key = String(ticketId);
    delete ticketDetailsCache[key];
    delete ticketDetailsCacheAt[key];
    delete ticketDetailsInFlight[key];
  } else {
    Object.keys(ticketDetailsCache).forEach((k) => delete ticketDetailsCache[k]);
    Object.keys(ticketDetailsCacheAt).forEach((k) => delete ticketDetailsCacheAt[k]);
    Object.keys(ticketDetailsInFlight).forEach((k) => delete ticketDetailsInFlight[k]);
  }
};

export const getTicketDetails = async (ticketId, { forceRefresh = false } = {}) => {
  const key = String(ticketId);
  if (forceRefresh) {
    clearTicketDetailsCache(key);
  }

  if (!forceRefresh && ticketDetailsCache[key] && (Date.now() - (ticketDetailsCacheAt[key] || 0)) < TICKET_DETAILS_CACHE_TTL_MS) {
    return ticketDetailsCache[key];
  }

  if (!forceRefresh && ticketDetailsInFlight[key]) {
    return ticketDetailsInFlight[key];
  }

  ticketDetailsInFlight[key] = ticketClient.get(`/tickets/${ticketId}`)
    .then((response) => {
      ticketDetailsCache[key] = response.data;
      ticketDetailsCacheAt[key] = Date.now();
      return response.data;
    })
    .finally(() => {
      delete ticketDetailsInFlight[key];
    });

  return ticketDetailsInFlight[key];
};

export const getCustomerTicketContext = async (ticketId) => {
  const response = await ticketClient.get(`/tickets/${ticketId}/customer-context`);
  return response.data;
};

export const getMachineTicketHistory = async (ticketId) => {
  const response = await ticketClient.get(`/tickets/${ticketId}/machine-history`);
  return response.data?.tickets ?? [];
};

export const updateEmployeeTicket = async (ticketId, formData) => {
  const isProof = formData instanceof FormData
    ? formData.get('is_proof') === 'true'
    : Boolean(formData?.is_proof);

  const processedPayload = await processPayloadAndUpload(formData, isProof);
  let response;
  try {
    response = await employeeClient.post(`/tickets/${ticketId}/employee-update`, processedPayload);
  } catch (err) {
    // Only retry when employee-service could not be reached. A real response (e.g. a 422 blocked
    // by the Transition Matrix) must reach the caller instead of being replaced by the retry's error.
    if (err?.response) throw err;
    response = await ticketClient.post(`/tickets/${ticketId}/employee-update`, processedPayload);
  }
  clearEmployeeTicketsCache();
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  notifyCsTicketRefresh();
  return response.data;
};



export const getInternalTickets = async () => {
  const response = await employeeClient.get('/employee/tickets/internal');
  return response.data?.tickets ?? [];
};

export const getEmployeeProfile = async () => {
  const response = await employeeClient.get('/employee/profile');
  return response.data;
};

export const getWorklogs = async (params = {}) => {
  try {
    const response = await employeeClient.get('/employee/worklogs', { params });
    return response.data;
  } catch (err) {
    const response = await employeeClient.get('/employee/worklogs', { params });
    return response.data;
  }
};

export const saveWorkLog = async (payload) => {
  const response = await employeeClient.post('/employee/worklogs', payload);
  return response.data;
};

export const getNotifications = async () => {
  const response = await notificationClient.get('/notifications');
  return response.data;
};

export const markNotificationsRead = async () => {
  const response = await notificationClient.patch('/notifications/read-all');
  return response.data;
};

export const markNotificationRead = async (id) => {
  const response = await notificationClient.patch(`/notifications/${id}/read`);
  return response.data;
};

export const getSuperAdminConfig = async () => {
  const response = await ticketClient.get('/superadmin/config');
  if (Array.isArray(response.data?.priorities)) {
    syncPriorityColorMap(response.data.priorities, { replace: true });
  }
  return response.data;
};

export const getTicketLimitConfig = async () => {
  const response = await ticketClient.get('/superadmin/ticket-limit');
  return response.data?.value || response.data;
};

export const updateTicketLimitConfig = async (payload) => {
  const response = await ticketClient.put('/superadmin/ticket-limit', payload);
  return response.data?.value || response.data;
};

export const resetTicketLimitConfig = async () => {
  const response = await ticketClient.post('/superadmin/ticket-limit/reset');
  return response.data?.value || response.data;
};

export const getTicketNumberFormatConfig = async () => {
  const response = await ticketClient.get('/superadmin/number-format');
  return response.data?.value || response.data;
};

export const updateTicketNumberFormatConfig = async (payload) => {
  const response = await ticketClient.put('/superadmin/number-format', payload);
  return response.data?.value || response.data;
};

export const resetTicketNumberFormatConfig = async () => {
  const response = await ticketClient.post('/superadmin/number-format/reset');
  return response.data?.value || response.data;
};

export const createSuperAdminTicketCategory = async (payload) => {
  const response = await ticketClient.post('/superadmin/ticket-categories', payload);
  return response.data;
};

export const updateSuperAdminTicketCategory = async (id, payload) => {
  const response = await ticketClient.put(`/superadmin/ticket-categories/${id}`, payload);
  return response.data;
};

export const deleteSuperAdminTicketCategory = async (id) => {
  const response = await ticketClient.delete(`/superadmin/ticket-categories/${id}`);
  return response.data;
};

export const createSuperAdminPriority = async (payload) => {
  const response = await ticketClient.post('/superadmin/priority', payload);
  clearTicketFormOptionsCache();
  if (payload?.name && payload?.color) {
    syncPriorityColorMap([{ name: payload.name, color: payload.color }]);
  }
  return response.data;
};

export const updateSuperAdminPriority = async (id, payload) => {
  const response = await ticketClient.put(`/superadmin/priority/${id}`, payload);
  clearTicketFormOptionsCache();
  if (payload?.name && payload?.color) {
    syncPriorityColorMap([{ name: payload.name, color: payload.color }]);
  }
  return response.data;
};

export const deleteSuperAdminPriority = async (id) => {
  const response = await ticketClient.delete(`/superadmin/priority/${id}`);
  clearTicketFormOptionsCache();
  return response.data;
};

export const getSuperAdminAuditLogs = async (params = {}) => {
  const response = await ticketClient.get('/superadmin/audit-logs', { params });
  return response.data;
};

export const getAuditLogFilterOptions = async () => {
  const response = await ticketClient.get('/superadmin/audit-logs/filters');
  return response.data;
};

export const getAuditLogRetentionImpact = async (previewDays) => {
  const response = await ticketClient.get('/superadmin/audit-logs/retention/impact', {
    params: previewDays ? { preview_days: previewDays } : {},
  });
  return response.data;
};

export const getAuditLogRetentionConfig = async () => {
  const response = await ticketClient.get('/superadmin/audit-logs/retention');
  return response.data;
};

export const updateAuditLogRetentionConfig = async (retentionDays) => {
  const response = await ticketClient.post('/superadmin/audit-logs/retention', { retention_days: retentionDays });
  return response.data;
};

export const purgeAuditLogs = async (retentionDays) => {
  const response = await ticketClient.post('/superadmin/audit-logs/purge', { retention_days: retentionDays });
  return response.data;
};

export const getSuperAdminHistory = async () => {
  const response = await ticketClient.get('/superadmin/history');
  return response.data;
};

export const getSLARules = async (params = {}) => {
  const response = await ticketClient.get('/superadmin/sla-rules', { params });
  return response.data;
};

export const createSLARule = async (payload) => {
  const response = await ticketClient.post('/superadmin/sla-rules', payload);
  return response.data;
};

export const updateSLARule = async (id, payload) => {
  const response = await ticketClient.put(`/superadmin/sla-rules/${id}`, payload);
  return response.data;
};

export const deleteSLARule = async (id) => {
  const response = await ticketClient.delete(`/superadmin/sla-rules/${id}`);
  return response.data;
};

const invalidateTicketListsAfterSlaChange = () => {
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
};

/**
 * Recalculate SLA deadlines of all open tickets with the current rules and business hours.
 */
export const recalculateOpenTicketSlas = async () => {
  const response = await ticketClient.post('/superadmin/sla/recalculate-open-tickets');
  invalidateTicketListsAfterSlaChange();
  return response.data;
};

export const saveDepartmentSLARules = async (departmentId, rules) => {
  const response = await ticketClient.post(`/superadmin/sla-rules/department/${departmentId}`, { rules });
  invalidateTicketListsAfterSlaChange();
  return response.data;
};

// Workflow Statuses
export const getWorkflowStatuses = async () => {
  const response = await ticketClient.get('/superadmin/workflow-statuses');
  return response.data;
};

export const createWorkflowStatus = async (payload) => {
  const response = await ticketClient.post('/superadmin/workflow-statuses', payload);
  return response.data;
};

export const updateWorkflowStatus = async (id, payload) => {
  const response = await ticketClient.put(`/superadmin/workflow-statuses/${id}`, payload);
  return response.data;
};

export const deleteWorkflowStatus = async (id) => {
  const response = await ticketClient.delete(`/superadmin/workflow-statuses/${id}`);
  return response.data;
};

export const resetWorkflowStatuses = async () => {
  const response = await ticketClient.post('/superadmin/workflow-statuses/reset-defaults');
  return response.data;
};

export const getWindowConfig = async () => {
  const response = await ticketClient.get('/superadmin/window-config');
  return response.data?.value || response.data;
};

export const updateWindowConfig = async (payload) => {
  const response = await ticketClient.put('/superadmin/window-config', payload);
  return response.data?.value || response.data;
};

export const getTicketDefaultsConfig = async () => {
  const response = await ticketClient.get('/superadmin/ticket-defaults');
  return response.data?.value || response.data;
};

export const updateTicketDefaultsConfig = async (payload) => {
  const response = await ticketClient.put('/superadmin/ticket-defaults', payload);
  return response.data?.value || response.data;
};

export const resetTicketDefaultsConfig = async () => {
  const response = await ticketClient.post('/superadmin/ticket-defaults/reset');
  return response.data?.value || response.data;
};

// Branch listing & sync
export const getBranches = async () => {
  const response = await ticketClient.get('/superadmin/branches');
  return response.data?.branches || response.data || [];
};

// System-wide Priority SLAs
export const getPrioritySlas = async () => {
  const response = await ticketClient.get('/superadmin/priority-slas');
  return response.data;
};

export const updatePrioritySla = async (id, payload) => {
  const response = await ticketClient.put(`/superadmin/priority-slas/${encodeURIComponent(id)}`, payload);
  invalidateTicketListsAfterSlaChange();
  return response.data;
};

export const savePrioritySlas = async (payload) => {
  const response = await ticketClient.put('/superadmin/priority-slas', payload);
  invalidateTicketListsAfterSlaChange();
  return response.data;
};

export const getPublicBranches = async () => {
  const response = await ticketClient.get('/branches');
  return response.data?.branches || response.data || [];
};

// Branch-specific priority levels & SLA overrides (scoped to a branch slug)
const branchPriorityPath = (branchId) => `/superadmin/branches/${encodeURIComponent(branchId)}/priorities`;

export const getBranchPriorities = async (branchId) => {
  const response = await ticketClient.get(branchPriorityPath(branchId));
  return response.data;
};

export const createBranchPriority = async (branchId, payload) => {
  const response = await ticketClient.post(branchPriorityPath(branchId), payload);
  return response.data;
};

export const updateBranchPriority = async (branchId, id, payload) => {
  const response = await ticketClient.put(`${branchPriorityPath(branchId)}/${encodeURIComponent(id)}`, payload);
  return response.data;
};

export const deleteBranchPriority = async (branchId, id) => {
  const response = await ticketClient.delete(`${branchPriorityPath(branchId)}/${encodeURIComponent(id)}`);
  return response.data;
};

// Branch-specific categories & SLA policies
const branchCategoryPath = (branchId) => `/superadmin/branches/${encodeURIComponent(branchId)}/categories`;
const branchSlaPolicyPath = (branchId) => `/superadmin/branches/${encodeURIComponent(branchId)}/sla-policies`;

export const getBranchCategoriesAndSla = async (branchId) => {
  const response = await ticketClient.get(branchCategoryPath(branchId));
  return response.data;
};

export const createBranchCategory = async (branchId, payload) => {
  const response = await ticketClient.post(branchCategoryPath(branchId), payload);
  return response.data;
};

export const updateBranchCategory = async (branchId, id, payload) => {
  const response = await ticketClient.put(`${branchCategoryPath(branchId)}/${encodeURIComponent(id)}`, payload);
  return response.data;
};

export const deleteBranchCategory = async (branchId, id) => {
  const response = await ticketClient.delete(`${branchCategoryPath(branchId)}/${encodeURIComponent(id)}`);
  return response.data;
};

export const resetBranchCategoriesToDefaults = async (branchId) => {
  const response = await ticketClient.post(`${branchCategoryPath(branchId)}/reset`);
  return response.data;
};

export const saveBranchSlaPolicy = async (branchId, payload) => {
  const response = await ticketClient.post(branchSlaPolicyPath(branchId), payload);
  invalidateTicketListsAfterSlaChange();
  return response.data;
};

export const deleteBranchSlaPolicy = async (branchId, payload) => {
  const response = await ticketClient.delete(branchSlaPolicyPath(branchId), { data: payload });
  invalidateTicketListsAfterSlaChange();
  return response.data;
};

// Escalation Handoff (TS027)
export const getEscalateHandoff = async (conversationId) => {
  const response = await ticketClient.get(`/tickets/escalate-handoff/${conversationId}`);
  return response.data;
};

// Internal Notes (TS028)
/**
 * Spec 0038 (AC-31): record that CS opened a proof of completion file. The server only lets
 * CS approve (resolve/close) a Pending Evaluation ticket after every proof file is recorded.
 * Returns { viewed_attachment_ids, all_viewed }.
 */
export const recordProofView = async (ticketId, attachmentId) => {
  const numericId = Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/proof-views`, {
    attachment_id: Number(attachmentId),
  });
  return response.data;
};

export const getInternalNotes = async (ticketId) => {
  const response = await ticketClient.get(`/tickets/${ticketId}/internal-notes`);
  return response.data?.notes ?? response.data?.data ?? [];
};

export const addInternalNote = async (ticketId, note) => {
  const response = await ticketClient.post(`/tickets/${ticketId}/internal-notes`, { note });
  return response.data;
};

// Employee Profile Update (TS105)
export const updateEmployeeProfile = async (payload) => {
  const response = await employeeClient.put('/employee/profile', payload);
  return response.data;
};

// Employee Directory & Search (TS107)
export const searchEmployees = async (params = {}) => {
  const response = await employeeClient.get('/employees/search', { params });
  return response.data;
};

export const getEmployeeFilterOptions = async () => {
  const response = await employeeClient.get('/employees/filter-options');
  return response.data;
};

// Ticket SLA Reminder (TS-REMINDER)
export const sendTicketReminder = async (ticketId, customMessage = '') => {
  const numericId = typeof ticketId === 'number' ? ticketId : Number(String(ticketId).replace(/\D/g, ''));
  const response = await ticketClient.post(`/tickets/${numericId}/reminders`, {
    custom_message: customMessage,
    message: customMessage,
  });
  return response.data;
};

// Customer Feedback Lifecycle (TS-FEEDBACK)
export const getTicketFeedback = async (ticketId) => {
  const response = await axiosInstance.get(`/api/ticketing/analytics/feedback/ticket/${ticketId}`);
  return response.data?.feedback ?? response.data?.data ?? response.data;
};

export const submitTicketFeedback = async (ticketId, feedbackPayload) => {
  const response = await axiosInstance.post('/api/ticketing/analytics/feedback', {
    ticket_id: String(ticketId),
    customer_id: feedbackPayload.customerId ? String(feedbackPayload.customerId) : null,
    rating: feedbackPayload.rating,
    comment: feedbackPayload.comment || '',
    ratings: feedbackPayload.ratings || {},
    comments: feedbackPayload.comments || {},
    overall_comment: feedbackPayload.overallComment || feedbackPayload.comment || '',
    question_answers: feedbackPayload.questionAnswers || {},
    category_questions_snapshot: feedbackPayload.categoryQuestionsSnapshot || [],
  });
  return response.data;
};

export const updateTicketFeedback = async (ticketId, feedbackPayload) => {
  const response = await axiosInstance.put(`/api/ticketing/analytics/feedback/ticket/${ticketId}`, {
    rating: feedbackPayload.rating,
    comment: feedbackPayload.comment || '',
    ratings: feedbackPayload.ratings || {},
    comments: feedbackPayload.comments || {},
    overall_comment: feedbackPayload.overallComment || feedbackPayload.comment || '',
    question_answers: feedbackPayload.questionAnswers || {},
    category_questions_snapshot: feedbackPayload.categoryQuestionsSnapshot || [],
  });
  return response.data;
};

export const deleteTicketFeedback = async (ticketId) => {
  const response = await axiosInstance.delete(`/api/ticketing/analytics/feedback/ticket/${ticketId}`);
  return response.data;
};

export const getSecurityIncidents = async (params = {}) => {
  const response = await ticketClient.get('/superadmin/security-incidents', { params });
  return response.data;
};

export const getSecurityIncidentDetail = async (incidentId) => {
  const response = await ticketClient.get(`/superadmin/security-incidents/${encodeURIComponent(incidentId)}`);
  return response.data;
};



// Heavy report queries (2 to 6 seconds cold). Callers that ask for the same endpoint and filters while a request is
// still running (React StrictMode in development, a quick double mount, repeated preset clicks) share that one
// request instead of each hitting the server. The entry is dropped when the request ends, so nothing is cached.
const reportRequestsInFlight = new Map();

const getSharedReport = (path, params = {}, client = ticketClient) => {
  const key = `${client.defaults.baseURL}${path}?${JSON.stringify(Object.keys(params).sort().map((k) => [k, params[k]]))}`;
  if (reportRequestsInFlight.has(key)) {
    return reportRequestsInFlight.get(key);
  }

  const request = client
    .get(path, { params })
    .then((response) => response.data)
    .finally(() => reportRequestsInFlight.delete(key));

  reportRequestsInFlight.set(key, request);
  return request;
};

export const getAdminDashboard = (params = {}) => getSharedReport('/admin/dashboard', params);

/**
 * Live manager summary and breached queue (spec 0031 AC-7). Scope (department, branch) is decided by the
 * server from the signed in manager, so the only option is forcing a fresh read past the 30 s cache.
 */
export const getManagerDashboard = ({ forceRefresh = false } = {}) =>
  getSharedReport('/manager/dashboard', forceRefresh ? { forceRefresh: true } : {});

/**
 * The signed-in Service / IT / CS manager's ticket list. Each ticket carries its assignees and
 * is_escalated / is_breached / can_reassign flags; scope is decided by the server.
 * Returns { manager_id, scope, tickets }.
 */
export const getManagerTickets = async () => {
  const response = await ticketClient.get('/manager/tickets');
  return response.data;
};

/**
 * Who an escalation would reach: { first_level, departments: [{ department, team_leads }], branch_admins,
 * has_branch_admin }. Pass employeeIds to preview employees about to be assigned; omit to use
 * the ticket's current assignees.
 */
export const getEscalationPreview = async (ticketId, employeeIds, { department } = {}) => {
  const params = {};
  if (Array.isArray(employeeIds) && employeeIds.length > 0) {
    params.employee_ids = employeeIds.join(',');
  } else if (department && String(department).trim() !== '') {
    params.department = String(department).trim();
  }
  const response = await ticketClient.get(`/tickets/${ticketId}/escalation-preview`, { params });
  return response.data;
};

/** The team lead an escalated ticket went to passes it on to the branch admin (reason: 10 to 1000 characters). */
export const escalateTicketToBranchAdmin = async (ticketId, reason) => {
  const response = await ticketClient.post(`/tickets/${ticketId}/escalate-to-branch-admin`, { reason });
  return response.data;
};

/**
 * The latest countdown after which a team lead escalation moves to the branch admin on its own, or
 * null. Staff only: { state, due_at, paused_at, remaining_minutes, window_minutes, clock,
 * team_lead_ids, stop_reason, stepped_up_at, can_acknowledge, server_time }.
 */
export const getEscalationTimer = async (ticketId) => {
  const response = await ticketClient.get(`/tickets/${ticketId}/escalation-timer`);
  return response.data ?? null;
};

/** A team lead on the countdown takes ownership, so the ticket never moves up on its own. */
export const acknowledgeEscalation = async (ticketId) => {
  const response = await ticketClient.post(`/tickets/${ticketId}/escalation/acknowledge`);
  return response.data;
};

/**
 * The team lead an escalated ticket went to takes it over: their department's assignees are
 * released and the ticket moves to In Progress under the team lead.
 */
export const takeOverTicket = async (ticketId) => {
  const response = await ticketClient.post(`/tickets/${ticketId}/take-over`);
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  clearEmployeeTicketsCache();
  notifyCsTicketRefresh();
  return response.data;
};

/** Window event fired after a branch admin acts on an escalation, so the sidebar count refreshes. */
export const ADMIN_ESCALATIONS_CHANGED = 'admin-escalations:changed';

/**
 * The branch admin's escalations: { branch_id, tab, open_count, tickets, server_time }.
 * tab is 'open' (held by the branch admin now) or 'handled'.
 */
export const getAdminEscalations = async (tab = 'open') => {
  const response = await ticketClient.get('/admin/escalations', { params: { tab } });
  return response.data;
};

/** The branch admin sends an escalation back down. target: 'team_lead' or 'cs'; note is required. */
export const returnAdminEscalation = async (ticketId, target, note) => {
  const response = await ticketClient.post(`/tickets/${ticketId}/admin/return`, { target, note });
  clearIncomingTicketsCache();
  clearCSDashboardCache();
  window.dispatchEvent(new Event(ADMIN_ESCALATIONS_CHANGED));
  return response.data;
};

export const getAdminReports = async (params = {}) => {
  const response = await ticketClient.get('/admin/reports', { params });
  return response.data;
};

/**
 * Server side export of the exact report snapshot the preview shows (spec 0029 AC-16, AC-17).
 * Resolves with the raw axios response so callers can read the blob and the Content-Disposition filename.
 */
export const exportAdminReport = async ({ reportType, format, filters = {} }) => {
  return ticketClient.post(
    '/admin/reports/export',
    { report_type: reportType, format, filters },
    { responseType: 'blob' }
  );
};

export const getAdminEmployeePerformance = async (params = {}) => {
  const response = await ticketClient.get('/admin-reports/employees', { params });
  return response.data;
};

export const getAdminDepartmentPerformance = async (params = {}) => {
  const response = await ticketClient.get('/admin-reports/departments', { params });
  return response.data;
};

// Spec 0050 AC-3: served by analytics-service now, same JSON as the old ticket-service endpoint.
export const getAdminPredictiveInsights = (params = {}) => getSharedReport('/insights/predictive', params, analyticsClient);

export const getTicketTimeline = async (ticketId, params = {}) => {
  const response = await ticketClient.get(`/tickets/${ticketId}/timeline`, { params });
  return response.data;
};

export const getSystemDashboard = async (params = {}) => {
  const response = await ticketClient.get('/superadmin/system-dashboard', { params });
  return response.data;
};

// Spec 0050 AC-4: analytics-service runs the sync and clears only its own caches, so callers reload their
// dashboard with its force refresh option afterwards (AC-5).
export const triggerEtlSync = async (payload = {}) => {
  const response = await analyticsClient.post('/etl/sync', payload);
  return response.data;
};

// When the data behind the dashboards was last synced: { state: healthy|stale|failed, last_synced_at, last_error, ... }.
export const getEtlSyncStatus = async () => {
  const response = await analyticsClient.get('/etl/status');
  return response.data;
};

/**
 * Ask the AI service to pick a problem category from the supplied list.
 * Resolves to `{ category_id: null }` on any failure so the customer simply chooses manually
 * (no local fallback model).
 */
export const suggestProblemCategory = async (title, description, categories) => {
  const none = { category_id: null, confidence: 0, reasoning: '', source: 'none' };
  if (!description || !Array.isArray(categories) || categories.length === 0) return none;
  try {
    const response = await axiosInstance.post(`${AI_API_URL || '/api/ticketing/ai'}/classify-category`, {
      title,
      description,
      categories: categories.map((c) => ({ id: c.problem_category_ID, name: c.category_name })),
    });
    return response.data?.data || none;
  } catch (err) {
    console.warn('AI category suggestion unavailable; category left for manual selection:', err);
    return none;
  }
};

// ---------------------------------------------------------------------------
// Employee Leave Requests & Approvals
// ---------------------------------------------------------------------------

export const LEAVE_REQUESTS_CHANGED = 'leave-requests:changed';

export const getMyLeaveRequests = async () => {
  const response = await employeeClient.get('/employee/leave-requests');
  return response.data;
};

export const submitLeaveRequest = async (payload) => {
  const response = await employeeClient.post('/employee/leave-requests', payload);
  window.dispatchEvent(new Event(LEAVE_REQUESTS_CHANGED));
  return response.data;
};

export const cancelLeaveRequest = async (id) => {
  const response = await employeeClient.post(`/employee/leave-requests/${id}/cancel`);
  window.dispatchEvent(new Event(LEAVE_REQUESTS_CHANGED));
  return response.data;
};

export const getLeaveRequestsForApproval = async (status = '') => {
  const params = status ? { status } : {};
  const response = await employeeClient.get('/leave-requests', { params });
  return response.data;
};

/** The leaver's open tickets and the handover decision for each (handover actors only). */
export const getLeaveHandover = async (id) => {
  const response = await employeeClient.get(`/leave-requests/${id}/handover`);
  return response.data;
};

/**
 * Save several handover decisions at once. Each item succeeds or fails on its own:
 * { ticket_id, action: 'reassign' | 'queue' | 'keep' | 'drop_escalation', employee_ids?, override_reason? }.
 */
export const saveLeaveHandover = async (id, items) => {
  const response = await employeeClient.post(`/leave-requests/${id}/handover`, { items });
  window.dispatchEvent(new Event(LEAVE_REQUESTS_CHANGED));
  notifyCsTicketRefresh();
  return response.data;
};

export const respondToLeaveRequest = async (id, action, decisionNote = '') => {
  const response = await employeeClient.post(`/leave-requests/${id}/respond`, {
    action,
    decision_note: decisionNote || null,
  });
  window.dispatchEvent(new Event(LEAVE_REQUESTS_CHANGED));
  return response.data;
};

