// SYNTHETIC model of the evaluations (DAT-172): the same distribution/compose/gate/modelo-sintetico.mjs control contract (/__f2/reset, /__f2/script, /__f2/observed; is what
// tests/f2/support/model.ts controls), with a difference: where the script has the quote "$CITACOES", the server swaps it for citationId from all sources in the call context.
// Thus synthetic mode delivers the reference response of each case citing the right sources, without the executable needing to guess identifiers. Runs on the API image only during evaluations.
import http from 'node:http';

let script = [];
const seen = { calls: 0, bytes: 0, lastBody: '', usageOmitted: false };

function citations(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const found = new Set();
  for (const message of messages) {
    const text = String(message?.content ?? '');
    for (const match of text.matchAll(/"citationId":"([^"]+)"/g)) found.add(match[1]);
  }
  return [...found];
}
const json = (response, status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };

http.createServer((request, response) => {
  const chunks = [];
  request.on('data', chunk => chunks.push(chunk));
  request.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = request.url ?? '';
    if (url === '/__f2/reset') { script = []; Object.assign(seen, { calls: 0, bytes: 0, lastBody: '' }); return json(response, 200, { ok: true }); }
    if (url === '/__f2/script') { const input = JSON.parse(raw || '{}'); script = Array.isArray(input.replies) ? input.replies : []; return json(response, 200, { ok: true }); }
    if (url === '/__f2/observed') return json(response, 200, seen);
    if (request.method === 'POST' && url.endsWith('/chat/completions')) {
      seen.calls += 1; seen.bytes += Buffer.byteLength(raw); seen.lastBody = raw;
      let body = {};
      try { body = JSON.parse(raw); } catch { /* Invalid body: responds to pattern */ }
      const cited = citations(body);
      const next = script.length > 0 ? script.shift() : { answer: 'Resposta sintética com as fontes do contexto.', citations: cited };
      let content = typeof next === 'string' ? next : JSON.stringify(next);
      content = content.replace('"$CITACOES"', JSON.stringify(cited).slice(1, -1));
      return json(response, 200, { id: 'sintetico', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: Math.ceil(content.length / 4), total_tokens: Math.ceil((raw.length + content.length) / 4) } });
    }
    json(response, 404, { error: 'not_found' });
  });
}).listen(8080, '0.0.0.0');
