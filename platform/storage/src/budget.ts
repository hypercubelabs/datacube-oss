// Byte limit in flight: who reads whole objects to hash (each reading saves the file in memory, and the arrayBuffer of the fetish
// reaches ~2x the size while mounting) asks here, before reading, how much it will occupy and returns when finishing.
// do not fit wait; API has little memory (mem_limit 384m), so several large files together can never add more than the limit.

export class ByteBudget {
  private inFlight = 0;
  private maxInFlight = 0;
  private waiting: Array<() => void> = [];

  readonly limit: number;

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('invalid byte roof');
    this.limit = limit;
  }

  /** Bytes booked now. */
  get used(): number {
    return this.inFlight;
  }

  /** Larger total reserved at the same time since creation (for testing and diagnosis). */
  get peak(): number {
    return this.maxInFlight;
  }

  /**
   * * Expects space and returns the function that releases the reserve (dempotent). Request larger than the limit is a usage
   * error: caller already refuses file that does not fit.
   */
  async acquire(bytes: number): Promise<() => void> {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.limit) throw new RangeError('reserve larger than ceiling');
    while (this.inFlight + bytes > this.limit) await new Promise<void>(resolve => this.waiting.push(resolve));
    this.inFlight += bytes;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight -= bytes;
      // Everyone reevaluates: the first one that fits follows, the others wait again.
      for (const wake of this.waiting.splice(0)) wake();
    };
  }
}
