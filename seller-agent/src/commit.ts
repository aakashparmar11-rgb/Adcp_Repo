import { Bid, Hold, InventoryLedger } from './domain/types.js';
import { availableExcluding, available } from './availability.js';

export type CommitResult =
  | { ok: true; media_buy_id: string; clearing_cpm: number }
  | { ok: false; reason: 'insufficient' | 'version_conflict'
                        | 'hold_expired' | 'stale_pricing' };

export interface CommitDeps {
  getLedger(productId: string, windowKey: string): Promise<InventoryLedger>;
  getHolds(productId: string, windowKey: string): Promise<Hold[]>;
  /** MUST be a conditional write: only succeeds if stored version === ifVersion */
  updateLedger(next: InventoryLedger, ifVersion: number): Promise<boolean>;
  convertHold(holdId: string): Promise<void>;
  currentPricingVersion(productId: string): Promise<number>;
  newMediaBuyId(): string;
  audit(event: string, payload: unknown): Promise<void>;
  now(): number;
}

export async function commitAtomic(
  bid: Bid, clearingCpm: number, deps: CommitDeps, attempt = 0
): Promise<CommitResult> {
  const now = deps.now();
  const ledger = await deps.getLedger(bid.product_id, bid.window_key);
  const holds = await deps.getHolds(bid.product_id, bid.window_key);

  let avail: number;
  if (bid.hold_id) {
    const hold = holds.find(h => h.hold_id === bid.hold_id);
    if (!hold || hold.status !== 'active' || hold.expires_at <= now)
      return { ok: false, reason: 'hold_expired' };
    if (hold.pricing_version !== await deps.currentPricingVersion(bid.product_id))
      return { ok: false, reason: 'stale_pricing' };
    // exclude our own hold — the committing buyer's hold must not count against itself
    avail = availableExcluding(ledger, holds, hold.hold_id, now);
  } else {
    avail = available(ledger, holds, now);
  }

  if (avail < bid.impressions) return { ok: false, reason: 'insufficient' };

  // COMPARE-AND-SWAP — the whole concurrency story is this one call
  const swapped = await deps.updateLedger(
    { ...ledger, sold: ledger.sold + bid.impressions, version: ledger.version + 1 },
    ledger.version
  );

  if (!swapped) {
    if (attempt < 1) return commitAtomic(bid, clearingCpm, deps, attempt + 1);
    return { ok: false, reason: 'version_conflict' };
  }

  if (bid.hold_id) await deps.convertHold(bid.hold_id);
  const mediaBuyId = deps.newMediaBuyId();
  await deps.audit('media_buy.committed',
    { bid, clearingCpm, mediaBuyId, ledgerVersion: ledger.version + 1 });

  return { ok: true, media_buy_id: mediaBuyId, clearing_cpm: clearingCpm };
}
