/**
 * Wraps `load` so that each key's result is reused for `ttlMs` after it
 * arrives, and callers that ask while it is loading share it. Failures are not
 * kept. A `ttlMs` of 0 turns all of this off.
 */
export function cached<T>(
  ttlMs: number,
  load: (key: string) => Promise<T>,
): (key: string) => Promise<T> {
  if (ttlMs === 0) return load;
  const entries = new Map<string, Promise<T>>();
  return (key) => {
    const existing = entries.get(key);
    if (existing) return existing;
    const entry = load(key);
    entries.set(key, entry);
    entry.then(
      () => setTimeout(() => entries.delete(key), ttlMs).unref(),
      () => entries.delete(key),
    );
    return entry;
  };
}
