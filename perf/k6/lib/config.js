import { SharedArray } from 'k6/data';

// The same doors real users come through, reached over the internal network.
export const STAFF_URL = 'http://ticketing-web:5005/api/ticketing';
export const CUSTOMER_URL = 'http://customer-ticketing-web:5006/api/ticketing';
export const REVERB_URL = 'ws://reverb:6001/app/perf?protocol=7&client=js&version=8.4.0&flash=false';

export const PEAK_USERS = Number(__ENV.PERF_VUS || 100);

const load = (key) => new SharedArray(key, () => JSON.parse(open('/perf-tokens/tokens.json'))[key]);

export const customers = load('customers');
export const customerService = load('customer_service');
export const engineers = load('engineers');
export const managers = load('managers');
export const admins = load('admins');

/** Gives each virtual user its own account, so no two share a session. */
export const pick = (list) => list[(__VU - 1) % list.length];
