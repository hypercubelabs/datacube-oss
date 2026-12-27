// Notification transport: Every connection passes through CONNECT to the gateway.
// Endpoint, credentials, upstream error and body never get into error messages.
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { parseListedHost, publicHttpsEgress } from '@datacube/ai-router';

export type NotificationConfig =
  | { type: 'email'; host: string; port: 465 | 443; username: string; password: string; from: string; recipients: string[] }
  | { type: 'slack'; url: string }
  // Basic Auth (SET-29): User and password together or neither; never log in or error message.
  | { type: 'webhook'; url: string; username?: string; password?: string }
  // R3B (ALR-10): Microsoft Teams (channel webhook URL) and PagerDuty (address of the events API v2) integration key, wehooks below as in the reference.
  | { type: 'teams'; url: string }
  | { type: 'pagerduty'; integrationKey: string };
/** PagerDuty Events API v2 uses a fixed endpoint. The integration key selects the service. Allow events.pagerduty.com:443 for outbound traffic. */
export const PAGERDUTY_EVENTS_URL = 'https://events.pagerduty.com/v2/enqueue';
/**
 * * Subject and body come together, only from the alert template (Customize template); without them it is worth the default message (name, state and link). html only exists
 * with them when the model uses {{QUERY_RESULT_TABLE}}: e-mail goes in multipart/alternative (text and HTML); Slack and webhook get the text.
 */
export interface NotificationEvent { name: string; state: string; link: string; subject?: string; body?: string; html?: string; dashboardPng?: Buffer }
export const MAX_DASHBOARD_IMAGE_BYTES = 2 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const isDashboardPng = (value: unknown): value is Buffer => Buffer.isBuffer(value) && value.length > pngSignature.length
  && value.length <= MAX_DASHBOARD_IMAGE_BYTES && value.subarray(0, pngSignature.length).equals(pngSignature);
export interface SendContext { deliveryId: string; beforeSend(): Promise<void> }
export class NotificationTransportError extends Error {
  readonly code: 'destination_denied' | 'unavailable' | 'network' | 'rejected' | 'timeout';
  constructor(code: 'destination_denied' | 'unavailable' | 'network' | 'rejected' | 'timeout') {
    super(`notification:${code}`); this.code = code; this.name = 'NotificationTransportError';
  }
}
const denied = (): never => { throw new NotificationTransportError('destination_denied'); };
const mail = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
// Template body: multiple lines; other control characters stay out.
const multiline = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
// The filled body grows with the result variables (cem lines); the HTML part only appears with subject and body.
const eventKeys = (event: NotificationEvent) => { const keys = Object.keys(event).filter(key => key !== 'dashboardPng').sort().join(','); return keys === 'link,name,state' || (keys === 'body,link,name,state,subject' || keys === 'body,html,link,name,state,subject' && typeof event.html === 'string' && event.html.length <= 128000 && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(event.html)) && text(event.subject, 200) && multiline(event.body, 32000); };
export function validNotificationConfig(input: unknown): input is NotificationConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const c = input as Record<string, unknown>;
  const keys = Object.keys(c).sort().join(',');
  if (c.type === 'slack' || c.type === 'teams') return keys === 'type,url' && text(c.url, 4096);
  if (c.type === 'pagerduty') return keys === 'integrationKey,type' && typeof c.integrationKey === 'string' && /^[A-Za-z0-9]{32}$/.test(c.integrationKey);
  if (c.type === 'webhook') return text(c.url, 4096) && (keys === 'type,url' || keys === 'password,type,url,username' && text(c.username, 254) && !String(c.username).includes(':') && text(c.password, 4096));
  return c.type === 'email' && keys === 'from,host,password,port,recipients,type,username' && text(c.host, 253) && (c.port === 465 || c.port === 443)
    && text(c.username, 254) && text(c.password, 4096) && typeof c.from === 'string' && c.from.length <= 254 && mail.test(c.from)
    && Array.isArray(c.recipients) && c.recipients.length >= 1 && c.recipients.length <= 50 && c.recipients.every(r => typeof r === 'string' && r.length <= 254 && mail.test(r));
}

