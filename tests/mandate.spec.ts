import { describe, expect, it } from 'vitest';
import type { Product } from '@poc/shared';
import type { Mandate, Offer } from '../buyer-agent/src/types.js';
import { selectBestOffer } from '../buyer-agent/src/select.js';
import { gateOffer } from '../buyer-agent/src/gate.js';
import {
  buildFallbackAnchor,
  buildMandateFromBrief,
  extractBudgetFromBrief,
  extractWalkawayFromBrief,
  extractTargetFromBrief,
  extractMinViewabilityFromBrief,
  extractImpressionsFromBrief,
  extractChannelFromBrief,
} from '../buyer-agent/src/mandate.js';
import { buildCompetitiveField, buildPrimaryBid } from '../buyer-agent/src/competitors.js';

const brief = {
  name: 'footwear-launch',
  brief: 'Premium athletic footwear launch for sports fans on CTV video.',
  budget: 30000,
  start_time: '2026-08-01T00:00:00Z',
  end_time: '2026-08-31T00:00:00Z',
};

function product(overrides: Partial<Product> = {}): Product & { seller_url: string; seller_name: string } {
  return {
    product_id: 'sports_ctv_pubmatic',
    seller_name: 'pubmatic',
    name: 'Sports CTV',
    description: 'Premium sports CTV inventory',
    channel: 'CTV',
    audience: 'Sports fans',
    geo: 'US',
    format_ids: ['ctv'],
    delivery_type: 'guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 32, floor_price: 30 }],
    forecast: { reach: 1_200_000, ctr: 0.012, viewability: 0.82 },
    availability: 'in_stock',
    seller_url: 'http://localhost:4131',
    ...overrides,
  };
}

const catalog: (Product & { seller_url: string; seller_name: string })[] = [
  product(),
  product({ seller_name: 'magnite', product_id: 'sports_ctv_magnite', pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 33.5, floor_price: 31 }], forecast: { reach: 950_000, ctr: 0.012, viewability: 0.86 } }),
  product({ seller_name: 'index', product_id: 'sports_ctv_index', pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 30.5, floor_price: 28 }], forecast: { reach: 900_000, ctr: 0.012, viewability: 0.74 } }),
  product({ seller_name: 'openx', product_id: 'sports_ctv_openx', pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 34.5, floor_price: 32 }], forecast: { reach: 800_000, ctr: 0.012, viewability: 0.88 } }),
  product({ seller_name: 'sharethrough', product_id: 'sports_ctv_sharethrough', pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 38, floor_price: 36 }], forecast: { reach: 600_000, ctr: 0.012, viewability: 0.90 } }),
];

function mandate(overrides: Partial<Mandate> = {}): Mandate {
  return {
    campaign_id: 'corr-1',
    brief: brief.brief,
    channel: 'ctv',
    budget: 30000,
    walkaway_cpm: 36,
    min_viewability: 0.70,
    target_cpm: 32,
    impressions_needed: 900_000,
    flight_start: brief.start_time,
    flight_end: brief.end_time,
    ...overrides,
  };
}

function offersFor(products: typeof catalog, now: number): Offer[] {
  return products.map((p) => ({
    offer_id: `${p.seller_name}_${p.product_id}`,
    seller_id: p.seller_name,
    product_id: p.product_id,
    channel: p.channel.toLowerCase().replace('sports ', ''),
    cpm: p.pricing_options[0].price,
    available: p.forecast.reach,
    viewability: p.forecast.viewability,
    guaranteed: p.delivery_type === 'guaranteed',
    pricing_version: 1,
    expires_at: new Date(now + 60_000).toISOString(),
    received_at: now,
  }));
}

