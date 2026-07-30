import { describe, expect, it } from 'vitest';
import { gateOffer } from '../buyer-agent/src/gate.js';
import { scoreOffer, BUYER_WEIGHTS } from '../buyer-agent/src/scoring.js';
import { selectBestOffer } from '../buyer-agent/src/select.js';
import type { Offer, Mandate } from '../buyer-agent/src/types.js';

const now = Date.parse('2026-07-30T12:00:00Z');

const mandate: Mandate = {
  campaign_id: 'test-campaign',
  brief: 'Premium athletic footwear for sports fans on CTV',
  channel: 'ctv',
  budget: 30_000,
  walkaway_cpm: 36.00,
  min_viewability: 0.70,
  target_cpm: 32.00,
  impressions_needed: 900_000,
  flight_start: '2026-08-01T00:00:00Z',
  flight_end: '2026-08-31T00:00:00Z',
};

const primesports: Offer = {
  offer_id: 'primesports_sports_ctv_prime',
  seller_id: 'primesports',
  product_id: 'sports_ctv_prime',
  channel: 'ctv',
  cpm: 32.00,
  available: 1_000_000,
  viewability: 0.82,
  guaranteed: true,
  pricing_version: 1,
  expires_at: new Date(now + 120_000).toISOString(),
  received_at: now,
};

const metrovideo: Offer = {
  offer_id: 'metrovideo_sports_ctv',
  seller_id: 'metrovideo',
  product_id: 'sports_ctv',
  channel: 'ctv',
  cpm: 30.50,
  available: 600_000,
  viewability: 0.74,
  guaranteed: false,
  pricing_version: 1,
  expires_at: new Date(now + 120_000).toISOString(),
  received_at: now,
};

const streamcore: Offer = {
  offer_id: 'streamcore_premium_ctv',
  seller_id: 'streamcore',
  product_id: 'premium_ctv',
  channel: 'ctv',
  cpm: 34.50,
  available: 1_000_000,
  viewability: 0.88,
  guaranteed: true,
  pricing_version: 1,
  expires_at: new Date(now + 120_000).toISOString(),
  received_at: now,
};

const offers = [primesports, metrovideo, streamcore];

describe('BUYER_WEIGHTS', () => {
  it('sum to exactly 1.00', () => {
    const sum = Object.values(BUYER_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 10);
  });
});

describe('gateOffer', () => {
  it('passes all three offers', () => {
    for (const offer of offers) {
      expect(gateOffer(offer, mandate, now).ok).toBe(true);
    }
  });

  it('rejects above walk-away CPM', () => {
    const pricey = { ...streamcore, cpm: 40.00 };
    expect(gateOffer(pricey, mandate, now).ok).toBe(false);
  });

  it('rejects below viewability floor', () => {
    const blurry = { ...primesports, viewability: 0.65 };
    expect(gateOffer(blurry, mandate, now).ok).toBe(false);
  });

  it('rejects wrong channel', () => {
    const wrong = { ...primesports, channel: 'display' };
    expect(gateOffer(wrong, mandate, now).ok).toBe(false);
  });

  it('rejects expired offer', () => {
    const stale = { ...primesports, expires_at: new Date(now - 1000).toISOString() };
    expect(gateOffer(stale, mandate, now).ok).toBe(false);
  });

  it('rejects when budget buys zero impressions', () => {
    const tiny = { ...primesports, cpm: 1_000_000, available: 1 };
    expect(gateOffer(tiny, mandate, now).ok).toBe(false);
  });
});

describe('scoreOffer — golden fixture', () => {
  it('scores 0.8800 / 0.6683 / 0.6615', () => {
    const ps = scoreOffer(primesports, mandate);
    expect(ps.total).toBeCloseTo(0.8800, 4);
    expect(ps.price).toBeCloseTo(1.0, 4);
    expect(ps.reach).toBeCloseTo(1.0, 4);
    expect(ps.quality).toBeCloseTo(0.4, 4);
    expect(ps.terms).toBe(1.0);
    expect(ps.affordable_impressions).toBe(937_500);

    const mv = scoreOffer(metrovideo, mandate);
    expect(mv.total).toBeCloseTo(0.6683, 4);
    expect(mv.price).toBeCloseTo(1.0, 4);
    expect(mv.reach).toBeCloseTo(0.6667, 4);
    expect(mv.quality).toBeCloseTo(0.1333, 4);
    expect(mv.terms).toBe(0.5);
    expect(mv.affordable_impressions).toBe(600_000);

    const sc = scoreOffer(streamcore, mandate);
    expect(sc.total).toBeCloseTo(0.6615, 4);
    expect(sc.price).toBeCloseTo(0.375, 4);
    expect(sc.reach).toBeCloseTo(0.966, 3);
    expect(sc.quality).toBeCloseTo(0.6, 4);
    expect(sc.terms).toBe(1.0);
    expect(sc.affordable_impressions).toBe(869_565);
  });
});

describe('selectBestOffer — golden fixture', () => {
  it('selects primesports as winner', () => {
    const sel = selectBestOffer(offers, mandate, now);
    expect(sel.winner?.seller_id).toBe('primesports');
    expect(sel.fit).toBeCloseTo(0.8800, 4);
  });

  it('ranks primesports > metrovideo > streamcore', () => {
    const sel = selectBestOffer(offers, mandate, now);
    expect(sel.ranking.map(r => r.seller_id)).toEqual(['primesports', 'metrovideo', 'streamcore']);
    expect(sel.ranking[0].fit).toBeCloseTo(0.8800, 4);
    expect(sel.ranking[1].fit).toBeCloseTo(0.6683, 4);
    expect(sel.ranking[2].fit).toBeCloseTo(0.6615, 4);
  });

  it('rejected list is empty (all passed gate)', () => {
    const sel = selectBestOffer(offers, mandate, now);
    expect(sel.rejected).toHaveLength(0);
  });

  it('rejects offers that fail the gate', () => {
    const bad = [{ ...streamcore, cpm: 40.00, seller_id: 'toopricey' }];
    const sel = selectBestOffer(bad, mandate, now);
    expect(sel.winner).toBeUndefined();
    expect(sel.rejected).toHaveLength(1);
    expect(sel.rejected[0].seller_id).toBe('toopricey');
  });
});

describe('Determinism — INV-4', () => {
  function shuffle<T>(arr: T[]): T[] {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  it('order-independent: same winner regardless of arrival order', () => {
    for (let i = 0; i < 10; i++) {
      const shuffled = shuffle(offers);
      const sel = selectBestOffer(shuffled, mandate, now);
      expect(sel.winner?.seller_id).toBe('primesports');
    }
  });
});
