/** Index of the last item that starts at or before the time; 0 when none does. The items are in
 * order. Media times are far below 2^53, so doubles are exact. */
export function lastAt<T>(items: readonly T[], timeUs: number, start: (item: T) => string): number {
  let low = 0,
    high = items.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (Number(start(items[middle]!)) <= timeUs) low = middle;
    else high = middle - 1;
  }
  return low;
}
