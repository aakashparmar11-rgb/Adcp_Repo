import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
process.env.SELLER_URL = 'http://localhost:4131';
process.env.OLLAMA_ENABLED = 'false';
process.env.AUCTION_WINDOW_MS = '300000';
const { createApp: seller } = await import('../seller-agent/src/server.js');
const { createApp: buyer } = await import('../buyer-agent/src/server.js');
let s: Server;
let b: Server;
beforeAll(async () => { s = seller().listen(4131); b = buyer().listen(4130); await new Promise((r) => setTimeout(r, 50)); });
afterAll(() => { s.close(); b.close(); });

const DEFAULT = 'Premium athletic footwear launch for sports fans on CTV video.';

async function runCampaign(overrides: Record<string, unknown> = {}) {
  await fetch('http://localhost:4131/reset', { method: 'POST' });
  await fetch('http://localhost:4130/reset', { method: 'POST' });
  const res = await fetch('http://localhost:4130/campaigns/run', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'test',
      brief: DEFAULT,
      budget: 30000,
      start_time: '2026-08-01T00:00:00Z',
      end_time: '2026-08-31T00:00:00Z',
      buyer: 'Acme Sports',
      buyer_mode: 'simulated-field',
      topology: 'many-to-one',
      ...overrides,
    }),
  });
  return { res, body: (await res.json()) as any };
}

describe('many-to-one single seller — exactly 5 named bids, winner by yield score', () => {
  it('submits exactly 5 clearly-named bids at the one seller', async () => {
    const { body } = await runCampaign({});
    expect(body.status).toBe('accepted');
    expect(body.topology).toBe('many-to-one');
    expect(body.auction).toHaveLength(1);
    const auction = body.auction[0];
    expect(auction.bids).toHaveLength(5);
    const names = auction.bids.map((x: any) => x.buyer);
    expect(new Set(names).size).toBe(5);
    expect(names).toContain('Acme Sports');
    for (const name of names) expect(name.length).toBeGreaterThan(0);
  });

  it('blocks the gambling bidder on brand safety', async () => {
    const { body } = await runCampaign({});
    const auction = body.auction[0];
    expect(auction.bids.filter((b: any) => b.category === 'Gambling')).toHaveLength(1);
    expect(auction.decisions.filter((d: any) => d.rule_fired === 'R3_brand_safety' && d.status === 'rejected')).toHaveLength(1);
    expect(auction.ranking.filter((r: any) => r.outcome === 'won')).toHaveLength(1);
  });

  it('advertiser wins by SCORE, not by being the highest CPM bid', async () => {
    const { body } = await runCampaign({});
    const auction = body.auction[0];
    const ranking = auction.ranking;
    const winner = auction.winner;

    expect(winner.buyer).toBe('Acme Sports');
    // every eligible bid exposes cpm, impressions and a score
    for (const r of ranking) {
      expect(r.cpm).toBeGreaterThan(0);
      expect(r.impressions).toBeGreaterThan(0);
      expect(typeof r.score).toBe('number');
    }
    // winner is the top-ranked (highest-score) bid
    expect(ranking[0].buyer_id).toBe(winner.buyer);
    expect(ranking[0].outcome).toBe('won');
    // the top-CPM bid is a competitor, not the advertiser
    const maxCpm = ranking.reduce((hi: any, r: any) => (r.cpm > hi.cpm ? r : hi));
    expect(maxCpm.buyer_id).not.toBe(winner.buyer);
    expect(maxCpm.cpm).toBeGreaterThan(winner.cpm);
  });

  it('clears at or below the winner bid with savings reported', async () => {
    const { body } = await runCampaign({});
    const auction = body.auction[0];
    const winner = auction.winner;
    const winnerRanking = auction.ranking.find((r: any) => r.outcome === 'won');
    const bidCpm = winnerRanking.cpm;
    expect(auction.clearing_cpm).toBeLessThanOrEqual(bidCpm);
    expect(winner.cpm).toBe(auction.clearing_cpm);
    expect(auction.savings).toBe(+(bidCpm - auction.clearing_cpm).toFixed(2));
    expect(auction.savings).toBeGreaterThanOrEqual(0);
    expect(body.media_buy.media_buy_id).toBeTruthy();
  });

  it('the anchor is guaranteed eligible on any brief and wins on yield — not by being the highest CPM bid', async () => {
    const { body } = await runCampaign({ brief: 'Crypto exchange brand push to US traders.' });
    expect(body.status).toBe('accepted');
    const auction = body.auction[0];
    expect(auction.bids).toHaveLength(5);
    expect(auction.winner.buyer).toBe('Acme Sports');
    const top = auction.ranking[0];
    expect(top.buyer_id).toBe(auction.winner.buyer);
    expect(top.outcome).toBe('won');
    expect(auction.clearing_cpm).toBeLessThanOrEqual(top.cpm);
    expect(auction.savings).toBeGreaterThanOrEqual(0);
    const maxCpm = auction.ranking.reduce((hi: any, r: any) => (r.cpm > hi.cpm ? r : hi));
    expect(maxCpm.buyer_id).not.toBe('Acme Sports');
  });

  it('a walkaway cap below every seller floor still books — guaranteed booking overrides the price ceiling as a last resort', async () => {
    const { body } = await runCampaign({ brief: 'Premium running-shoe campaign on CTV with a hard max CPM cap of $25.' });
    expect(body.status).toBe('accepted');
    expect(body.booking_guaranteed).toBe(true);
    expect(body.walkaway_overridden).toBe(true);
    expect(body.media_buy).toBeTruthy();
    expect(body.selection.rejected.length).toBeGreaterThan(0);
  });
});
