import { request } from 'node:http';
import { isDashboardPng, MAX_DASHBOARD_IMAGE_BYTES, NotificationTransportError } from '@datacube/notifications/transport';

export async function renderDashboardSnapshot(socketPath: string, html: string): Promise<Buffer> {
  const body = Buffer.from(html, 'utf8');
  return new Promise((resolve, reject) => {
    const failure = () => reject(new NotificationTransportError('unavailable'));
    const outbound = request({ socketPath, path: '/render', method: 'POST', signal: AbortSignal.timeout(11000),
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length } }, response => {
      if (response.statusCode !== 200 || response.headers['content-type'] !== 'image/png') {
        response.destroy();
        failure();
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_DASHBOARD_IMAGE_BYTES) {
          response.destroy();
          failure();
        } else chunks.push(chunk);
      });
      response.once('error', failure);
      response.once('end', () => {
        const image = Buffer.concat(chunks);
        if (!isDashboardPng(image)) failure(); else resolve(image);
      });
    });
    outbound.once('error', failure);
    outbound.end(body);
  });
}
