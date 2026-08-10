import { Bid, BuyerProfile, ScoreBreakdown, Candidate } from './domain/types.js';
import { loadConfig } from './config/index.js';

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export interface ScoringCtx {
  floor_cpm: number;
  available: number;             // block size for fill normalisation
  maxCandidateRevenue: number;   // highest revenue in THIS window
}

/** Fraction of requested formats the seller actually supports (0..1). */
export function formatCompliance(formats: string[], supported: string[]): number {
  if (!formats || formats.length === 0) return 1;
  const ok = formats.filter(f => supported.includes(f)).length;
  return ok / formats.length;
}

export function score(
  bid: Bid, buyer: BuyerProfile, ctx: ScoringCtx, supportedFormats: string[]
): ScoreBreakdown {
  const cfg = loadConfig();
  const W = cfg.weights;
  const revenue = bid.cpm * bid.impressions / 1000;

  const m = {
    // 1 — price vs floor, capped at price_headroom above
    price: clamp01((bid.cpm - ctx.floor_cpm)
                   / (ctx.floor_cpm * cfg.price_headroom)),

    // 2 — revenue relative to the best offer on the table
    revenue: ctx.maxCandidateRevenue > 0
      ? clamp01(revenue / ctx.maxCandidateRevenue) : 0,

    // 3 — how much of the block this clears
    fill: ctx.available > 0 ? clamp01(bid.impressions / ctx.available) : 0,

    // 4 — soft windows are worth more than contested ones
    flight: clamp01(1 - (bid.flight_demand_index ?? 0.3)),

    // 5 — strategic value x settlement reliability
    quality: clamp01(0.5 * buyer.account_tier + 0.5 * buyer.payment_score),

    // 6 — creative format compliance
    creative: clamp01(formatCompliance(bid.creative_formats, supportedFormats)),

    // 7 — buyers who never win stop querying; liquidity is an asset
    fairness: clamp01((1 - buyer.win_rate_30d)
                      - 0.1 * buyer.abandoned_holds_30d)
  };

  const total = W.price * m.price + W.revenue * m.revenue + W.fill * m.fill
              + W.flight * m.flight + W.quality * m.quality
              + W.creative * m.creative + W.fairness * m.fairness;

  return { ...m, total };
}

/** Deterministic ordering. NEVER random — demos must reproduce exactly. */
export function rank(cands: Candidate[]): Candidate[] {
  return [...cands].sort((a, b) =>
       b.score.total - a.score.total                                    // 1 score
    || (b.bid.cpm * b.bid.impressions) - (a.bid.cpm * a.bid.impressions) // 2 revenue
    || a.bid.received_at - b.bid.received_at                            // 3 first in
    || a.bid.buyer_id.localeCompare(b.bid.buyer_id)                     // 4 stable
  );
}

/** Build the shared scoring context for one clearing round. */
export function buildScoringCtx(bids: Bid[], availableNow: number): ScoringCtx {
  const cfg = loadConfig();
  return {
    floor_cpm: cfg.floor_cpm,
    available: availableNow,
    maxCandidateRevenue: bids.length
      ? Math.max(...bids.map(b => b.cpm * b.impressions / 1000)) : 0
  };
}
