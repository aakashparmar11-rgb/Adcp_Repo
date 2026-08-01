import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
process.env.AUCTION_WINDOW_MS = '300000';
const { createApp: seller } = await import('../seller-agent/src/server.js');
let a: Server;
const BASE = 'http://localhost:4102';
beforeAll(async () => { a = seller().listen(4102); await new Promise((r) => setTimeout(r, 50)); });
afterAll(() => { a.close(); });

describe('seller submit_bid open-auction flow', () => {
  it('joins multiple buyers into one auction, clears below the top bid, and books', async () => {
    await fetch(`${BASE}/reset`, { method: 'POST' });

    const productId = 'sports_ctv_pubmatic';
    const first = await fetch(`${BASE}/adcp/submit_bid`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product_id: productId, bid: { buyer: 'Acme Sports', category: 'Apparel', cpm: 30.5, impressions: 100_000 } }),
    });
    const firstBody: any = await first.json();
    expect(firstBody.status).toBe('pending');
    const auctionId = firstBody.auction_id;
    expect(auctionId).toBeTruthy();

    const join = await fetch(`${BASE}/adcp/submit_bid`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product_id: productId, bid: { buyer: 'Northline Media', category: 'Telco', cpm: 40, impressions: 100_000 } }),
    });
    const joinBody: any = await join.json();
    expect(joinBody.auction_id).toBe(auctionId);
    expect(joinBody.bids).toHaveLength(2);

    const pending = await (await fetch(`${BASE}/adcp/auction/${auctionId}`)).json();
    expect(pending.status).toBe('pending');
    expect(pending.decisions).toEqual([]);

    const resolve = await fetch(`${BASE}/adcp/auction/${auctionId}/resolve`, { method: 'POST' });
    const resolved: any = await resolve.json();
    expect(resolved.status).toBe('completed');
    expect(resolved.winner.buyer).toBe('Northline Media');
    expect(resolved.clearing_cpm).toBeDefined();
    expect(resolved.winner.cpm).toBe(resolved.clearing_cpm);
    expect(resolved.winner.cpm).toBeGreaterThanOrEqual(30);
    expect(resolved.winner.cpm).toBeLessThan(40);
    expect(resolved.winner.revenue).toBe(Math.round(resolved.clearing_cpm * 100));
    expect(resolved.savings).toBe(+(40 - resolved.clearing_cpm).toFixed(2));
    expect(resolved.decisions.filter((d: any) => d.status === 'won')).toHaveLength(1);
    expect(resolved.ranking).toHaveLength(2);
    expect(resolved.ranking[0].buyer_id).toBe('Northline Media');
    expect(resolved.ranking[0].outcome).toBe('won');
    expect(resolved.media_buy.media_buy_id).toBeTruthy();
    expect(resolved.resolved_at).toBeTruthy();
  });

  it('rejects an unknown product', async () => {
    const res = await fetch(`${BASE}/adcp/submit_bid`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product_id: 'nope', bid: { buyer: 'Acme Sports', category: 'Apparel', cpm: 40, impressions: 100_000 } }),
    });
    expect(res.status).toBe(400);
  });

  it('rejects a malformed bid', async () => {
    const res = await fetch(`${BASE}/adcp/submit_bid`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product_id: 'sports_ctv_pubmatic', bid: { buyer: 'Acme Sports' } }),
    });
    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown auction', async () => {
    const res = await fetch(`${BASE}/adcp/auction/does-not-exist`);
    expect(res.status).toBe(404);
  });
});
