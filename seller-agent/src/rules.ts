import { Bid, BuyerProfile, GateResult } from './domain/types.js';
import { loadConfig } from './config/index.js';

export interface BookingContext {
  availableNow: number;
  windowTotalImpressions: number;
  advertiserImpressions(domain: string): number;   // already booked this window
  exclusivityHeldBy(vertical: string): string | null;
  roundsSoFar(buyerId: string): number;
  lastCounter(buyerId: string): number | null;
}

export function runGate(
  bid: Bid, buyer: BuyerProfile, book: BookingContext, now: number
): GateResult {
  const cfg = loadConfig();

  // R8 — bid/product freshness (single compare)
  if (bid.expires_at && Date.parse(bid.expires_at) <= now)
    return { kind: 'eliminate', rule: 'R8_expired',
             reason: 'Product reference has expired; re-run discovery.' };

  // R4 — advertiser exclusion list (set lookup)
  if (cfg.excluded_advertisers.includes((bid.advertiser_domain || '').toLowerCase()))
    return { kind: 'eliminate', rule: 'R4_advertiser_excluded',
             reason: `Advertiser ${bid.advertiser_domain} is excluded.` };

  // R3 — brand safety category (set lookup)
  if (cfg.blocked_categories.includes((bid.category || '').toLowerCase()))
    return { kind: 'eliminate', rule: 'R3_brand_safety',
             reason: `Category ${bid.category} fails brand-safety policy.` };

  // R7 — credit exposure
  const exposure = buyer.outstanding_exposure + (bid.cpm * bid.impressions / 1000);
  if (exposure > buyer.credit_limit)
    return { kind: 'eliminate', rule: 'R7_credit_limit',
             reason: 'Would exceed the buyer credit limit.' };

  // R6 — share-of-voice cap
  if (book.windowTotalImpressions > 0) {
    const sov = (book.advertiserImpressions(bid.advertiser_domain) + bid.impressions)
                / book.windowTotalImpressions;
    if (sov > cfg.sov_cap)
      return { kind: 'eliminate', rule: 'R6_sov_cap',
               reason: `Exceeds ${cfg.sov_cap * 100}% share-of-voice cap.` };
  }

  // R5 — competitive separation (pod exclusivity)
  const holder = book.exclusivityHeldBy(bid.brand_vertical);
  if (holder && holder !== bid.advertiser_domain)
    return { kind: 'eliminate', rule: 'R5_competitive_separation',
             reason: `Pod exclusivity for '${bid.brand_vertical}' is held.` };

  // R2 — inventory. Counter with what we actually have (don't flat-reject).
  if (book.availableNow <= 0)
    return { kind: 'eliminate', rule: 'R2_no_inventory',
             reason: 'No impressions available in this window.' };
  if (bid.impressions > book.availableNow)
    return { kind: 'counter', rule: 'R2_partial_inventory',
             counter_impressions: book.availableNow,
             reason: `Only ${book.availableNow} impressions available.` };

  // R1 — floor. NOT an elimination: counter and let them re-bid.
  if (bid.cpm < cfg.floor_cpm) {
    if (book.roundsSoFar(bid.buyer_id) >= cfg.max_rounds)
      return { kind: 'eliminate', rule: 'R1_floor_exhausted',
               reason: 'Maximum negotiation rounds reached.' };

    // RATCHET: never counter below a previous counter to this buyer
    const counter = Math.max(cfg.floor_cpm, book.lastCounter(bid.buyer_id) ?? 0);
    return { kind: 'counter', rule: 'R1_floor', counter_cpm: counter,
             // NEVER disclose the gap — it enables floor discovery
             reason: 'Below the acceptable price for this package.' };
  }

  return { kind: 'pass' };
}
