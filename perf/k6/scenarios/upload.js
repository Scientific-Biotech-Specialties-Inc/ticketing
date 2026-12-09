// Five customers uploading a 1 MB PDF each time for three minutes. Every file goes through ClamAV.
import http from 'k6/http';
import { sleep } from 'k6';
import { CUSTOMER_URL, customers, pick } from '../lib/config.js';
import { inspect } from '../lib/http.js';
import { perEndpoint, saveResult, TREND_STATS } from '../lib/summary.js';

const PDF = `%PDF-1.4\n${'Perf test file. '.repeat(65536)}\n%%EOF`;

export const options = {
  vus: 5,
  duration: '3m',
  summaryTrendStats: TREND_STATS,
  thresholds: { http_req_failed: ['rate<0.01'], rate_limited: ['count==0'], ...perEndpoint(['upload file']) },
};

export default function () {
  const response = http.post(
    `${CUSTOMER_URL}/attachment/upload`,
    // The text at the end makes each file different, so ClamAV cannot answer from its cache.
    { 'attachments[]': http.file(PDF.replace('%%EOF', `${__VU}-${__ITER}-${Date.now()}\n%%EOF`), 'perf.pdf', 'application/pdf') },
    { headers: { Authorization: `Bearer ${pick(customers).token}`, Accept: 'application/json' }, tags: { name: 'upload file' } },
  );
  inspect(response, 'upload file');
  sleep(5 + Math.random() * 10);
}

export const handleSummary = saveResult('upload');
