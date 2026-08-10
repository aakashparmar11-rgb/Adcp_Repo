import { describe, expect, it } from 'vitest';
import { score, rank, buildScoringCtx, formatCompliance } from '../seller-agent/src/scoring.js';
import { clearingPrice } from '../seller-agent/src/clearing.js';
import { pickWinner } from '../seller-agent/src/negotiationEngine.js';
import { DEFAULT_PROFILE } from '../seller-agent/src/domain/types.js';
import type { Bid } from '../seller-agent/src/domain/types.js';

const FLOOR = 30;
const AVAILABLE = 1_210_000;      // 1,400,000 − 120,000 guaranteed − 70,000 buffer(5%)
const SUPPORTED = ['ctv'];
const WINDOW = '2026-08';

function bid(buyer_id: string, cpm: number, impressions: number, formats: string[], receivedAt = Date.UTC(2026, 7, 1)): Bid {
  return {
    bid_id: `b_${buyer_id}`,
    buyer_id,
    product_id: 'sports_ctv_pubmatic',
    window_key: WINDOW,
    cpm,
    impressions,
    category: 'Apparel',
    advertiser_domain: `${buyer_id}.example`,
    brand_vertical: 'apparel',
    flight_demand_index: 0.3,
    creative_formats: formats,
    received_at: receivedAt,
  };
}

describe('scoring (S4) — golden fixture', () => {
  const velocity = bid('velocity', 35, 600_000, ['ctv']);
  const northtel = bid('northtel', 32, 700_000, ['ctv', 'in-stream']);

  it('pins the two-bidder totals (deterministic)', () => {
    const ctx = buildScoringCtx([velocity, northtel], AVAILABLE);
    const v = score(velocity, DEFAULT_PROFILE('velocity'), ctx, SUPPORTED);
    const n = score(northtel, DEFAULT_PROFILE('northtel'), ctx, SUPPORTED);

    expect(ctx.floor_cpm).toBe(FLOOR);
    expect(ctx.maxCandidateRevenue).toBe(22400);
    expect(formatCompliance(['ctv'], SUPPORTED)).toBe(1);
    expect(formatCompliance(['ctv', 'in-stream'], SUPPORTED)).toBe(0.5);

    expect(+v.total.toFixed(4)).toBe(0.8238);
    expect(+n.total.toFixed(4)).toBe(0.7151);

    // higher CPM ⇒ higher yield score ⇒ wins
    expect(v.total).toBeGreaterThan(n.total);
    expect(rank([{ bid: velocity, profile: DEFAULT_PROFILE('velocity'), score: v }, { bid: northtel, profile: DEFAULT_PROFILE('northtel'), score: n }])[0].bid.buyer_id).toBe('velocity');
  });

  it('is independent of bid ordering', () => {
    const fwd = buildScoringCtx([velocity, northtel], AVAILABLE);
    const rev = buildScoringCtx([northtel, velocity], AVAILABLE);
    expect(rev.maxCandidateRevenue).toBe(fwd.maxCandidateRevenue);
    const vF = score(velocity, DEFAULT_PROFILE('velocity'), fwd, SUPPORTED);
    const vR = score(velocity, DEFAULT_PROFILE('velocity'), rev, SUPPORTED);
    expect(vR).toEqual(vF);
  });

  it('score is strictly increasing in cpm (validates the clearing binary search)', () => {
    const ctx = buildScoringCtx([velocity, northtel], AVAILABLE);
    let prev = 0;
    for (let c = 30; c <= 35; c += 0.5) {
      const s = score(bid('velocity', c, 600_000, ['ctv']), DEFAULT_PROFILE('velocity'), ctx, SUPPORTED);
      expect(s.total).toBeGreaterThan(prev);
      prev = s.total;
    }
  });

  it('pickWinner clears below the winning bid', () => {
    const out = pickWinner([velocity, northtel], AVAILABLE, SUPPORTED);
    expect(out.winner?.bid.buyer_id).toBe('velocity');
    expect(out.clearing_cpm).toBeDefined();
    expect(out.clearing_cpm!).toBeGreaterThanOrEqual(FLOOR);
    expect(out.clearing_cpm!).toBeLessThan(35);
    expect(out.clearing_cpm!).toBeLessThanOrEqual(velocity.cpm);
    expect(out.ranking).toHaveLength(2);
  });

  it('sole eligible bidder clears at the floor', () => {
    const out = pickWinner([northtel], AVAILABLE, SUPPORTED);
    expect(out.winner?.bid.buyer_id).toBe('northtel');
    expect(out.clearing_cpm).toBe(FLOOR);
  });

  it('clearingPrice never exceeds the winner bid nor drops below the floor', () => {
    const ctx = buildScoringCtx([velocity, northtel], AVAILABLE);
    const v = score(velocity, DEFAULT_PROFILE('velocity'), ctx, SUPPORTED);
    const n = score(northtel, DEFAULT_PROFILE('northtel'), ctx, SUPPORTED);
    const price = clearingPrice({ bid: velocity, profile: DEFAULT_PROFILE('velocity') }, n.total, ctx, SUPPORTED);
    expect(price).toBeGreaterThanOrEqual(FLOOR);
    expect(price).toBeLessThanOrEqual(velocity.cpm);
    expect(v.total).toBeGreaterThan(n.total);
  });
});

describe('scoring (T3) — invariants across the seeded field', () => {
  function seeded(seed: number): Bid {
    return bid(`b${seed}`, 30 + (seed % 70) / 100, 200_000 + seed * 7_000, ['ctv'], Date.UTC(2026, 7, 1) + seed);
  }

  it('winner has the max score and clears within [floor, bid]', () => {
    for (const seed of [3, 11, 29, 47, 61]) {
      const bids = [seeded(seed), seeded(seed + 1), seeded(seed + 2)];
      const out = pickWinner(bids, AVAILABLE, SUPPORTED);
      const ctx = buildScoringCtx(bids, AVAILABLE);
      const totals = bids.map((b) => score(b, DEFAULT_PROFILE(b.buyer_id), ctx, SUPPORTED).total);
      const maxTotal = Math.max(...totals);

      expect(out.clearing_cpm).toBeDefined();
      expect(out.winner?.bid.buyer_id).toBe(bids[totals.indexOf(maxTotal)].buyer_id);
      expect(out.clearing_cpm!).toBeGreaterThanOrEqual(FLOOR);
      expect(out.clearing_cpm!).toBeLessThanOrEqual(out.winner!.bid.cpm);
      expect(out.ranking[0].bid.buyer_id).toBe(out.winner!.bid.buyer_id);
    }
  });

  it('ranking is a permutation of the eligible field, ordered by score desc', () => {
    const bids = [seeded(2), seeded(7), seeded(13)];
    const out = pickWinner(bids, AVAILABLE, SUPPORTED);
    const ctx = buildScoringCtx(bids, AVAILABLE);
    const byScore = bids
      .map((b) => ({ buyer_id: b.buyer_id, total: score(b, DEFAULT_PROFILE(b.buyer_id), ctx, SUPPORTED).total }))
      .sort((a, b) => b.total - a.total);

    expect(out.ranking.map((c) => c.bid.buyer_id)).toEqual(byScore.map((s) => s.buyer_id));
    expect(new Set(out.ranking.map((c) => c.bid.buyer_id)).size).toBe(bids.length);
  });
});
