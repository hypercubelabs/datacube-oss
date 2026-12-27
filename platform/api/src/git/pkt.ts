// pkt-line of the Git protocol (4 hexadecimal digits with size including themselves; "0000" is flush).
import { GitFormatError } from './objects.ts';

export const FLUSH = Buffer.from('0000');
export function pkt(data: string | Buffer): Buffer {
  const body = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  if (body.length + 4 > 65520) throw new GitFormatError('pkt-length');
  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, '0')), body]);
}

export class PktReader {
  private pos = 0;
  private readonly buf: Buffer;
  constructor(buf: Buffer) { this.buf = buf; }
  /** Next line; null = flush; undefined = end of data. */
  next(): Buffer | null | undefined {
    if (this.pos >= this.buf.length) return undefined;
    if (this.pos + 4 > this.buf.length) throw new GitFormatError('pkt');
    const head = this.buf.subarray(this.pos, this.pos + 4).toString('latin1');
    if (!/^[0-9a-f]{4}$/.test(head)) throw new GitFormatError('pkt');
    const length = parseInt(head, 16);
    if (length === 0) { this.pos += 4; return null; }
    if (length < 4 || this.pos + length > this.buf.length) throw new GitFormatError('pkt');
    const line = this.buf.subarray(this.pos + 4, this.pos + length);
    this.pos += length;
    return line;
  }
  nextText(): string | null | undefined {
    const line = this.next();
    return line == null ? line : line.toString('utf8').replace(/\n$/, '');
  }
  rest(): Buffer { return this.buf.subarray(this.pos); }
}
