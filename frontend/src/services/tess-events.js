// DAT-174: Real-time Tess invocation events. There is no EventSource here: transport is batch with cookie from the same origin (such
// as real/api.js) and a stream reader. Durable table is source: each durable frame has `id: <seq>`; when reconnecting, the client sends the
// Last-Event-ID manually and discards what you have seen. Text Deltas do not have id and are not replayable. Failed 3 times in a row, or route does not exist:
// the caller returns to the polling of the receipt (even durable state).

/** Read a `text/event-stream` body and return {id, event, date} (date as text) as events close. */
import {phrase} from '../core/i18n.js';
export async function* readSseFrames(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '', id = null, event = 'message', data = [];
  const emit = () => {
    const frame = data.length ? {id, event, data: data.join('\n')} : null;
    id = null; event = 'message'; data = [];
    return frame;
  };
  const line = text => {
    if (text === '') return emit();
    if (text.startsWith(':')) return null;
    const colon = text.indexOf(':');
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'id') id = value;
    else if (field === 'event') event = value;
    return null;
  };
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      let match;
      while ((match = /\r\n|\n|\r/.exec(buffer))) {
        // A CR at the end of the piece could be the beginning of a CRLF: wait for the next.
        if (match[0] === '\r' && match.index + 1 === buffer.length) break;
        const frame = line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
        if (frame) yield frame;
      }
    }
    buffer += decoder.decode();
    if (buffer) { const frame = line(buffer); if (frame) yield frame; }
    const last = emit();
    if (last) yield last;
  } finally {
    try { await reader.cancel(); } catch { /* connection already closed */ }
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(Object.assign(new Error('aborted'), {name: 'AbortError'})); return; }
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), {name: 'AbortError'})); }, {once: true});
});

const parse = text => { try { return JSON.parse(text); } catch { return null; } };
export const seqOf = value => (typeof value === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(value) ? Number(value) : null);

/**
 * * Follow the invocation to the end. onEvent(frame) receives each durable event once, in order of seq ({seq, kind, attempt, payload,
 * at}); onDelta({attempt, text, snapshot?, reset?}) receives the live text.
 * Solves with: {ordered: kind} the server closed after a final event (succeeded, failed, cancelled, effect_uncertain, awaiting_approval);
 * {fallback: true, lastSeq} 3 failed followed or route unavailable: the caller returns to
 * polling; {revoked: true} access has been cut. Cancel
 * `signal` rejects with AbortError. Nothing here executes tool or interprets content: just passes text.
 */
export async function watchInvocation(id, {after = 0, onEvent, onDelta, signal, fetchImpl = globalThis.fetch, maxFailures = 3, baseDelayMs = 300, maxDelayMs = 5000} = {}) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)) throw new Error(phrase('Invalid identifier.'));
  let lastSeq = Number.isSafeInteger(after) && after > 0 ? after : 0;
  let failures = 0;
  for (;;) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
    let progressed = false;
    try {
      const headers = {Accept: 'text/event-stream'};
      if (lastSeq > 0) headers['Last-Event-ID'] = String(lastSeq);
      const response = await fetchImpl(`/v1/agent-invocations/${encodeURIComponent(id)}/events`, {method: 'GET', headers, cache: 'no-store', credentials: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer', signal});
      if (response.status === 401) { const error = new Error(phrase('Your session is no longer valid. Sign in again.')); error.status = 401; throw Object.assign(error, {fatal: true}); }
      if (response.status === 404 && failures === 0 && lastSeq === 0) {
        // Server without route (or hidden invocation): the polling receipt shows the same durable state.
        return {fallback: true, lastSeq};
      }
      if (!response.ok || !response.body) throw new Error(`events_${response.status}`);
      const type = String(response.headers?.get?.('content-type') ?? '');
      if (type && !type.toLowerCase().startsWith('text/event-stream')) throw new Error('events_content_type');
      for await (const frame of readSseFrames(response.body)) {
        progressed = true;
        const data = parse(frame.data);
        if (frame.event === 'revoked') return {revoked: true};
        if (frame.event === 'end') return {ended: data?.reason ?? null, lastSeq};
        if (frame.event === 'error') throw new Error('events_error');
        if (frame.event === 'delta' || frame.event === 'snapshot' || frame.event === 'reset') {
          if (data && typeof data === 'object') onDelta?.({attempt: data.attempt, text: typeof data.text === 'string' ? data.text : '', snapshot: frame.event === 'snapshot', reset: frame.event === 'reset'});
          continue;
        }
        const seq = seqOf(frame.id);
        if (seq === null || !data || typeof data !== 'object') continue;
        // Reconnect without duplicate: what has already been delivered (second <= last) is discarded.
        if (seq <= lastSeq) continue;
        lastSeq = seq;
        onEvent?.(data);
      }
      // The body ended up without `end`: reconects from the last sec.
      failures = progressed ? 0 : failures + 1;
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
      if (error?.fatal) throw error;
      failures = progressed ? 1 : failures + 1;
    }
    if (failures >= maxFailures) return {fallback: true, lastSeq};
    await sleep(Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, failures - 1)), signal);
  }
}
