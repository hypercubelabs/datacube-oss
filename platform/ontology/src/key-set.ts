import { hash } from 'node:crypto';

/**
 * * Set of ids outside the V8 Heap (DAT-339): each id turns the 128 first bits of SHA-256 into an open address table. An `Set` of 500 thousand ids does not fit next
 * to the rest in the 96 MiB of the dispatcher's heap; here are 16 bytes per position (16 MiB with 500 thousand). Just add and query.
 */
export class KeySet {
  size = 0;
  private slots = new BigUint64Array(2 * 1024);

  has(id: string): boolean { return this.slots[2 * this.locate(...words(id))] !== 0n; }

  /** false if the id was already in the set. */
  add(id: string): boolean {
    const [high, low] = words(id);
    let at = this.locate(high, low);
    if (this.slots[2 * at] !== 0n) return false;
    if ((this.size + 1) * 4 > this.slots.length / 2 * 3) { this.grow(); at = this.locate(high, low); }
    this.slots[2 * at] = high;
    this.slots[2 * at + 1] = low;
    this.size += 1;
    return true;
  }

  /** The id position, or the vacancy where he would enter. */
  private locate(high: bigint, low: bigint): number {
    const mask = this.slots.length / 2 - 1;
    let at = Number(low & 0xffffffffn) & mask;
    while (this.slots[2 * at] !== 0n && (this.slots[2 * at] !== high || this.slots[2 * at + 1] !== low)) at = (at + 1) & mask;
    return at;
  }

  private grow(): void {
    const old = this.slots;
    this.slots = new BigUint64Array(old.length * 2);
    for (let i = 0; i < old.length; i += 2) {
      if (old[i] === 0n) continue;
      const at = this.locate(old[i]!, old[i + 1]!);
      this.slots[2 * at] = old[i]!;
      this.slots[2 * at + 1] = old[i + 1]!;
    }
  }
}

/** Zero marks the vague position: the first word is never zero. */
function words(id: string): [bigint, bigint] {
  const bytes = hash('sha256', id, 'buffer');
  return [bytes.readBigUInt64LE(0) || 1n, bytes.readBigUInt64LE(8)];
}
