import { Bid, BuyerProfile } from './domain/types.js';
import { score, ScoringCtx } from './scoring.js';
import { loadConfig } from './config/index.js';

/**
 * score() is monotonically non-decreasing in cpm (price and revenue terms
 * both rise with bid; the rest are bid-independent), so a binary search is
 * valid — and stays valid if someone adds a metric later.
 */
export function clearingPrice(
  winner: { bid: Bid; profile: BuyerProfile },
  runnerUpScore: number | null,
  ctx: ScoringCtx,
  supportedFormats: string[]
): number {
  const cfg = loadConfig();
  const floor = ctx.floor_cpm;

  // Sole eligible bidder → the reserve is the price. Standard outcome.
  if (runnerUpScore === null) return floor;

  const scoreAt = (cpm: number) =>
    score({ ...winner.bid, cpm }, winner.profile, ctx, supportedFormats).total;

  // Already winning at the floor? Then the floor is the clearing price.
  if (scoreAt(floor) > runnerUpScore) return floor;

  // Otherwise binary-search the minimum winning bid in (floor, bid].
  let lo = floor, hi = winner.bid.cpm;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (scoreAt(mid) > runnerUpScore) hi = mid; else lo = mid;
  }

  // Round UP to the next tick so we never clear fractionally below.
  const price = Math.ceil(hi / cfg.price_tick) * cfg.price_tick;

  if (price < floor) throw new Error('clearing below floor');
  return Math.min(price, winner.bid.cpm);                       // never above their bid
}
