import { randomUUID } from 'crypto';
import { Hold, InventoryLedger } from './domain/types.js';
import { available } from './availability.js';
import { loadConfig } from './config/index.js';

export function placeHold(
  ledger: InventoryLedger, holds: Hold[],
  buyerId: string, impressions: number, quotedCpm: number,
  pricingVersion: number, now: number
): Hold | null {
  const cfg = loadConfig();

  // anti-abuse: cap concurrent holds per buyer
  const mine = holds.filter(h => h.buyer_id === buyerId
                              && h.status === 'active' && h.expires_at > now);
  if (mine.length >= cfg.max_concurrent_holds) return null;

  if (available(ledger, holds, now) < impressions) return null;  // caller counters

  return {
    hold_id: randomUUID(), product_id: ledger.product_id,
    window_key: ledger.window_key, buyer_id: buyerId, impressions,
    quoted_cpm: quotedCpm, pricing_version: pricingVersion,
    created_at: now, expires_at: now + cfg.hold_ttl_ms, status: 'active'
  };
}

/** Sweep expired holds. Call on a timer AND before each availability read. */
export function expireHolds(holds: Hold[], now: number): Hold[] {
  return holds.map(h =>
    h.status === 'active' && h.expires_at <= now ? { ...h, status: 'expired' as const } : h);
}
