// F2 (DAT-52) Gate SINTETIC Model. Runs within the API image container (node), only during the gate, on the internal network. Speaks the body of chat completions
// (POST .../chat/completions). By default answers {answer, quotes} citing the sources you find in context; the test can route answers and read what has arrived.
import http from 'node:http';

let script = [];
let omitUsage = false;
const seen = { calls: 0, bytes: 0, lastBody: '', usageOmitted: false };

function citations(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const text = String(messages.at(-1)?.content ?? '');
  const start = text.indexOf('[');
  if (start < 0) return [];
  try { return JSON.parse(text.slice(start)).map(entry => entry?.source?.citationId).filter(Boolean); } catch { return []; }
}

const json = (response, status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };

http.createServer((request, response) => {
  const chunks = [];
  request.on('data', chunk => chunks.push(chunk));
  request.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = request.url ?? '';
    if (url === '/__f2/reset') { script = []; omitUsage = false; Object.assign(seen, { calls: 0, bytes: 0, lastBody: '', usageOmitted: false }); return json(response, 200, { ok: true }); }
    if (url === '/__f2/script') { const input = JSON.parse(raw || '{}'); script = Array.isArray(input.replies) ? input.replies : []; omitUsage = input.omitUsage === true; return json(response, 200, { ok: true }); }
    if (url === '/__f2/observed') return json(response, 200, seen);
    if (request.method === 'POST' && url.endsWith('/chat/completions')) {
      seen.calls += 1; seen.bytes += Buffer.byteLength(raw); seen.lastBody = raw; seen.usageOmitted = omitUsage;
      let body = {};
      try { body = JSON.parse(raw); } catch { /* Invalid body: responds to pattern */ }
      const next = script.length > 0 ? script.shift() : { answer: 'Resposta sintética com as fontes do contexto.', citations: citations(body) };
      const content = typeof next === 'string' ? next : JSON.stringify(next);
      return json(response, 200, { id: 'sintetico', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], ...(omitUsage ? {} : { usage: { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: Math.ceil(content.length / 4) } }) });
    }
    json(response, 404, { error: 'not_found' });
  });
}).listen(8080, '0.0.0.0');
