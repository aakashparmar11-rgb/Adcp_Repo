import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { Product, BuyerBid } from '@poc/shared';
process.env.AUCTION_WINDOW_MS = '300000';
const { createApp: seller } = await import('../seller-agent/src/server.js');
const fs = await import('node:fs/promises');
let a: Server;
const BASE = 'http://localhost:4109';
beforeAll(async () => { a = seller().listen(4109); await new Promise((r) => setTimeout(r, 50)); });
afterAll(() => { a.close(); });

const product = JSON.parse(
  await fs.readFile(new URL('../catalog/products.json', import.meta.url), 'utf8'),
).find((p: Product) => p.product_id === 'sports_ctv_pubmatic');

const bid = (buyer: string, cpm: number, impressions: number): BuyerBid => ({
  buyer, category: 'Apparel', cpm, impressions,
});

/**
 * Genuine upset (crafted deterministically — the recalibrated
 * buildCompetitiveField no longer produces one): the advertiser is the
 * highest-CPM bid on the table yet LOSES on yield to a lower-CPM competitor
 * buying ~200x more volume (revenue 62,000 vs 400).
 */
const upsetField = (): BuyerBid[] => [
  bid('Acme Sports', 40, 10_000),
  bid('Cheap Filler', 31, 2_000_000),
];

/** Control: the same advertiser buying enough volume to dominate on revenue+fill. */
const controlField = (): BuyerBid[] => [
  bid('Acme Sports', 35, 5_000_000),
  bid('Cheap Filler', 31, 3_000_000),
];

async function runField(field: BuyerBid[]) {
  await fetch(`${BASE}/reset`, { method: 'POST' });
  const res = await fetch(`${BASE}/adcp/run_auction`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ product_id: product.product_id, bids: field }),
  });
  return { res, body: (await res.json()) as any };
}

describe('genuine upset — advertiser is top eligible bid yet loses on yield', () => {
  it('a lower-CPM competitor with far more volume outranks the highest bidder', async () => {
    const { body } = await runField(upsetField());
    const adv = body.decisions.find((d: any) => d.buyer === 'Acme Sports');
    const advScore = body.ranking.find((r: any) => r.buyer_id === 'Acme Sports')?.score;

    const topElig = [...body.ranking].sort((x: any, y: any) => y.cpm - x.cpm)[0];
    expect(topElig.buyer_id).toBe('Acme Sports');
    expect(adv.status).toBe('lost');
    expect(body.winner.buyer).toBe('Cheap Filler');
    const winnerScore = body.ranking.find((r: any) => r.buyer_id === body.winner.buyer)?.score;
    expect(winnerScore).toBeGreaterThan(advScore);
    expect(body.winner.revenue).toBeGreaterThan(adv.revenue ?? 0);
  });

  it('the advertiser still wins the control when it brings enough volume', async () => {
    const { body } = await runField(controlField());
    expect(body.winner.buyer).toBe('Acme Sports');
    expect(body.winner.rule_fired).toBe('auction.yield_score');
    expect(body.decisions.find((d: any) => d.buyer === 'Acme Sports')?.status).toBe('won');
  });

  it('the upset books exactly one media buy for the winner', async () => {
    const { body } = await runField(upsetField());
    expect(body.winner).toBeTruthy();
    const booked = body.media_buy;
    expect(booked.packages[0].buyer_ref).toBe(`auction-${body.winner.buyer.toLowerCase().replace(/\W+/g, '-')}`);
    expect(booked.media_buy_id).toBeTruthy();
    expect(body.ranking.filter((r: any) => r.outcome === 'won')).toHaveLength(1);
  });
});
