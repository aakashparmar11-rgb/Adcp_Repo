import type { Hold, InventoryLedger } from './domain/types.js';

/**
 * The authoritative inventory store. `sold`/`version` live ONLY here (and in
 * the process that owns it); the file-backed JSON in shared/dataStore is an
 * audit mirror and boot seed, never a source of truth for `sold`.
 *
 * Concurrency: getLedger/updateLedger are genuine `async function`s over the
 * Map with NO artificial delay. Every `await` is a real yield point, so a
 * read-then-CAS spanning getLedger→getHolds→updateLedger genuinely
 * interleaves across concurrent commitAtomic calls. That is what makes the
 * version-conflict path live code instead of dead code.
 *
 * Discipline: ledger objects are NEVER mutated in place. updateLedger
 * replaces the Map entry with a new object, so a reference held by an
 * earlier caller is an immutable snapshot whose `version` is compared at
 * write time.
 */
const ledgers = new Map<string, InventoryLedger>();
const holdsByKey = new Map<string, Hold[]>();
const seedRemaining = new Map<string, number>();

const keyOf = (productId: string, windowKey: string) => `${productId}|${windowKey}`;

let sweepTimer: ReturnType<typeof setInterval> | null = null;

export async function getLedger(productId: string, windowKey: string): Promise<InventoryLedger> {
  return ledgers.get(keyOf(productId, windowKey)) ?? {
    product_id: productId, window_key: windowKey,
    forecast_supply: 0, guaranteed_committed: 0, sold: 0, version: 0,
  };
}

/** Seed (or re-seed) a product's ledger from the catalog forecast. */
export async function ensureLedger(productId: string, windowKey: string, forecast: number): Promise<InventoryLedger> {
  const k = keyOf(productId, windowKey);
  const existing = ledgers.get(k);
  if (existing) return existing;
  const seeded = seedRemaining.get(productId);
  const ledger: InventoryLedger = {
    product_id: productId, window_key: windowKey,
    forecast_supply: forecast,
    guaranteed_committed: 0,
    sold: seeded === undefined ? 0 : Math.max(0, forecast - seeded),
    version: 0,
  };
  ledgers.set(k, ledger);
  return ledger;
}

/** THE compare-and-swap. Only succeeds if the stored version is unchanged. */
export async function updateLedger(next: InventoryLedger, ifVersion: number): Promise<boolean> {
  const k = keyOf(next.product_id, next.window_key);
  const current = ledgers.get(k);
  if (current?.version !== ifVersion) return false;
  ledgers.set(k, next);
  return true;
}

export async function getHolds(productId: string, windowKey: string): Promise<Hold[]> {
  return holdsByKey.get(keyOf(productId, windowKey)) ?? [];
}

export async function pushHold(hold: Hold): Promise<void> {
  const k = keyOf(hold.product_id, hold.window_key);
  const arr = holdsByKey.get(k) ?? [];
  arr.push(hold);
  holdsByKey.set(k, arr);
}

export async function updateHoldStatus(holdId: string, status: Hold['status']): Promise<void> {
  for (const arr of holdsByKey.values()) {
    const idx = arr.findIndex((h) => h.hold_id === holdId);
    if (idx >= 0) { arr[idx] = { ...arr[idx], status }; return; }
  }
}

export async function removeHold(holdId: string): Promise<void> {
  for (const [k, arr] of holdsByKey) {
    const next = arr.filter((h) => h.hold_id !== holdId);
    if (next.length !== arr.length) { holdsByKey.set(k, next); return; }
  }
}

export async function convertHold(holdId: string): Promise<void> {
  await updateHoldStatus(holdId, 'converted');
}

/** Sweep expired active holds. Returns how many were expired. */
export async function sweepExpiredHolds(now: number): Promise<number> {
  let count = 0;
  for (const [k, arr] of holdsByKey) {
    const next = arr.map((h) =>
      h.status === 'active' && h.expires_at <= now ? { ...h, status: 'expired' as const } : h);
    count += next.filter((h) => h.status === 'expired' && h.expires_at <= now && arr.find((o) => o.hold_id === h.hold_id)?.status === 'active').length;
    holdsByKey.set(k, next);
  }
  return count;
}

/** Boot seed from data/inventory.json — remaining impressions per product. */
export function seedInventory(inv: Record<string, number>): void {
  seedRemaining.clear();
  for (const [k, v] of Object.entries(inv)) seedRemaining.set(k, v);
  for (const ledger of ledgers.values()) {
    const seeded = seedRemaining.get(ledger.product_id);
    if (seeded !== undefined) {
      ledgers.set(keyOf(ledger.product_id, ledger.window_key), {
        ...ledger, sold: Math.max(0, ledger.forecast_supply - seeded),
      });
    }
  }
}

/** Remaining impressions per product, derived from the ledger (forecast − sold). */
export function inventory(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const ledger of ledgers.values()) {
    out[ledger.product_id] = ledger.forecast_supply - ledger.sold;
  }
  for (const [k, v] of seedRemaining) if (!(k in out)) out[k] = v;
  return out;
}

/** Debug/audit view of the authoritative ledgers (sold/version included). */
export function ledgerSummary(): Array<{
  product_id: string; window_key: string; forecast_supply: number;
  guaranteed_committed: number; sold: number; version: number;
}> {
  return Array.from(ledgers.values()).map(l => ({ ...l }));
}

export function resetLedgers(): void {
  ledgers.clear();
  holdsByKey.clear();
  seedRemaining.clear();
}

export function startSweeper(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => { void sweepExpiredHolds(Date.now()); }, 5_000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
}

export function stopSweeper(): void {
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
}
