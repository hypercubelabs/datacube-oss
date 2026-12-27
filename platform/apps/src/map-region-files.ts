// DAT-129: immutable files, stream validation and public output restricted to the catalog.
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInflateRaw, gunzipSync } from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import https from 'node:https';
import dns from 'node:dns/promises';
import { publicHttpsEgress } from '../../ai/router/src/egress.ts';
import { connectTunnel } from '../../ai/router/src/tunnel.ts';

export const regionCatalog = [
  { id: 'brazil', name: 'Brasil', path: 'south-america/brazil/brazil' },
  { id: 'japan', name: 'Japão', path: 'asia/japan/japan' },
  { id: 'france', name: 'Europa · França', path: 'europe/france/france' },
  { id: 'germany', name: 'Europa · Alemanha', path: 'europe/germany/germany' },
  { id: 'alps', name: 'Europa · Alpes', path: 'europe/alps/alps' },
  { id: 'andorra', name: 'Europa · Andorra', path: 'europe/andorra/andorra' },
].map(r => ({ id: r.id, name: r.name, source: `https://data.bbbike.org/osm/pmtiles/region/${r.path}.osm.pmtiles-shortbread.zip` }));
export const reserveBytes = 64 * 1024 * 1024;
export class MapFileError extends Error {}
export function regionDirectory(root: string, tenant: string, workspace: string) {
  return path.join(root, createHash('sha256').update(JSON.stringify([tenant, workspace])).digest('hex'));
}
export async function freeBytes(dir: string) {
  await fsp.mkdir(dir, { recursive: true });
  const s = await fsp.statfs(dir); return s.bavail * s.bsize;
}
export async function space(dir: string, needed: number) {
  if (!Number.isSafeInteger(needed) || needed < 0 || await freeBytes(dir) < needed + reserveBytes) throw new MapFileError('insufficient_space');
}
export async function hashFile(file: string, algorithm = 'sha256') {
  const hash = createHash(algorithm); for await (const block of fs.createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}
// Do not accept the client URL. Do not follow redirects, nor use implicit proxies.
export async function publicMapRequest(url: string, signal: AbortSignal) {
  const policy = publicHttpsEgress({ hosts: ['data.bbbike.org'] });
  const target = policy.check(url);
  let socket: import('node:net').Socket | undefined;
  const proxy = process.env.DATACUBE_MAP_EGRESS_PROXY;
  const addresses = proxy ? [] : policy.admit(target, (await dns.lookup(target.hostname, { all: true })).map(r => r.address));
  if (proxy) socket = await connectTunnel(proxy, target.hostname, signal, 10000);
  const agent = socket ? new https.Agent({ keepAlive: false }) : false;
  if (agent) agent.createConnection = () => socket! as import('node:tls').TLSSocket;
  return new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = https.get(url, { signal, agent, ...(!socket ? { family: addresses[0]!.includes(':') ? 6 : 4, lookup: (_h, _opts, done) => done(null, addresses[0]!, addresses[0]!.includes(':') ? 6 : 4) } : {}) }, res => {
      res.once('close',()=>{if(agent)agent.destroy();});
      if (res.statusCode !== 200) { res.destroy(); reject(new MapFileError('source_unavailable')); } else resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new MapFileError('source_unavailable')));
    req.on('error', error=>{if(agent)agent.destroy();socket?.destroy();reject(error);});
  });
}
export async function downloadArchive(source: string, file: string, signal: AbortSignal, progress: (bytes: number, total: number) => Promise<void>) {
  const check = await publicMapRequest(source + '.md5', signal);
  let checksum = ''; for await (const b of check) { checksum += b.toString(); if (checksum.length > 1024) throw new MapFileError('integrity_failed'); }
  const expected = /^([a-f0-9]{32})\s/.exec(checksum)?.[1];
  if (!expected) throw new MapFileError('integrity_failed');
  const response = await publicMapRequest(source, signal);
  const total = Number(response.headers['content-length']);
  try {
    if (!Number.isSafeInteger(total) || total < 123 || total > 32 * 1024 ** 3) throw new MapFileError('invalid_archive');
    await space(path.dirname(file), total * 6);
    const hash = createHash('md5'); let bytes = 0, last = 0, checkedBytes = 0;
    const meter = new Transform({ transform(block: Buffer, _enc, done) {
      bytes += block.length; hash.update(block);
      if (bytes > total) return done(new MapFileError('integrity_failed'));
      if (bytes-checkedBytes>=1048576 || Date.now() - last > 1000) { last = Date.now(); checkedBytes=bytes; space(path.dirname(file), block.length).then(()=>progress(bytes, total)).then(() => done(null, block), done); } else done(null, block);
    } });
    await pipeline(response, meter, fs.createWriteStream(file), { signal });
    if (bytes !== total || hash.digest('hex') !== expected) throw new MapFileError('integrity_failed');
    await progress(bytes, total);
    return total;
  } finally { response.destroy(); }
}
// Extracts only the PMTiles entry. Never uses ZIP names as paths on disk.
export async function extractRegion(archive: string, output: string, maxBytes: number, signal: AbortSignal) {
  const fd = await fsp.open(archive, 'r');
  try {
    const total = (await fd.stat()).size, tail = Buffer.alloc(Math.min(total, 65557));
    await fd.read(tail, 0, tail.length, total - tail.length);
    let end = tail.length - 22; while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new MapFileError('invalid_archive');
    const length = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
    if (length > 1048576 || offset + length > total) throw new MapFileError('invalid_archive');
    const dir = Buffer.alloc(length); await fd.read(dir, 0, length, offset);
    let found: { start: number; size: number; expanded: number; method: number } | undefined;
    for (let pos = 0; pos + 46 <= dir.length;) {
      if (dir.readUInt32LE(pos) !== 0x02014b50) throw new MapFileError('invalid_archive');
      const method = dir.readUInt16LE(pos + 10), size = dir.readUInt32LE(pos + 20), expanded = dir.readUInt32LE(pos + 24), n = dir.readUInt16LE(pos + 28), extra = dir.readUInt16LE(pos + 30), comment = dir.readUInt16LE(pos + 32), local = dir.readUInt32LE(pos + 42);
      const name = dir.subarray(pos + 46, pos + 46 + n).toString('utf8');
      if (name.endsWith('.pmtiles')) {
        if (found || ![0, 8].includes(method) || !expanded || expanded > maxBytes || size === 0xffffffff || local === 0xffffffff) throw new MapFileError('invalid_archive');
        const header = Buffer.alloc(30); await fd.read(header, 0, 30, local);
        if (header.readUInt32LE() !== 0x04034b50) throw new MapFileError('invalid_archive');
        const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        if (start + size > total) throw new MapFileError('invalid_archive');
        found = { start, size, expanded, method };
      }
      pos += 46 + n + extra + comment;
    }
    if (!found) throw new MapFileError('invalid_archive');
    await space(path.dirname(output), found.expanded);
    let bytes = 0, last = 0, checkedBytes = 0;
    const limit = new Transform({ transform(b: Buffer, _e, done) {
      bytes += b.length;
      if(bytes>found!.expanded)return done(new MapFileError('integrity_failed'));
      if(bytes-checkedBytes>=1048576||Date.now()-last>1000){last=Date.now();checkedBytes=bytes;space(path.dirname(output),b.length).then(()=>done(null,b),done);}else done(null,b);
    } });
    const input = fs.createReadStream(archive, { start: found.start, end: found.start + found.size - 1 });
    if (found.method === 8) await pipeline(input, createInflateRaw(), limit, fs.createWriteStream(output), { signal });
    else await pipeline(input, limit, fs.createWriteStream(output), { signal });
    if (bytes !== found.expanded) throw new MapFileError('integrity_failed');
  } finally { await fd.close(); }
}
export async function inspectRegion(file: string, expected?: { bytes: number; sha256: string }) {
  const fd = await fsp.open(file, 'r');
  try {
    const bytes = (await fd.stat()).size, h = Buffer.alloc(127);
    await fd.read(h, 0, h.length, 0);
    if (bytes < 127 || h.subarray(0, 7).toString() !== 'PMTiles' || h[7] !== 3 || h[99] !== 1 || ![1, 2].includes(h[97]!) || ![1, 2].includes(h[98]!) || h[100]! > h[101]! || h[101]! > 18) throw new MapFileError('invalid_pmtiles');
    for (const [offset, length] of [[8, 16], [24, 32], [40, 48], [56, 64]]) {
      const start = Number(h.readBigUInt64LE(offset!)), size = Number(h.readBigUInt64LE(length!));
      if (!Number.isSafeInteger(start + size) || start < 127 || start + size > bytes) throw new MapFileError('invalid_pmtiles');
    }
    const len = Number(h.readBigUInt64LE(32));
    if (len > 1048576) throw new MapFileError('invalid_pmtiles');
    const raw = Buffer.alloc(len); await fd.read(raw, 0, len, Number(h.readBigUInt64LE(24)));
    let metadata;
    try { metadata = JSON.parse((h[97] === 2 ? gunzipSync(raw, { maxOutputLength: 1048576 }) : raw).toString()); } catch { throw new MapFileError('invalid_pmtiles'); }
    const layers = metadata.vector_layers?.map((l: { id: string }) => l.id);
    if (!Array.isArray(layers) || !layers.includes('streets') || !layers.includes('place_labels') || !layers.includes('boundaries')) throw new MapFileError('unsupported_schema');
    const bounds = [102, 106, 110, 114].map(p => h.readInt32LE(p) / 1e7);
    if (bounds[0]! < -180 || bounds[2]! > 180 || bounds[1]! < -90 || bounds[3]! > 90 || bounds[0]! >= bounds[2]! || bounds[1]! >= bounds[3]!) throw new MapFileError('invalid_pmtiles');
    const sha256 = await hashFile(file);
    if (expected && (bytes !== expected.bytes || sha256 !== expected.sha256)) throw new MapFileError('integrity_failed');
    return { bytes, sha256, bounds, minZoom: h[100]!, maxZoom: h[101]! };
  } finally { await fd.close(); }
}
