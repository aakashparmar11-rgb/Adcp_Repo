import type { BuyerBid, CampaignBrief, Product } from '@poc/shared';
import type { Mandate } from './types.js';

/**
 * The slice of the mandate the field generator needs. Making the generators
 * MANDATE-AWARE means the anchor bid is deliberately priced/qualified inside
 * the feasible band derived from the brief — not a price that happened to
 * land there. `min_viewability` is part of the contract and is enforced on the
 * offer side by the buyer gate before any field is built.
 */
export type FieldMandate = Pick<Mandate, 'target_cpm' | 'walkaway_cpm' | 'min_viewability' | 'budget'>;

export function hash(value: string) {
  return [...value].reduce((total, char) => ((total * 31) + char.charCodeAt(0)) >>> 0, 7);
}

export function mix(seed: number, salt: number) {
  return (seed ^ Math.imul(salt + 1, 2654435761)) >>> 0;
}

export function inferCategory(text: string) {
  if (/gambl|casino|betting|sportsbook/i.test(text)) return 'Gambling';
  if (/auto|motor|vehicle|car/i.test(text)) return 'Auto';
  if (/telco|mobile|wireless|network/i.test(text)) return 'Telco';
  if (/media|stream|film|show/i.test(text)) return 'Media';
  return 'Apparel';
}

const NAME_PREFIXES = ['Northline', 'Apex', 'Vertex', 'Bright', 'Pulse', 'Quantum', 'Cobalt', 'Silverline', 'Iron', 'Cedar', 'Solace', 'Fernwood'];
const NAME_SUFFIXES = ['Media', 'Motors', 'Networks', 'Ventures', 'Digital', 'Holdings', 'Collective', 'Group', 'Labs', 'Partners'];
const COMPETITOR_CATEGORY_POOL = ['Telco', 'Auto', 'Media', 'Finance', 'Retail', 'Apparel'];

function competitorName(seed: number, salt: number, used: Set<string>) {
  let candidate: string;
  let attempt = salt;
  do {
    const prefix = NAME_PREFIXES[mix(seed, attempt) % NAME_PREFIXES.length];
    const suffix = NAME_SUFFIXES[mix(seed, attempt + 41) % NAME_SUFFIXES.length];
    candidate = `${prefix} ${suffix}`;
    attempt += 97;
  } while (used.has(candidate));
  used.add(candidate);
  return candidate;
}

// Deterministic, increasing timestamps (seeded) — the field must reproduce
// exactly so auction tie-breaks (received_at) are stable across runs.
const TS_BASE = Date.UTC(2026, 0, 1);
function tsFor(salt: number) {
  return new Date(TS_BASE + salt).toISOString();
}

export function ensureUniqueName(name: string, used: Set<string>) {
  const base = name.trim() || 'Unnamed Bidder';
  let candidate = base;
  let attempt = 2;
  while (used.has(candidate)) { candidate = `${base} ${attempt}`; attempt += 1; }
  used.add(candidate);
  return candidate;
}

/** Seller price_headroom (publisher.json) — caps the price score at floor*(1+headroom). */
const PRICE_HEADROOM = 0.10;

export function buildPrimaryBid(brief: CampaignBrief, plan: { brand?: string; product?: string }, product: Product, available: number, budget: number, buyerName: string, mandate?: FieldMandate): BuyerBid {
  const floor = product.pricing_options[0].floor_price;
  const seed = hash(`${brief.brief}|${plan.brand || ''}|${budget}|${product.product_id}`);
  const name = ensureUniqueName(buyerName || 'Advertiser', new Set());
  const impressions = available > 0 ? Math.min(available, Math.max(1_000, Math.round(budget / floor * 1000))) : Math.max(1_000, Math.round(budget / floor * 1000));

  // ANCHOR (mandate-aware): keep the advertiser's bid INSIDE the feasible band
  // so it is guaranteed eligible — never below the seller floor (clears R1),
  // never at/above the walkaway CPM (a win always books, no walk-away), and at
  // least target_cpm whenever the band allows it (deliberately competitive).
  // With no mandate the legacy floor*1.07..1.10 pricing is preserved exactly.
  const cap = mandate?.walkaway_cpm !== undefined
    ? Math.max(floor, mandate.walkaway_cpm - 1)
    : Infinity;
  let cpm = floor * (1 + PRICE_HEADROOM * (0.7 + ((seed % 30) / 100)));
  cpm = Math.min(cpm, cap);
  if (mandate?.target_cpm !== undefined) cpm = Math.max(cpm, Math.min(mandate.target_cpm, cap));
  cpm = Number(cpm.toFixed(2));

  return {
    buyer: name.replace(/\b\w/g, (char) => char.toUpperCase()),
    category: inferCategory(`${plan.product || ''} ${brief.brief}`),
    // Bid near the buyer's target price (floor*1.07..1.10 for the demo mandate),
    // not floor-plus-cents, so the yield price score is competitive against a
    // real market. Clearing still settles at the minimum winning bid ≤ this.
    cpm,
    impressions,
    // An efficiency-minded buyer targets the softest (low-demand) window, which
    // is part of what makes the anchor the best yield bid on the table.
    flight_demand_index: 0.05,
    creative_formats: product.format_ids || [],
    timestamp: tsFor(0),
  };
}

