import { describe, expect, it } from 'vitest';
import { selectBestOffer, collapsePerSeller } from '../buyer-agent/src/select.js';
import type { Offer, Mandate } from '../buyer-agent/src/types.js';

const now = Date.now();
const mandate: Mandate = {
  campaign_id: 'c',
  brief: 'Premium athletic footwear launch for sports fans on CTV video.',
  channel: 'ctv',
  budget: 30000,
  walkaway_cpm: 36,
  min_viewability: 0.7,
  target_cpm: 32,
  impressions_needed: 900_000,
  flight_start: '2026-08-01T00:00:00Z',
  flight_end: '2026-08-31T00:00:00Z',
};

const offer = (o: Partial<Offer> & { seller_id: string; offer_id: string; cpm: number }): Offer => ({
  product_id: o.offer_id,
  seller_id: o.seller_id,
  offer_id: o.offer_id,
  channel: 'ctv',
  cpm: o.cpm,
  available: o.available ?? 50_000_000,
  viewability: o.viewability ?? 0.82,
  guaranteed: o.guaranteed ?? true,
  pricing_version: 1,
  expires_at: new Date(now + 60_000).toISOString(),
  received_at: now,
});

describe('collapsePerSeller (B3 one-to-many semantics)', () => {
  it('keeps exactly one best-fit offer per seller, dropping the rest', () => {
    const offers = [
      offer({ seller_id: 'Seller A', offer_id: 'a1', cpm: 32 }),
      offer({ seller_id: 'Seller A', offer_id: 'a2', cpm: 34, viewability: 0.75 }),
      offer({ seller_id: 'Seller B', offer_id: 'b1', cpm: 33 }),
    ];
    const sel = selectBestOffer(offers, mandate, now);
    const collapsed = collapsePerSeller(sel, offers);

    expect(collapsed.ranking).toHaveLength(2);
    const sellers = collapsed.ranking.map((r) => r.seller_id);
    expect(sellers).toContain('Seller A');
    expect(sellers).toContain('Seller B');
    // Seller A's best offer is a1 (higher fit) — a2 never appears in the ranking.
    expect(collapsed.ranking.find((r) => r.seller_id === 'Seller A')?.offer_id).toBe('a1');
  });

  it('ranks by fit desc, breaking ties by cheaper CPM', () => {
    // a3 and b3 tie on fit (both at target cpm, same viewability); the cheaper
    // one must rank first.
    const offers = [
      offer({ seller_id: 'Seller A', offer_id: 'a3', cpm: 32 }),
      offer({ seller_id: 'Seller B', offer_id: 'b3', cpm: 30.5 }),
    ];
    const sel = selectBestOffer(offers, mandate, now);
    const collapsed = collapsePerSeller(sel, offers);

    expect(collapsed.ranking[0].seller_id).toBe('Seller B');
    expect(collapsed.ranking[1].seller_id).toBe('Seller A');
    expect(collapsed.winner?.seller_id).toBe('Seller B');
  });

  it('lets a pricier offer beat a cheaper one when its fit is genuinely higher', () => {
    // Seller A is $32 with guaranteed terms; Seller B is $20 but non-guaranteed
    // (terms score 0.5). Higher price should NOT win just because it is cheaper —
    // fit decides.
    const offers = [
      offer({ seller_id: 'Seller A', offer_id: 'a4', cpm: 32, guaranteed: true }),
      offer({ seller_id: 'Seller B', offer_id: 'b4', cpm: 20, guaranteed: false }),
    ];
    const sel = selectBestOffer(offers, mandate, now);
    const collapsed = collapsePerSeller(sel, offers);

    const fitA = collapsed.ranking.find((r) => r.seller_id === 'Seller A')!.fit;
    const fitB = collapsed.ranking.find((r) => r.seller_id === 'Seller B')!.fit;
    expect(fitA).toBeGreaterThan(fitB);
    expect(collapsed.ranking[0].seller_id).toBe('Seller A');
    expect(collapsed.winner?.seller_id).toBe('Seller A');
    expect(collapsed.winner?.cpm).toBe(32);
  });

  it('keeps a fully-gated seller in rejected but drops sellers that still have an eligible offer', () => {
    const offers = [
      offer({ seller_id: 'Seller A', offer_id: 'a5', cpm: 32 }),
      offer({ seller_id: 'Seller A', offer_id: 'a6', cpm: 50 }),               // above walk-away -> gated
      offer({ seller_id: 'Seller C', offer_id: 'c5', cpm: 50 }),               // only offer gated
      offer({ seller_id: 'Seller D', offer_id: 'd5', cpm: 55, viewability: 0.5 }), // gated entirely
    ];
    const sel = selectBestOffer(offers, mandate, now);
    const collapsed = collapsePerSeller(sel, offers);

    expect(collapsed.ranking.map((r) => r.seller_id).sort()).toEqual(['Seller A']);
    const reasons = collapsed.rejected.map((r) => r.seller_id);
    // Seller A has a surviving eligible offer so it is NOT in rejected.
    expect(reasons).not.toContain('Seller A');
    // Sellers with no eligible offers stay, deduped to one reason each.
    expect(reasons).toContain('Seller C');
    expect(reasons).toContain('Seller D');
    expect(reasons.filter((s) => s === 'Seller C')).toHaveLength(1);
  });
});