describe('brief → mandate parsers', () => {
  it('extracts walkaway CPM from cap / max / not-to-exceed / walkaway phrasing', () => {
    expect(extractWalkawayFromBrief('max CPM cap of $35', 36)).toBe(35);
    expect(extractWalkawayFromBrief('not to exceed $38 CPM', 36)).toBe(38);
    expect(extractWalkawayFromBrief('to exceed $40', 36)).toBe(40);
    expect(extractWalkawayFromBrief('walkaway of $42', 36)).toBe(42);
    expect(extractWalkawayFromBrief('no cap mentioned', 36)).toBe(36);
  });

  it('reads a bare CPM price as the walkaway ceiling ($35 CPM)', () => {
    expect(extractWalkawayFromBrief('budget $50,000 and $35 CPM', 36)).toBe(35);
    expect(extractWalkawayFromBrief('CPM of $35', 36)).toBe(35);
    expect(extractWalkawayFromBrief('35 CPM', 36)).toBe(35);
    expect(extractWalkawayFromBrief('no CPM stated', 36)).toBe(36);
  });

  it('extracts budget from free text without mistaking CPM prices for budget', () => {
    expect(extractBudgetFromBrief('Budget: $50,000 and $35 CPM', 30000)).toBe(50000);
    expect(extractBudgetFromBrief('target CPM $34, max $40, budget $50k', 30000)).toBe(50000);
    expect(extractBudgetFromBrief('Budget $30,000 for August 2026.', 30000)).toBe(30000);
    expect(extractBudgetFromBrief('no budget in text', 30000)).toBe(30000);
  });

  it('extracts impression volume, honoring k/million suffixes', () => {
    expect(extractImpressionsFromBrief('at least 1 million impressions', 900000)).toBe(1000000);
    expect(extractImpressionsFromBrief('impressions: 500k', 900000)).toBe(500000);
    expect(extractImpressionsFromBrief('2,500,000 impressions', 900000)).toBe(2500000);
    expect(extractImpressionsFromBrief('no volume stated', 900000)).toBe(900000);
  });

  it('clamps target CPM at the walkaway and falls back safely', () => {
    expect(extractTargetFromBrief('target CPM $34', 32, 36)).toBe(34);
    expect(extractTargetFromBrief('target CPM $40', 32, 36)).toBe(36);
    expect(extractTargetFromBrief('no target', 32, 36)).toBe(32);
  });

  it('parses min viewability as fraction or percent, clamped to [0,1]', () => {
    expect(extractMinViewabilityFromBrief('min viewability 80%', 0.70)).toBeCloseTo(0.80);
    expect(extractMinViewabilityFromBrief('at least 0.75 viewable', 0.70)).toBeCloseTo(0.75);
    expect(extractMinViewabilityFromBrief('no floor stated', 0.70)).toBe(0.70);
  });

  it('maps channel mentions, defaulting to ctv', () => {
    expect(extractChannelFromBrief('banner ads on display')).toBe('display');
    expect(extractChannelFromBrief('audio podcast')).toBe('audio');
    expect(extractChannelFromBrief('CTV video')).toBe('ctv');
  });
});

describe('buildMandateFromBrief (brief → hard mandate wiring)', () => {
  function build(text: string, budget?: number) {
    return buildMandateFromBrief({
      campaign_id: 'corr-1',
      brief: text,
      budget,
      flight_start: brief.start_time,
      flight_end: brief.end_time,
    });
  }

  it('maps "$50,000 budget and $35 CPM" → budget 50000, walkaway 35 (not 30000/36)', () => {
    const { mandate, provenance } = build('want to promote on CTV with 80% viewability, $50,000 budget, and $35 CPM');
    expect(mandate.budget).toBe(50000);
    expect(mandate.walkaway_cpm).toBe(35);
    expect(mandate.min_viewability).toBeCloseTo(0.80);
    expect(provenance.budget).toBe('brief');
    expect(provenance.walkaway_cpm).toBe('brief');
    expect(provenance.min_viewability).toBe('brief');
  });

  it('derives impressions from budget / target CPM when not stated', () => {
    const { mandate, provenance } = build('$50,000 budget and $35 CPM');
    // target falls back to min(32, 35) = 32 → 50000/32*1000
    expect(mandate.impressions_needed).toBe(Math.round((50000 / 32) * 1000));
    expect(provenance.impressions_needed).toBe('derived');
  });

  it('keeps explicit impressions when stated in the brief', () => {
    const { mandate, provenance } = build('$50,000 budget, 1.2 million impressions, $35 CPM');
    expect(mandate.impressions_needed).toBe(1200000);
    expect(provenance.impressions_needed).toBe('brief');
  });

  it('explicit request values win over free text', () => {
    const { mandate } = buildMandateFromBrief({
      campaign_id: 'corr-1',
      brief: '$50,000 budget and $35 CPM',
      budget: 90000,
      walkaway_cpm: 42,
      min_viewability: 0.9,
      target_cpm: 38,
      impressions_needed: 700000,
      flight_start: brief.start_time,
      flight_end: brief.end_time,
    });
    expect(mandate.budget).toBe(90000);
    expect(mandate.walkaway_cpm).toBe(42);
    expect(mandate.min_viewability).toBe(0.9);
    expect(mandate.target_cpm).toBe(38);
    expect(mandate.impressions_needed).toBe(700000);
  });

  it('flags defaults when the brief has no numbers, and derives impressions', () => {
    const { mandate, provenance } = build('Launch a brand campaign. Use premium inventory.');
    expect(provenance.budget).toBe('default');
    expect(provenance.walkaway_cpm).toBe('default');
    expect(provenance.min_viewability).toBe('default');
    expect(provenance.impressions_needed).toBe('derived');
    expect(mandate.budget).toBe(30000);
    expect(mandate.walkaway_cpm).toBe(36);
    expect(mandate.impressions_needed).toBe(Math.round((30000 / 32) * 1000));
  });
});