function proxyUrl(value: string): URL {
  let u: URL; try { u = new URL(value); } catch { throw new NotificationTransportError('unavailable'); }
  if (u.protocol !== 'http:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new NotificationTransportError('unavailable');
  return u;
}
// The gateway solves and fixes the public IP. The API only knows the host, never opens external TCP.
function tunnel(proxy: URL, host: string, port: number, signal: AbortSignal, ca?: tls.ConnectionOptions['ca']): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    let rawSocket: net.Socket | undefined, secure: tls.TLSSocket | undefined, settled = false;
    const req = http.request({ hostname: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${host}:${port}`, agent: false, headers: { host: `${host}:${port}` } });
    const abort = () => finish(new NotificationTransportError('timeout'));
    const finish = (error?: NotificationTransportError) => {
      if (settled) return; settled = true; signal.removeEventListener('abort', abort);
      if (error) { req.destroy(); rawSocket?.destroy(); secure?.destroy(); reject(error); } else resolve(secure!);
    };
    req.on('error', () => finish(new NotificationTransportError('network')));
    req.on('connect', (response, socket, head) => {
      rawSocket = socket;
      if (settled || response.statusCode !== 200 || head.length) { socket.destroy(); finish(new NotificationTransportError('destination_denied')); return; }
      secure = tls.connect({ socket, servername: host, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'], ...(ca?{ca}:{}) });
      secure.on('error', () => finish(new NotificationTransportError('network')));
      secure.once('secureConnect', () => finish());
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort(); else req.end();
  });
}

class SocketAgent extends http.Agent {
  private readonly socket: net.Socket;
  constructor(socket: net.Socket) { super({ keepAlive: false, maxSockets: 1 }); this.socket = socket; }
  override createConnection(): net.Socket { return this.socket; }
}

async function post(socket: tls.TLSSocket, url: URL, body: string, deliveryId: string, signal: AbortSignal, authorization?: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const agent = new SocketAgent(socket);
    const req = http.request({ hostname: url.hostname, port: 443, method: 'POST', path: url.pathname + url.search, agent, signal,
      headers: { host: url.hostname, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'idempotency-key': deliveryId, connection: 'close', ...(authorization ? { authorization } : {}) } }, res => {
      let bytes = 0;
      res.on('data', chunk => { bytes += chunk.length; if (bytes > 4096) { req.destroy(); reject(new NotificationTransportError('rejected')); } });
      res.once('error', () => reject(new NotificationTransportError('network')));
      res.once('end', () => res.statusCode && res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new NotificationTransportError('rejected')));
      res.resume();
    });
    req.once('error', () => reject(new NotificationTransportError(signal.aborted ? 'timeout' : 'network')));
    req.end(body);
  });
}

// Parser SMTP limited; never interprets server text as instruction.
class SmtpReader {
  private readonly socket: tls.TLSSocket;
  private buffer = '';
  private lines: string[] = [];
  private pending: { resolve(value: number): void; reject(error: Error): void } | null = null;
  private failure: Error | null = null;
  constructor(socket: tls.TLSSocket) {
    this.socket = socket;
    socket.on('data', (bytes: Buffer) => {
      this.buffer += bytes.toString('utf8');
      if (this.buffer.length > 16384) { this.fail(); return; }
      for (;;) {
        const end = this.buffer.indexOf('\r\n'); if (end < 0) break;
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 2);
        if (line.length > 1000 || !/^\d{3}[- ]/.test(line)) { this.fail(); return; }
        this.lines.push(line); if (this.lines.length > 50) { this.fail(); return; }
      }
      this.flush();
    });
    socket.on('error', () => this.fail()); socket.on('close', () => this.fail());
  }
  private fail() { this.failure = new NotificationTransportError('network'); this.pending?.reject(this.failure); this.pending = null; }
  private flush() {
    if (!this.pending) return;
    const end = this.lines.findIndex(line => line[3] === ' '); if (end < 0) return;
    const lines = this.lines.splice(0, end + 1), code = Number(lines[0]!.slice(0, 3));
    const pending = this.pending; this.pending = null;
    if (lines.some(line => Number(line.slice(0, 3)) !== code)) pending.reject(new NotificationTransportError('rejected')); else pending.resolve(code);
  }
  read(): Promise<number> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => { this.pending = { resolve, reject }; this.flush(); });
  }
  async command(command: string, allowed: number[]) { this.socket.write(command + '\r\n'); if (!allowed.includes(await this.read())) throw new NotificationTransportError('rejected'); }
}

async function smtp(socket: tls.TLSSocket, config: Extract<NotificationConfig, { type: 'email' }>, event: NotificationEvent, ctx: SendContext): Promise<void> {
  const reader = new SmtpReader(socket);
  if (await reader.read() !== 220) throw new NotificationTransportError('rejected');
  await ctx.beforeSend();
  await reader.command('EHLO datacube', [250]);
  await reader.command('AUTH PLAIN ' + Buffer.from(`\0${config.username}\0${config.password}`).toString('base64'), [235]);
  await reader.command(`MAIL FROM:<${config.from}>`, [250]);
  for (const recipient of config.recipients) await reader.command(`RCPT TO:<${recipient}>`, [250, 251]);
  await reader.command('DATA', [354]);
  const base64 = (value: string | Buffer) => (typeof value === 'string' ? Buffer.from(value, 'utf8') : value).toString('base64').match(/.{1,76}/g)!.join('\r\n');
  const body = base64(event.body !== undefined ? `${event.body}\n` : `${event.name}\n${event.state}\n${event.link}\n`);
  const subject = Buffer.from(event.subject ?? `${event.name}: ${event.state}`, 'utf8').toString('base64');
  const head = [`From: <${config.from}>`, `To: ${config.recipients.map(r => `<${r}>`).join(', ')}`, `Subject: =?UTF-8?B?${subject}?=`, `Message-ID: <${ctx.deliveryId}@datacube>`, 'MIME-Version: 1.0'];
  // With HTML (result table), multipart/alternative: the e-mail client shows HTML and those who do not read HTML get the text.
  const boundary = `datacube-${ctx.deliveryId}`;
  const content = event.html === undefined ? ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body]
    : [`Content-Type: multipart/alternative; boundary="${boundary}"`, '', `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body,
      `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64(`<!doctype html><html><body>${event.html}</body></html>`), `--${boundary}--`];
  const mixed = `${boundary}-mixed`;
  const payload = event.dashboardPng === undefined ? content
    : [`Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, ...content,
      `--${mixed}`, 'Content-Type: image/png', 'Content-Disposition: attachment; filename="dashboard.png"',
      'Content-Transfer-Encoding: base64', '', base64(event.dashboardPng), `--${mixed}--`];
  const message = [...head, ...payload, '.'].join('\r\n');
  await reader.command(message, [250]);
  // Acceptance of DATA is the receipt; QUIT failure does not repeat accepted message.
  socket.end('QUIT\r\n');
}

const absolute = (link: string) => /^https?:\/\//i.test(link);
/**
 * * Microsoft Teams: Message with an Adaptive Card, the format that Teams (Workflows) channel webhooks accept. Title, text and when the
 * link is absolute, the Open button. Text only: HTML of the result table is in e-mail, as in Slack.
 */
function teamsCard(event: NotificationEvent) {
  const title = event.subject ?? `${event.name}: ${event.state}`, text = event.body ?? event.link;
  return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
    body: [{ type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true }, { type: 'TextBlock', text, wrap: true }],
    ...(absolute(event.link) ? { actions: [{ type: 'Action.OpenUrl', title: 'Open', url: event.link }] } : {}),
  } }] };
}
// PagerDuty gravity: alert triggered and failure require action from those on duty; warning duration is warning; the rest is information.
const severity = (state: string) => ['triggered', 'failed', 'error', 'timed_out'].includes(state) ? 'error' : state === 'duration_warning' ? 'warning' : 'info';
/** PagerDuty Events API v2: a trigger event per delivery (dedup_key = delivery id, so repetition does not duplicate the incident). */
function pagerDutyEvent(routingKey: string, event: NotificationEvent, deliveryId: string) {
  return { routing_key: routingKey, event_action: 'trigger', dedup_key: deliveryId, payload: { summary: (event.subject ?? `${event.name}: ${event.state}`).slice(0, 1024), source: 'Datacube', severity: severity(event.state), custom_details: { name: event.name, state: event.state, ...(event.body !== undefined ? { body: event.body } : {}) } },
    ...(absolute(event.link) ? { links: [{ href: event.link, text: event.name }] } : {}) };
}

