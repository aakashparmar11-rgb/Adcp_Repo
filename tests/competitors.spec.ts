import { describe, expect, it } from 'vitest';
import type { CampaignBrief, Product } from '@poc/shared';
import { buildCompetitiveField, buildPrimaryBid, hash, inferCategory, mix } from '../buyer-agent/src/competitors.js';

const brief: CampaignBrief = {
  name: 'footwear-launch',
  brief: 'Premium athletic footwear launch for sports fans on CTV video.',
  budget: 30000,
  start_time: '2026-08-01T00:00:00Z',
  end_time: '2026-08-31T00:00:00Z',
};

const product: Product = {
  product_id: 'sports_ctv_pubmatic',
  seller_name: 'pubmatic',
  name: 'Sports CTV',
  description: 'Premium sports CTV inventory',
  channel: 'CTV',
  audience: 'Sports fans',
  geo: 'US',
  format_ids: ['ctv'],
  delivery_type: 'guaranteed',
  pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 35, floor_price: 30 }],
  forecast: { reach: 1_200_000, ctr: 0.012, viewability: 0.82 },
  availability: 'in_stock',
};

describe('competitors — seeded helpers', () => {
  it('hash is deterministic and stable', () => {
    const a = hash('Premium athletic footwear launch for sports fans on CTV video.');
    expect(a).toBe(hash('Premium athletic footwear launch for sports fans on CTV video.'));
    expect(a).toBeGreaterThan(0);
  });

  it('mix is deterministic', () => {
    expect(mix(123, 1)).toBe(mix(123, 1));
  });

  it('inferCategory maps text to categories', () => {
    expect(inferCategory('online sportsbook and casino betting')).toBe('Gambling');
    expect(inferCategory('new car financing deals')).toBe('Auto');
    expect(inferCategory('5g mobile wireless plans')).toBe('Telco');
    expect(inferCategory('streaming film launch')).toBe('Media');
    expect(inferCategory('running shoes')).toBe('Apparel');
  });
});

describe('buildPrimaryBid', () => {
  it('bids near target price (floor*1.07..1.10) with budget-capped impressions', () => {
    const bid = buildPrimaryBid(brief, { brand: 'Acme', product: 'Footwear' }, product, product.forecast.reach, brief.budget, 'Acme Sports');
    expect(bid.cpm).toBeGreaterThanOrEqual(30 * 1.07);
    expect(bid.cpm).toBeLessThan(30 * 1.10 + 0.01);
    expect(bid.impressions).toBeLessThanOrEqual(product.forecast.reach);
    expect(bid.impressions).toBe(brief.budget / 30 * 1000);
    expect(bid.buyer).toContain('Acme Sports');
  });
});

describe('buildCompetitiveField', () => {
  const field = buildCompetitiveField(brief, product, product.forecast.reach, brief.budget, 'Acme Sports');
  const again = buildCompetitiveField(brief, product, product.forecast.reach, brief.budget, 'Acme Sports');

  it('is deterministic for identical inputs', () => {
    expect(again).toEqual(field);
  });

  it('returns exactly 5 bids (advertiser + 4 synthetic competitors) starting with the primary', () => {
    expect(field).toHaveLength(5);
    expect(field[0].buyer).toContain('Acme Sports');
  });

  it('the advertiser is not the highest-CPM bid — a premium competitor tops the field', () => {
    const maxCpm = field.reduce((hi, b) => (b.cpm > hi.cpm ? b : hi));
    expect(maxCpm.buyer).not.toContain('Acme Sports');
    expect(maxCpm.impressions).toBeLessThan(field[0].impressions);
  });

  it('the volume competitor stays inside the anchor envelope (never out-buys or out-prices the advertiser)', () => {
    const primary = field[0];
    const volume = field.find((b) => b.impressions === Math.max(...field.map((x) => x.impressions)));
    expect(volume!.impressions).toBeLessThanOrEqual(primary.impressions);
    expect(volume!.cpm).toBeLessThanOrEqual(primary.cpm);
  });

  it('the anchor bid is capped inside the feasible band when a mandate is supplied', () => {
    const m = { target_cpm: 32, walkaway_cpm: 36, min_viewability: 0.70, budget: 30000 };
    const anchored = buildCompetitiveField(brief, product, product.forecast.reach, brief.budget, 'Acme Sports', m);
    const primary = anchored[0];
    expect(primary.cpm).toBeGreaterThanOrEqual(30);
    expect(primary.cpm).toBeLessThanOrEqual(35);
    expect(primary.cpm).toBeLessThan(36);
  });

  it('a high-floor product whose naive bid would clear walkaway is capped back into the band', () => {
    const highFloor: Product = {
      ...product,
      pricing_options: [{ ...product.pricing_options[0], floor_price: 34, price: 38 }],
    };
    const m = { target_cpm: 32, walkaway_cpm: 36, min_viewability: 0.70, budget: 30000 };
    const primary = buildPrimaryBid(brief, { brand: 'Acme', product: 'Footwear' }, highFloor, highFloor.forecast.reach, brief.budget, 'Acme Sports', m);
    expect(primary.cpm).toBeGreaterThanOrEqual(34);
    expect(primary.cpm).toBeLessThanOrEqual(35);
  });

  it('contains exactly one blocked gambling bidder', () => {
    const gambling = field.filter((b) => b.category === 'Gambling');
    expect(gambling).toHaveLength(1);
    expect(gambling[0].cpm).toBeGreaterThanOrEqual(30);
  });

  it('contains a floor-capping underbidder at 0.5x floor', () => {
    expect(field.some((b) => b.cpm === 15)).toBe(true);
  });

  it('uses unique bidder names across the whole field', () => {
    const names = field.map((b) => b.buyer);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every bidder has positive impressions and cpm', () => {
    for (const b of field) {
      expect(b.impressions).toBeGreaterThan(0);
      expect(b.cpm).toBeGreaterThan(0);
    }
  });
});
