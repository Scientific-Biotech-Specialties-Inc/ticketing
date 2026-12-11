import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import tokenStore from '@/auth/tokenStore';
import { saveFeedback, updateFeedback, deleteFeedback, fetchFeedbackForTicket, fetchFeedbackForTickets, feedbackTicketId, hasFeedbackBeenSubmitted, getTicketFeedback } from './mockFeedbackData';

/**
 * Spec 0034 (AC-4, AC-11): the analytics service identifies the caller from the verified token only.
 * These helpers must send the bearer token and must never send a customer id in the body.
 */
const okResponse = (body = { status: 'success', data: null }) => ({
  ok: true,
  status: 200,
  json: async () => body,
});

const callTo = (method, urlPart) =>
  global.fetch.mock.calls.find(([url, init]) => String(url).includes(urlPart) && (init?.method || 'GET') === method);

describe('feedback requests to the analytics service (spec 0034)', () => {
  beforeEach(() => {
    localStorage.clear();
    tokenStore.setToken('access-token-123');
    global.fetch = vi.fn(async () => okResponse());
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    tokenStore.clearToken();
    vi.restoreAllMocks();
  });

  it('sends the bearer token when a customer submits feedback', async () => {
    await saveFeedback('5001', { 501: 5 }, { 501: 'Great' }, 'Thanks');

    const [, init] = callTo('POST', '/api/ticketing/analytics/feedback');
    expect(init.headers.Authorization).toBe('Bearer access-token-123');
  });

  it('never puts a customer id in the submitted body, even when a caller passes one', async () => {
    await saveFeedback('5001', { 501: 5 }, {}, '', 9002);

    const [, init] = callTo('POST', '/api/ticketing/analytics/feedback');
    const body = JSON.parse(init.body);
    expect(body).not.toHaveProperty('customer_id');
    expect(body.ticket_id).toBe('5001');
    expect(body.ratings).toEqual({ 501: 5 });
  });

  it('sends the bearer token when feedback is edited', async () => {
    await updateFeedback('5001', { 501: 4 }, {}, 'Better');

    const [, init] = callTo('PUT', '/api/ticketing/analytics/feedback/ticket/5001');
    expect(init.headers.Authorization).toBe('Bearer access-token-123');
    expect(JSON.parse(init.body)).not.toHaveProperty('customer_id');
  });

  it('sends the bearer token when feedback is deleted', async () => {
    await deleteFeedback('5001');

    const [, init] = callTo('DELETE', '/api/ticketing/analytics/feedback/ticket/5001');
    expect(init.headers.Authorization).toBe('Bearer access-token-123');
  });

  it('sends the bearer token when reading feedback, including the retry with the alternate ticket id', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ data: null }) })
      .mockResolvedValueOnce(okResponse({ status: 'success', data: null }));

    await fetchFeedbackForTicket('101');

    expect(global.fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of global.fetch.mock.calls) {
      expect(init.headers.Authorization).toBe('Bearer access-token-123');
    }
    expect(String(global.fetch.mock.calls[1][0])).toContain('TKTS-00101');
  });

  it('sends no Authorization header when nobody is signed in, instead of a broken "Bearer null"', async () => {
    tokenStore.clearToken();

    await deleteFeedback('5001');

    const match = callTo('DELETE', '/api/ticketing/analytics/feedback/ticket/5001');
    if (match) {
      const [, init] = match;
      expect(init.headers).not.toHaveProperty('Authorization');
    } else {
      expect(global.fetch).not.toHaveBeenCalled();
    }
  });

  it('reports a refused analytics request and does not pretend the feedback was saved', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ message: 'Ticket not found.' }) }));

    await expect(saveFeedback('5001', { 501: 5 }, {}, 'Not saved')).rejects.toThrow('Ticket not found.');

    expect(JSON.parse(localStorage.getItem('customer_feedback') || '{}')['5001']).toBeUndefined();
  });

  it('keeps the saved local copy when the analytics service cannot be reached at all', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });

    await saveFeedback('5001', { 501: 5 }, {}, 'Still saved locally');

    const stored = JSON.parse(localStorage.getItem('customer_feedback'));
    expect(stored['5001'].overallComment).toBe('Still saved locally');
  });

  it('uses the numeric ticket_ID, not the display number, for backend calls', () => {
    expect(feedbackTicketId({ id: 'TKT-0012', ticket_ID: 12 })).toBe(12);
    expect(feedbackTicketId({ id: 'TKT-0012' })).toBe('TKT-0012');
  });

  it('does not show a rating on a ticket whose number shares digits with a rated ticket_ID', async () => {
    // Ticket 50 was rated; an unrelated open ticket carries the number TKT-0050 (own sequence).
    await saveFeedback(50, { 501: 5 }, {}, 'Rated ticket 50');

    expect(hasFeedbackBeenSubmitted(50)).toBe(true);
    expect(hasFeedbackBeenSubmitted('TKT-0050')).toBe(false);
    expect(getTicketFeedback('TKT-0050')).toBeNull();
  });

  it('fetches feedback for multiple tickets in one batch request and syncs local state', async () => {
    global.fetch = vi.fn(async () => okResponse({
      status: 'success',
      data: {
        '10': { id: 1, ticket_id: '10', overall_rating: 5, overall_comment: 'Fast', employee_ratings: [] },
        '11': null,
      },
    }));

    const result = await fetchFeedbackForTickets([10, 11, 10]);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = global.fetch.mock.calls[0];
    expect(String(url)).toContain('/api/ticketing/analytics/feedback/tickets?ticket_ids=10%2C11');
    expect(init.headers.Authorization).toBe('Bearer access-token-123');
    expect(result['10']?.submitted).toBe(true);
    expect(result['11']).toBeNull();
  });
});
