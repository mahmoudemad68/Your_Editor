import { FontRejected } from "@editagent/domain";

/**
 * Work for one font, over both passes of the checks and HarfBuzz between them. One unit is about
 * one charstring operator or 20 to 30 ns, so the whole limit is about two seconds. The largest real
 * fonts we know use less than half of it.
 */
export const MAX_WORK = 1 << 26;

/**
 * What a font may still cost. Counts and offsets in a font can make a reader visit the same bytes
 * any number of times, so every loop that they control pays here for each visit, before the visit
 * or before the loop. Reads of data that cannot be shared need no charge: they cost at most the
 * file.
 */
export class Work {
  constructor(
    private left = MAX_WORK,
    private readonly whole?: Work,
  ) {}

  get remaining(): number {
    return this.left;
  }

  charge(units: number): void {
    if (units > this.left) throw new FontRejected("resource_limit_exceeded");
    this.left -= units;
    this.whole?.charge(units);
  }

  /** A lower limit for one kind of work. What it takes is taken from this one as well. */
  part(limit: number): Work {
    return new Work(limit, this);
  }
}
