// Git package (packfile v2/v3): read with limits and mount the push package. No "fine" package: every delta needs the base
// within the same package (the order never announces thin-pack). Limits checked before decompressing (declared size) and during
// (maxOutputLength of zlib): a tampered or too large package is refused without bursting memory.
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { GitFormatError, objectId } from './objects.ts';
import type { GitObjectType } from './objects.ts';

export interface PackLimits { maxObjects: number; maxObjectBytes: number; maxTotalBytes: number; maxDeltaDepth?: number }
export interface GitObject { type: GitObjectType; body: Buffer }
export class PackLimitError extends Error { constructor() { super('pack-limit'); this.name = 'PackLimitError'; } }

const TYPES: Record<number, GitObjectType | 'ofs_delta' | 'ref_delta'> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag', 6: 'ofs_delta', 7: 'ref_delta' };
const CODES: Record<GitObjectType, number> = { commit: 1, tree: 2, blob: 3, tag: 4 };

function inflate(buf: Buffer, pos: number, size: number): { body: Buffer; used: number } {
  try {
    const { buffer, engine } = inflateSync(buf.subarray(pos), { info: true, maxOutputLength: Math.max(size, 1) }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (buffer.length !== size) throw new GitFormatError('pack-size');
    return { body: buffer, used: engine.bytesWritten };
  } catch (e) {
    if (e instanceof GitFormatError) throw e;
    if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new GitFormatError('pack-size');
    throw new GitFormatError('pack-zlib');
  }
}

function varint(delta: Buffer, pos: number): [number, number] {
  let value = 0, shift = 0, c: number;
  do {
    if (pos >= delta.length || shift > 49) throw new GitFormatError('delta');
    c = delta[pos++]!; value += (c & 0x7f) * 2 ** shift; shift += 7;
  } while (c & 0x80);
  return [value, pos];
}

export function applyDelta(base: Buffer, delta: Buffer, maxBytes: number): Buffer {
  let pos = 0, source: number, target: number;
  [source, pos] = varint(delta, pos); [target, pos] = varint(delta, pos);
  if (source !== base.length) throw new GitFormatError('delta-base');
  if (target > maxBytes) throw new PackLimitError();
  const out = Buffer.allocUnsafe(target);
  let written = 0;
  while (pos < delta.length) {
    const op = delta[pos++]!;
    if (op & 0x80) {
      let offset = 0, size = 0;
      for (let bit = 0; bit < 4; bit++) if (op & (1 << bit)) { if (pos >= delta.length) throw new GitFormatError('delta'); offset += delta[pos++]! * 2 ** (8 * bit); }
      for (let bit = 0; bit < 3; bit++) if (op & (16 << bit)) { if (pos >= delta.length) throw new GitFormatError('delta'); size += delta[pos++]! * 2 ** (8 * bit); }
      if (size === 0) size = 0x10000;
      if (offset + size > base.length || written + size > target) throw new GitFormatError('delta-copy');
      base.copy(out, written, offset, offset + size); written += size;
    } else if (op) {
      if (pos + op > delta.length || written + op > target) throw new GitFormatError('delta-insert');
      delta.copy(out, written, pos, pos + op); written += op; pos += op;
    } else throw new GitFormatError('delta-op');
  }
  if (written !== target) throw new GitFormatError('delta-size');
  return out;
}

interface Raw { offset: number; type: GitObjectType | 'ofs_delta' | 'ref_delta'; body: Buffer; baseOffset?: number; baseSha?: string }

/** Read the entire package and return the objects by hash. Check the SHA-1 signature of the end of the package. */
export function parsePack(buf: Buffer, limits: PackLimits): Map<string, GitObject> {
  if (buf.length < 32 || buf.subarray(0, 4).toString('latin1') !== 'PACK') throw new GitFormatError('pack-header');
  const version = buf.readUInt32BE(4), count = buf.readUInt32BE(8);
  if (version !== 2 && version !== 3) throw new GitFormatError('pack-version');
  if (count > limits.maxObjects) throw new PackLimitError();
  const end = buf.length - 20;
  if (!createHash('sha1').update(buf.subarray(0, end)).digest().equals(buf.subarray(end))) throw new GitFormatError('pack-checksum');
  const raws: Raw[] = [], byOffset = new Map<number, Raw>();
  let pos = 12, total = 0;
  for (let n = 0; n < count; n++) {
    const offset = pos;
    if (pos >= end) throw new GitFormatError('pack-truncated');
    let c = buf[pos++]!;
    const code = (c >> 4) & 7, type = TYPES[code];
    let size = c & 15, shift = 4;
    while (c & 0x80) { if (pos >= end || shift > 49) throw new GitFormatError('pack-header'); c = buf[pos++]!; size += (c & 0x7f) * 2 ** shift; shift += 7; }
    if (!type) throw new GitFormatError('pack-type');
    if (size > limits.maxObjectBytes) throw new PackLimitError();
    const raw: Raw = { offset, type, body: Buffer.alloc(0) };
    if (type === 'ofs_delta') {
      c = buf[pos++]!; let back = c & 0x7f;
      while (c & 0x80) { if (pos >= end || back > 2 ** 45) throw new GitFormatError('pack-ofs'); c = buf[pos++]!; back = (back + 1) * 128 + (c & 0x7f); }
      raw.baseOffset = offset - back;
      if (back <= 0 || raw.baseOffset < 12) throw new GitFormatError('pack-ofs');
    } else if (type === 'ref_delta') {
      if (pos + 20 > end) throw new GitFormatError('pack-ref');
      raw.baseSha = buf.subarray(pos, pos + 20).toString('hex'); pos += 20;
    }
    const { body, used } = inflate(buf.subarray(0, end), pos, size);
    total += body.length;
    if (total > limits.maxTotalBytes) throw new PackLimitError();
    raw.body = body; pos += used;
    raws.push(raw); byOffset.set(offset, raw);
  }
  if (pos !== end) throw new GitFormatError('pack-trailing');
  const objects = new Map<string, GitObject>(), resolved = new Map<number, GitObject>();
  const depth = limits.maxDeltaDepth ?? 64;
  /** Solve the object; null = base REF_DELTA not yet known (try again in the next round). */
  function resolve(raw: Raw, level: number): GitObject | null {
    const done = resolved.get(raw.offset);
    if (done) return done;
    if (level > depth) throw new GitFormatError('delta-depth');
    let object: GitObject;
    if (raw.type !== 'ofs_delta' && raw.type !== 'ref_delta') object = { type: raw.type, body: raw.body };
    else {
      let base: GitObject | null | undefined;
      if (raw.type === 'ofs_delta') { const b = byOffset.get(raw.baseOffset!); if (!b) throw new GitFormatError('delta-base'); base = resolve(b, level + 1); }
      else base = objects.get(raw.baseSha!);
      if (!base) return null;
      const body = applyDelta(base.body, raw.body, limits.maxObjectBytes);
      total += body.length;
      if (total > limits.maxTotalBytes) throw new PackLimitError();
      object = { type: base.type, body };
    }
    resolved.set(raw.offset, object);
    objects.set(objectId(object.type, object.body), object);
    return object;
  }
  let pending = raws;
  while (pending.length) {
    const next = pending.filter(raw => !resolve(raw, 0));
    // No progress: the basis of some REF_DELTA is not in the package (fine or tampered pack).
    if (next.length === pending.length) throw new GitFormatError('thin-pack');
    pending = next;
  }
  return objects;
}

/** Package v2 without deltas: each entire compressed object, followed by the SHA-1 package. */
export function buildPack(objects: GitObject[]): Buffer {
  const head = Buffer.alloc(12);
  head.write('PACK', 0, 'latin1'); head.writeUInt32BE(2, 4); head.writeUInt32BE(objects.length, 8);
  const parts: Buffer[] = [head];
  for (const object of objects) {
    let size = object.body.length;
    const bytes = [(CODES[object.type] << 4) | (size & 15)];
    size = Math.floor(size / 16);
    while (size > 0) { bytes[bytes.length - 1]! |= 0x80; bytes.push(size & 0x7f); size = Math.floor(size / 128); }
    parts.push(Buffer.from(bytes), deflateSync(object.body));
  }
  const body = Buffer.concat(parts);
  return Buffer.concat([body, createHash('sha1').update(body).digest()]);
}
