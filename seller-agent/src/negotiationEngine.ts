import { Bid, BuyerProfile, Candidate, DEFAULT_PROFILE } from './domain/types.js';
import { runGate, BookingContext } from './rules.js';
import { score, rank, buildScoringCtx } from './scoring.js';
import { clearingPrice } from './clearing.js';

/** Seller-held profiles. Replace the Map with your persistence when ready. */
const profiles = new Map<string, BuyerProfile>();
export function getProfile(buyerId: string): BuyerProfile {
  return profiles.get(buyerId) ?? DEFAULT_PROFILE(buyerId);
}
export function setProfile(p: BuyerProfile): void { profiles.set(p.buyer_id, p); }

export type EvaluateResult = {
  status: 'rejected' | 'countered' | 'eligible';
  http: number;
  rule: string;
  reason: string;
  counter_cpm?: number;
  counter_impressions?: number;
  revenue?: number;
};

/** Bidder tolerance for accepting a counter-offer (10% over implied budget). */
export const BUYER_COUNTER_FLEXIBILITY = 0.1;

export function evaluateBid(bid: Bid, book: BookingContext, now = Date.now()): EvaluateResult {
  const g = runGate(bid, getProfile(bid.buyer_id), book, now);
  if (g.kind === 'eliminate')
    return { status: 'rejected', http: 403, rule: g.rule, reason: g.reason };
  if (g.kind === 'counter')
    return { status: 'countered', http: 409, rule: g.rule,
             counter_cpm: g.counter_cpm, counter_impressions: g.counter_impressions,
             reason: g.reason };
  return { status: 'eligible', http: 200, rule: 'eligible',
           reason: 'Bid cleared all seller guardrails.',
           revenue: bid.cpm * bid.impressions / 1000 };
}

export interface ResolvedCounter {
  accepted: boolean;
  bid?: Bid;
  outcome: 'accepted_counter' | 'accepted_partial_fill' | 'walked_away' | 'none';
}

/**
 * Decide what to do after the seller counters. Below-floor → accept the
 * counter if within budget flexibility, else walk. Partial inventory →
 * accept the reduced volume.
 */
export function resolveCounter(bid: Bid, r: EvaluateResult): ResolvedCounter {
  if (r.status !== 'countered') return { accepted: true, bid, outcome: 'none' };

  if (r.rule === 'R2_partial_inventory' && r.counter_impressions !== undefined) {
    if (r.counter_impressions <= 0)
      return { accepted: false, outcome: 'walked_away' };
    return {
      accepted: true,
      bid: { ...bid, impressions: r.counter_impressions },
      outcome: 'accepted_partial_fill',
    };
  }

  if (r.rule === 'R1_floor' && r.counter_cpm !== undefined) {
    const impliedBudget = (bid.cpm * bid.impressions) / 1000;
    const requiredBudget = (r.counter_cpm * bid.impressions) / 1000;
    if (requiredBudget <= impliedBudget * (1 + BUYER_COUNTER_FLEXIBILITY)) {
      return { accepted: true, bid: { ...bid, cpm: r.counter_cpm }, outcome: 'accepted_counter' };
    }
    return { accepted: false, outcome: 'walked_away' };
  }

  return { accepted: false, outcome: 'walked_away' };
}

/**
 * REPLACES max-revenue selection: 7-metric yield score + minimum-winning-bid
 * clearing. Returns the winner, the clearing price, and the full ranking.
 */
export function pickWinner(
  eligible: Bid[], availableNow: number, supportedFormats: string[]
): {
  winner: Candidate | null;
  clearing_cpm: number | null;
  ranking: Candidate[];
} {
  if (eligible.length === 0) return { winner: null, clearing_cpm: null, ranking: [] };

  const ctx = buildScoringCtx(eligible, availableNow);
  const cands: Candidate[] = eligible.map(bid => {
    const profile = getProfile(bid.buyer_id);
    return { bid, profile, score: score(bid, profile, ctx, supportedFormats) };
  });

  const ranking = rank(cands);
  const winner = ranking[0];
  const runnerUp = ranking[1] ? ranking[1].score.total : null;

  const clearing = clearingPrice(
    { bid: winner.bid, profile: winner.profile }, runnerUp, ctx, supportedFormats);

  return { winner, clearing_cpm: clearing, ranking };
}
