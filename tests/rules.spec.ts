import { describe, expect, it } from 'vitest';
import { runGate, type BookingContext } from '../seller-agent/src/rules.js';
import { resolveCounter } from '../seller-agent/src/negotiationEngine.js';
import { DEFAULT_PROFILE, type Bid } from '../seller-agent/src/domain/types.js';
import { loadConfig } from '../seller-agent/src/config/index.js';

const cfg = loadConfig();

function bid(overrides: Partial<Bid> = {}): Bid {
  return {
    bid_id: 'b1',
    buyer_id: 'acme',
    product_id: 'sports_ctv_pubmatic',
    window_key: '2026-08',
    cpm: 32,
    impressions: 100_000,
    category: 'Apparel',
    advertiser_domain: 'acme.example',
    brand_vertical: 'apparel',
    flight_demand_index: 0.3,
    creative_formats: ['ctv'],
    received_at: Date.UTC(2026, 7, 1),
    ...overrides,
  };
}

function ctx(overrides: Partial<BookingContext> = {}): BookingContext {
  return {
    availableNow: 1_000_000,
    windowTotalImpressions: 1_400_000,
    advertiserImpressions: () => 0,
    exclusivityHeldBy: () => null,
    roundsSoFar: () => 0,
    lastCounter: () => null,
    ...overrides,
  };
}

describe('rules (S3) — 8-rule gate', () => {
  it('passes a clean bid', () => {
    expect(runGate(bid(), DEFAULT_PROFILE('acme'), ctx(), Date.now())).toEqual({ kind: 'pass' });
  });

  it('R3 — blocks a brand-safety category', () => {
    const g = runGate(bid({ category: 'Gambling' }), DEFAULT_PROFILE('acme'), ctx(), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R3_brand_safety');
  });

  it('R4 — excludes an advertiser', () => {
    const g = runGate(bid({ advertiser_domain: 'banned-advertiser.example' }), DEFAULT_PROFILE('acme'), ctx(), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R4_advertiser_excluded');
  });

  it('R8 — rejects an expired product reference', () => {
    const g = runGate(bid({ expires_at: new Date(Date.now() - 1000).toISOString() }), DEFAULT_PROFILE('acme'), ctx(), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R8_expired');
  });

  it('R7 — enforces the buyer credit limit', () => {
    const profile = { ...DEFAULT_PROFILE('acme'), credit_limit: 500, outstanding_exposure: 0 };
    const g = runGate(bid({ cpm: 100, impressions: 10_000 }), profile, ctx(), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R7_credit_limit');
  });

  it('R6 — enforces the share-of-voice cap', () => {
    const g = runGate(bid(), DEFAULT_PROFILE('acme'), ctx({ advertiserImpressions: () => 1_300_000 }), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R6_sov_cap');
  });

  it('R5 — enforces pod exclusivity', () => {
    const g = runGate(bid({ brand_vertical: 'auto' }), DEFAULT_PROFILE('acme'), ctx({ exclusivityHeldBy: (v) => (v === 'auto' ? 'apex-motors.example' : null) }), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R5_competitive_separation');
  });

  it('R2 — no inventory eliminates; over-demand counters with actual volume', () => {
    const none = runGate(bid(), DEFAULT_PROFILE('acme'), ctx({ availableNow: 0 }), Date.now());
    expect(none.kind).toBe('eliminate');
    if (none.kind === 'eliminate') expect(none.rule).toBe('R2_no_inventory');

    const partial = runGate(bid({ impressions: 2_000_000 }), DEFAULT_PROFILE('acme'), ctx({ windowTotalImpressions: 10_000_000 }), Date.now());
    expect(partial.kind).toBe('counter');
    if (partial.kind === 'counter') {
      expect(partial.rule).toBe('R2_partial_inventory');
      expect(partial.counter_impressions).toBe(1_000_000);
    }
  });

  it('R1 — below floor counters at the floor WITHOUT disclosing a digit', () => {
    const g = runGate(bid({ cpm: 25 }), DEFAULT_PROFILE('acme'), ctx(), Date.now());
    expect(g.kind).toBe('counter');
    if (g.kind === 'counter') {
      expect(g.rule).toBe('R1_floor');
      expect(g.counter_cpm).toBe(cfg.floor_cpm);
      expect(g.reason).not.toMatch(/\d/);
    }
  });

  it('R1 — ratchets the counter to the last counter (never lower)', () => {
    const g = runGate(bid({ cpm: 25 }), DEFAULT_PROFILE('acme'), ctx({ lastCounter: () => 31.5 }), Date.now());
    expect(g.kind).toBe('counter');
    if (g.kind === 'counter') expect(g.counter_cpm).toBe(31.5);
  });

  it('R1 — exhausts after max rounds and eliminates', () => {
    const g = runGate(bid({ cpm: 25 }), DEFAULT_PROFILE('acme'), ctx({ roundsSoFar: () => cfg.max_rounds }), Date.now());
    expect(g.kind).toBe('eliminate');
    if (g.kind === 'eliminate') expect(g.rule).toBe('R1_floor_exhausted');
  });
});

describe('resolveCounter (S8) — bidder-side response to a counter', () => {
  it('accepts a floor counter within 10% budget flexibility', () => {
    const r: any = { status: 'countered', rule: 'R1_floor', counter_cpm: cfg.floor_cpm, http: 409, reason: 'Below the acceptable price for this package.' };
    const res = resolveCounter(bid({ cpm: 28, impressions: 100_000 }), r);
    expect(res.accepted).toBe(true);
    expect(res.outcome).toBe('accepted_counter');
    expect(res.bid?.cpm).toBe(cfg.floor_cpm);
  });

  it('walks away when the counter breaks the budget flexibility', () => {
    const r: any = { status: 'countered', rule: 'R1_floor', counter_cpm: cfg.floor_cpm, http: 409, reason: 'Below the acceptable price for this package.' };
    const res = resolveCounter(bid({ cpm: 20, impressions: 100_000 }), r);
    expect(res.accepted).toBe(false);
    expect(res.outcome).toBe('walked_away');
  });

  it('accepts a partial fill at the reduced volume', () => {
    const r: any = { status: 'countered', rule: 'R2_partial_inventory', counter_impressions: 400_000, http: 409, reason: 'Only 400000 impressions available.' };
    const res = resolveCounter(bid({ impressions: 2_000_000 }), r);
    expect(res.accepted).toBe(true);
    expect(res.outcome).toBe('accepted_partial_fill');
    expect(res.bid?.impressions).toBe(400_000);
  });

  it('walks away from a zero-volume partial fill', () => {
    const r: any = { status: 'countered', rule: 'R2_partial_inventory', counter_impressions: 0, http: 409, reason: 'No impressions available.' };
    const res = resolveCounter(bid(), r);
    expect(res.accepted).toBe(false);
    expect(res.outcome).toBe('walked_away');
  });
});
