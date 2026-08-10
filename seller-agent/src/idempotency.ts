type Entry = { response: unknown; settled: boolean };
const store = new Map<string, Entry>();

export async function withIdempotency<T>(
  key: string | undefined, fn: () => Promise<T>
): Promise<T> {
  if (!key) return fn();                       // no key → no protection, but don't break

  const existing = store.get(key);
  if (existing?.settled) return existing.response as T;

  if (existing && !existing.settled) {         // concurrent duplicate — wait it out
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 50));
      const e = store.get(key);
      if (e?.settled) return e.response as T;
    }
    throw new Error('idempotency wait timeout');
  }

  store.set(key, { response: null, settled: false });   // claim
  try {
    const result = await fn();
    store.set(key, { response: result, settled: true });
    return result;
  } catch (err) {
    store.delete(key);                          // allow a genuine retry
    throw err;
  }
}

export function clearIdempotency(): void { store.clear(); }
