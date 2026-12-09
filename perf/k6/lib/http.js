import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

export const rateLimited = new Counter('rate_limited');

const SUCCESS = http.expectedStatuses({ min: 200, max: 299 });
const SUCCESS_OR_MISSING = http.expectedStatuses({ min: 200, max: 299 }, 404);

/**
 * One API call, sent later by `sendAll`. `kind` groups endpoints that share a speed target.
 * `mayBeMissing` accepts a 404 as a normal answer.
 */
export function call(method, url, name, account, { body, kind = 'other', mayBeMissing = false } = {}) {
  return {
    method,
    url,
    body: body ? JSON.stringify(body) : null,
    params: {
      headers: { Authorization: `Bearer ${account.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      tags: { name, kind },
      responseCallback: mayBeMissing ? SUCCESS_OR_MISSING : SUCCESS,
    },
    mayBeMissing,
  };
}

/** Counts 429 answers and logs unexpected ones. */
export function inspect(response, name, mayBeMissing = false) {
  rateLimited.add(response.status === 429 ? 1 : 0);
  const ok = check(response, {
    [`${name} succeeded`]: (r) => (r.status >= 200 && r.status < 300) || (mayBeMissing && r.status === 404),
  });
  if (!ok) console.error(`${name}: HTTP ${response.status} ${response.error || String(response.body).slice(0, 300)}`);
  return response;
}

/** Sends calls the way a browser does: together, at most 6 at a time (the k6 default per host). */
export function sendAll(calls) {
  const responses = http.batch(calls.map(({ method, url, body, params }) => ({ method, url, body, params })));
  return responses.map((response, i) => inspect(response, calls[i].params.tags.name, calls[i].mayBeMissing));
}

export const get = (url, name, account) => sendAll([call('GET', url, name, account)])[0];
export const post = (url, name, account, body) => sendAll([call('POST', url, name, account, { body })])[0];
