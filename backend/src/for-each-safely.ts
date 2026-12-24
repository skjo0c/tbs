export interface ForEachOptions<T> {
  /** Called for each item whose work fails. The others carry on. */
  onError: (error: unknown, item: T) => void;
  /** Once aborted, no more items are started. */
  signal?: AbortSignal | undefined;
  /** How many items to work on at the same time. */
  concurrency?: number;
}

/** Works through every item, whichever of them fail. */
export async function forEachSafely<T>(
  items: T[],
  work: (item: T) => Promise<unknown>,
  { onError, signal, concurrency = 1 }: ForEachOptions<T>,
): Promise<void> {
  // The workers share one iterator, so each item is taken once.
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) {
      if (signal?.aborted) return;
      try {
        await work(item);
      } catch (error) {
        onError(error, item);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}
