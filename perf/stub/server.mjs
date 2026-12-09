// Fake Gemini and Brevo for the perf stack. Fixed delays, fixed answers, no outside calls.
import http from 'node:http';

const GEMINI_MS = 1500;
const EMBEDDING_MS = 200;
const BREVO_MS = 300;

let messageId = 0;

// The same text always gives the same vector, so article search behaves the same in every run.
// Values are all positive: any two vectors then score about 0.75, above the 0.55 match limit, so a
// question finds articles and goes on to Gemini like a real one.
function vector(text, size) {
  let state = 2166136261;
  for (let i = 0; i < text.length; i += 1) state = Math.imul(state ^ text.charCodeAt(i), 16777619) >>> 0;
  return Array.from({ length: size }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  });
}

function answer(method, path, body) {
  if (path.endsWith(':batchEmbedContents')) {
    const embeddings = (body.requests ?? []).map((request) => ({
      values: vector(request.content?.parts?.[0]?.text ?? '', request.outputDimensionality ?? 768),
    }));
    return [EMBEDDING_MS, 200, { embeddings }];
  }
  if (path.endsWith(':generateContent')) {
    const text = 'Step 1: **Restart the device**, then wait one minute. Step 2: **Check the cable** and try again.';
    return [GEMINI_MS, 200, { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }];
  }
  if (method === 'POST' && path === '/v3/smtp/email') {
    messageId += 1;
    return [BREVO_MS, 201, { messageId: `<perf-${messageId}@stub>` }];
  }
  if (path === '/v3/account') return [BREVO_MS, 200, { email: 'perf@example.test' }];
  return [0, 404, { message: 'The perf stub has no answer for this path.' }];
}

http
  .createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      } catch {
        // Not JSON: answer from the path alone.
      }
      const path = request.url.split('?')[0];
      const [delay, status, payload] = answer(request.method, path, body);
      console.log(`${request.method} ${path} ${status}`);
      setTimeout(() => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(payload));
      }, delay);
    });
  })
  .listen(8090, '0.0.0.0');
