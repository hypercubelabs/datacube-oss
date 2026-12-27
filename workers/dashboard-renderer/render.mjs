import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export const MAX_HTML_BYTES = 256 * 1024;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const exec = promisify(execFile);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export async function renderDashboard(browser, html) {
  if (Buffer.byteLength(html) > MAX_HTML_BYTES) throw new RangeError('dashboard render input exceeds the limit');
  const dir = await mkdtemp(join(tmpdir(), 'datacube-dashboard-'));
  try {
    const input = join(dir, 'dashboard.html'), output = join(dir, 'dashboard.png');
    await writeFile(input, html, { mode: 0o600 });
    await exec(browser, [
      '--headless', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
      '--disable-extensions', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
      '--window-size=1200,1520', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${join(dir, 'profile')}`, `--screenshot=${output}`, pathToFileURL(input).href,
    ], { timeout: 9000, maxBuffer: 32768, windowsHide: true });
    const size = (await stat(output)).size;
    if (size <= png.length || size > MAX_IMAGE_BYTES) throw new RangeError('dashboard render output exceeds the limit');
    const image = await readFile(output);
    if (!image.subarray(0, png.length).equals(png)) throw new Error('dashboard renderer did not return a PNG');
    return image;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