export function createNotificationTransport(options: { proxy: string; hosts: readonly string[]; ca?: tls.ConnectionOptions['ca'] }) {
  const listed = options.hosts.map(parseListedHost);
  if (listed.some(v => !v)) throw new NotificationTransportError('unavailable');
  const gate = publicHttpsEgress({ hosts: listed.map(v => v!.host), ports: [443, 465] });
  const target = (c: NotificationConfig): { host: string; port: number; url?: URL } => {
    if (!validNotificationConfig(c)) return denied();
    let host: string, port: number, url: URL | undefined;
    if (c.type === 'email') { host = c.host; port = c.port; }
    else {
      const href = c.type === 'pagerduty' ? PAGERDUTY_EVENTS_URL : c.url;
      try { url = new URL(href); } catch { return denied(); }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || /[\r\n\u0000]/.test(href) || /%0[ad]/i.test(href)) return denied();
      host = url.hostname; port = Number(url.port || 443); if (port !== 443) return denied();
    }
    const checked = gate.check(`https://${host}:${port}`);
    if (!listed.some(v => v!.host === checked.hostname && v!.port === port)) return denied();
    return { host: checked.hostname, port, ...(url ? { url } : {}) };
  };
  return {
    validate(config: NotificationConfig): void { try { target(config); proxyUrl(options.proxy); } catch (e) { if (e instanceof NotificationTransportError) throw e; denied(); } },
    async send(config: NotificationConfig, event: NotificationEvent, ctx: SendContext): Promise<void> {
      if (!eventKeys(event) || !text(event.name, 200) || !text(event.state, 64) || !text(event.link, 1024) || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(ctx.deliveryId)) return denied();
      if ('dashboardPng' in event && (config.type !== 'email' || !isDashboardPng(event.dashboardPng))) return denied();
      let socket: tls.TLSSocket | undefined;
      const signal = AbortSignal.timeout(20_000);
      const abort = () => socket?.destroy(new NotificationTransportError('timeout'));
      signal.addEventListener('abort', abort, { once: true });
      try {
        const destination = target(config);
        socket = await tunnel(proxyUrl(options.proxy), destination.host, destination.port, signal, options.ca);
        if (config.type === 'email') await smtp(socket, config, event, ctx);
        else {
          await ctx.beforeSend();
          const slack=(v:string)=>v.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
          const body = config.type === 'slack'
            ? { text: event.body !== undefined ? `${slack(event.subject!)}\n${slack(event.body)}` : `${slack(event.name)}: ${slack(event.state)}\n${slack(event.link)}` }
            : config.type === 'teams' ? teamsCard(event)
            : config.type === 'pagerduty' ? pagerDutyEvent(config.integrationKey, event, ctx.deliveryId)
            : { name: event.name, state: event.state, link: event.link, ...(event.body !== undefined ? { subject: event.subject, body: event.body } : {}) };
          const basic = config.type === 'webhook' && config.username !== undefined ? `Basic ${Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')}` : undefined;
          await post(socket, destination.url!, JSON.stringify(body), ctx.deliveryId, signal, basic);
        }
      } catch (error) { if (error instanceof NotificationTransportError) throw error; throw new NotificationTransportError(signal.aborted ? 'timeout' : 'network'); }
      finally { signal.removeEventListener('abort', abort); socket?.destroy(); }
    },
  };
}
export type NotificationTransport = ReturnType<typeof createNotificationTransport>;