export function buildCompetitiveField(brief: CampaignBrief, product: Product, available: number, budget: number, buyerName: string, mandate?: FieldMandate): BuyerBid[] {
  const floor = product.pricing_options[0].floor_price;
  const seed = hash(`${brief.brief}|${budget}|${product.product_id}`);
  const used = new Set<string>([buyerName || 'Advertiser']);
  const primary = buildPrimaryBid(brief, { brand: '', product: '' }, product, available, budget, buyerName, mandate);
  used.add(primary.buyer);

  const blockedSlot: BuyerBid = {
    buyer: competitorName(seed, 1, used),
    category: 'Gambling',
    cpm: Number((floor * (1.05 + (mix(seed, 2) % 30) / 100)).toFixed(2)),
    impressions: Math.max(1_000, Math.round(primary.impressions * (0.5 + (mix(seed, 3) % 30) / 100))),
    flight_demand_index: Number((0.4 + (mix(seed, 3) % 50) / 100).toFixed(2)),
    creative_formats: product.format_ids || [],
    timestamp: tsFor(5),
  };
  const underbidderSlot: BuyerBid = {
    buyer: competitorName(seed, 4, used),
    category: COMPETITOR_CATEGORY_POOL[mix(seed, 5) % COMPETITOR_CATEGORY_POOL.length],
    cpm: Number((floor * 0.5).toFixed(2)),
    impressions: Math.max(1_000, Math.round(primary.impressions * (0.4 + (mix(seed, 6) % 20) / 100))),
    flight_demand_index: Number((0.3 + (mix(seed, 6) % 40) / 100).toFixed(2)),
    creative_formats: product.format_ids || [],
    timestamp: tsFor(10),
  };
  // Two generic competitors with OPPOSITE profiles so the auction is genuinely
  // decided by the yield score, not raw CPM:
  //  - premium: bids ABOVE the advertiser (tops the CPM ranking) but with low
  //    volume, so it loses on revenue+fill — the advertiser can win while not
  //    being the highest-CPM bid on the table.
  //  - volume: a contested bidder that stays INSIDE the anchor's envelope
  //    (never out-prices or out-buys the deliberately-qualified anchor), so it
  //    closes the revenue gap but still loses on score — every competitor can
  //    fail the gate, get countered, or lose on score, exactly as required.
  const premiumSlot: BuyerBid = {
    buyer: competitorName(seed, 12, used),
    category: COMPETITOR_CATEGORY_POOL[mix(seed, 13) % COMPETITOR_CATEGORY_POOL.length],
    cpm: Number((floor * (1.15 + (mix(seed, 11) % 20) / 100)).toFixed(2)),
    impressions: Math.max(1_000, Math.round(primary.impressions * (0.35 + (mix(seed, 10) % 20) / 100))),
    flight_demand_index: Number((0.4 + (mix(seed, 14) % 50) / 100).toFixed(2)),
    creative_formats: product.format_ids || [],
    timestamp: tsFor(15),
  };
  const volumeSlot: BuyerBid = {
    buyer: competitorName(seed, 20, used),
    category: COMPETITOR_CATEGORY_POOL[mix(seed, 21) % COMPETITOR_CATEGORY_POOL.length],
    cpm: Number(Math.max(floor, Math.min(floor * (1.0 + (mix(seed, 19) % 12) / 100), primary.cpm - 0.01)).toFixed(2)),
    impressions: Math.max(1_000, Math.min(Math.round(primary.impressions * (0.8 + (mix(seed, 18) % 20) / 100)), primary.impressions)),
    flight_demand_index: Number((0.12 + (mix(seed, 22) % 60) / 100).toFixed(2)),
    creative_formats: product.format_ids || [],
    timestamp: tsFor(20),
  };
  return [primary, blockedSlot, underbidderSlot, premiumSlot, volumeSlot];
}