describe('anchor is mandate-aware (buildPrimaryBid)', () => {
  it('prices the anchor at target when the band allows it', () => {
    const m = { target_cpm: 32, walkaway_cpm: 36, min_viewability: 0.70, budget: 30000 };
    const primary = buildPrimaryBid(brief, { brand: 'Acme', product: 'Footwear' }, product(), 1_200_000, 30000, 'Acme Sports', m);
    expect(primary.cpm).toBeGreaterThanOrEqual(32);
    expect(primary.cpm).toBeLessThanOrEqual(33);
  });

  it('calls back into the band when walkaway is tight (never above walkaway - 1)', () => {
    const m = { target_cpm: 32, walkaway_cpm: 33, min_viewability: 0.70, budget: 30000 };
    const primary = buildPrimaryBid(brief, { brand: 'Acme', product: 'Footwear' }, product(), 1_200_000, 30000, 'Acme Sports', m);
    expect(primary.cpm).toBeLessThan(33);
    expect(primary.cpm).toBeGreaterThanOrEqual(32);
  });

  it('never prices the anchor below the seller floor', () => {
    const m = { target_cpm: 24, walkaway_cpm: 36, min_viewability: 0.70, budget: 30000 };
    const primary = buildPrimaryBid(brief, { brand: 'Acme', product: 'Footwear' }, product(), 1_200_000, 30000, 'Acme Sports', m);
    expect(primary.cpm).toBeGreaterThanOrEqual(30);
  });

  it('a mandate-tight field still passes the real buyer gate end-to-end', () => {
    const m = { target_cpm: 32, walkaway_cpm: 36, min_viewability: 0.70, budget: 30000 };
    const field = buildCompetitiveField(brief, product(), 1_200_000, 30000, 'Acme Sports', m);
    const offer: Offer = {
      offer_id: 'sports_ctv_pubmatic', seller_id: 'pubmatic', product_id: 'sports_ctv_pubmatic',
      channel: 'ctv', cpm: field[0].cpm, available: 1_200_000, viewability: 0.82,
      guaranteed: true, pricing_version: 1, expires_at: new Date(Date.now() + 60_000).toISOString(), received_at: Date.now(),
    };
    expect(gateOffer(offer, mandate(), Date.now()).ok).toBe(true);
  });
});

describe('catalog offers clear gates without fallback when the mandate is feasible', () => {
  it('produces a real winner and rejects only the above-walkaway seller', () => {
    const now = Date.now();
    const selection = selectBestOffer(offersFor(catalog, now), mandate(), now);
    expect(selection.winner).toBeTruthy();
    expect(selection.winner!.seller_id).toBe('pubmatic');
    expect(selection.rejected.map((r) => r.seller_id)).toEqual(['sharethrough']);
    expect(selection.rejected[0].reason).toContain('above walk-away');
  });
});

describe('buildFallbackAnchor (last-resort safety net)', () => {
  it('is never selected when a feasible mandate already yields a real winner', () => {
    const now = Date.now();
    const selection = selectBestOffer(offersFor(catalog, now), mandate(), now);
    expect(selection.winner).toBeTruthy();
    const anchor = buildFallbackAnchor(mandate(), catalog);
    expect(selection.winner!.offer_id).not.toContain('_fallback_anchor');
    if (anchor) expect(anchor.offer.offer_id).not.toBe(selection.winner!.offer_id);
  });

  it('injects one guaranteed-feasible offer that passes the SAME gate and gets selected', () => {
    const now = Date.now();
    const m = mandate({ channel: 'display', walkaway_cpm: 40, min_viewability: 0.75 });
    const selection = selectBestOffer(offersFor(catalog, now), m, now);
    expect(selection.winner).toBeUndefined();

    const anchor = buildFallbackAnchor(m, catalog);
    expect(anchor).not.toBeNull();

    const injected = [anchor!.offer];
    const retried = selectBestOffer([...offersFor(catalog, now), ...injected], m, now);
    expect(retried.winner).toBeTruthy();
    expect(retried.winner!.offer_id).toContain('_fallback_anchor');
    expect(retried.winner!.channel).toBe('display');
    expect(retried.winner!.cpm).toBeLessThanOrEqual(40);
    expect(retried.winner!.viewability).toBeGreaterThanOrEqual(0.75);
    expect(gateOffer(anchor!.offer, m, now).ok).toBe(true);
    expect(anchor!.offer.product_id).toBe('sports_ctv_sharethrough');
  });

  it('returns null when even the best product cannot satisfy the mandate — the run rejects honestly', () => {
    const m = mandate({ walkaway_cpm: 20, min_viewability: 0.95 });
    const anchor = buildFallbackAnchor(m, catalog);
    expect(anchor).toBeNull();
  });
});
