/**
 * Hand-rolled concurrency pool: at most `limit` workers pull items in order;
 * `onEach` fires after every completed item. Rejects on the first failure.
 * Shared by sync (progress reporting) and the downloader (per-song isolation).
 */
export async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
  onEach?: () => void,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function runner(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
      onEach?.();
    }
  }
  const runners: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) runners.push(runner());
  await Promise.all(runners);
  return results;
}
