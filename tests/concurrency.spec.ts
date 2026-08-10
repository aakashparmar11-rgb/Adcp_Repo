import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
process.env.AUCTION_WINDOW_MS = '300000';
const { createApp: seller } = await import('../seller-agent/src/server.js');
let a: Server;
const BASE = 'http://localhost:4103';
beforeAll(async () => { a = seller().listen(4103); await new Promise((r) => setTimeout(r, 50)); });
afterAll(() => { a.close(); });

// Capacity math (pinned by the catalog + config):
//   forecast_supply = 50,000,000 (sports_ctv_pubmatic)
//   safety_buffer   = 5% of 50,000,000 = 2,500,000  ->  hard cap: sold <= 47,500,000
//   seeded remaining via /inventory = 2,900,000  ->  sold = 47,100,000
//   supportable FULL 100k bids = floor((2,900,000 - 2,500,000) / 100,000) = 4
//
// run_auction negotiates partial fills: once the full-100k slots are gone, a
// bidder whose request exceeds the remainder is countered to a smaller volume
// and committed under the SAME CAS guard — so it can never oversell. The
// create_media_buy path has no partial-fill step (gate rejects first).
const PRODUCT = 'sports_ctv_pubmatic';
const IMPRESSIONS = 100_000;
const SUPPORTABLE = 4;
const FORECAST = 50_000_000;
const BUFFER = FORECAST * 0.05;
const SEEDED_REMAINING = 2_900_000;
const SEEDED_SOLD = FORECAST - SEEDED_REMAINING;
const SOLD_CAP = FORECAST - BUFFER;

async function seedInventory() {
  await fetch(`${BASE}/reset`, { method: 'POST' });
  await fetch(`${BASE}/inventory`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ [PRODUCT]: SEEDED_REMAINING }),
  });
}

function createBuy(i: number) {
  return fetch(`${BASE}/adcp/create_media_buy`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      idempotency_key: `race-create-${i}`,
      account: { id: `acc-${i}` },
      brand: { name: `Buyer ${i}`, category: 'Apparel' },
      packages: [{ product_id: PRODUCT, budget: 3500, pricing_option_id: 'cpm_standard', bid_price: 35 }],
      start_time: '2026-08-01T00:00:00Z', end_time: '2026-08-31T00:00:00Z',
      impressions: IMPRESSIONS,
    }),
  });
}

function runAuction(i: number) {
  return fetch(`${BASE}/adcp/run_auction`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      product_id: PRODUCT,
      bids: [{ buyer: `Racer ${i}`, category: 'Apparel', cpm: 35, impressions: IMPRESSIONS }],
    }),
  });
}

async function ledger() {
  const res = await fetch(`${BASE}/adcp/_ledger`);
  const body: any = await res.json();
  return {
    ...body.ledgers.find((l: any) => l.product_id === PRODUCT),
    remaining: body.inventory[PRODUCT],
  };
}

async function read(res: Response) {
  let body: any;
  try { body = await res.json(); } catch { body = {}; }
  return { status: res.status, body };
}

/**
 * Exact-accounting invariants: booked impressions sum EXACTLY to ledger.sold,
 * the safety buffer is never pierced, and one CAS bump per booking.
 */
async function assertInvariants(successes: Array<{ impressions: number }>) {
  const booked = successes.reduce((s, b) => s + b.impressions, 0);
  const fullWins = successes.filter((s) => s.impressions === IMPRESSIONS).length;

  const l = await ledger();
  expect(fullWins).toBeLessThanOrEqual(SUPPORTABLE);
  expect(l.sold).toBe(SEEDED_SOLD + booked);        // EXACT accounting
  expect(l.sold).toBeLessThanOrEqual(SOLD_CAP);     // buffer never pierced
  expect(l.version).toBe(successes.length);         // one CAS bump per booking
  expect(l.remaining).toBe(FORECAST - l.sold);
}

describe('CAS ledger — live concurrent-load race', () => {
  it('20 concurrent create_media_buy: exactly the supportable number win, sold exact, rest reject cleanly', async () => {
    await seedInventory();

    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => createBuy(i)));
    const results = await Promise.all(responses.map(read));

    const wins = results.filter((r) => r.status === 200 && r.body.status === 'completed');
    const rejected = results.filter((r) => r.status !== 200 || r.body.status !== 'completed');

    expect(wins).toHaveLength(SUPPORTABLE);         // no partial-fill path here
    expect(rejected).toHaveLength(20 - SUPPORTABLE);
    for (const r of rejected) {
      // a loser can be eliminated by the gate (no inventory left -> 403
      // R2_no_inventory) or caught by the CAS commit (409 insufficient) —
      // both are structured, clean rejections with a reason.
      expect([403, 409]).toContain(r.status);
      expect(typeof r.body.reason).toBe('string');
      expect(['insufficient', 'R2_partial_inventory', 'R2_no_inventory'].includes(r.body.code ?? r.body.reason)).toBe(true);
    }
    await assertInvariants(wins.map((w) => ({ impressions: w.body.decision.impressions })));
  });

  it('20 concurrent run_auction: at most the supportable number of full wins, partial fills CAS-guarded, sold exact', async () => {
    await seedInventory();

    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => runAuction(i)));
    const results = await Promise.all(responses.map(read));

    const wins = results.filter((r) => r.body.status === 'completed' && r.body.winner);
    const rejected = results.filter((r) => r.body.status !== 'completed');

    for (const r of rejected) {
      expect(r.status).toBe(200);                   // run_auction returns 200 + status
      expect(r.body.status).toBe('rejected');
      expect(r.body.decisions.length).toBeGreaterThan(0);
    }
    await assertInvariants(wins.map((w) => ({ impressions: w.body.winner.impressions })));
  });

  it('mixed 10 create_media_buy + 10 run_auction contention still exact', async () => {
    await seedInventory();

    const jobs: Promise<Response>[] = [];
    for (let i = 0; i < 10; i++) jobs.push(createBuy(i));
    for (let i = 10; i < 20; i++) jobs.push(runAuction(i));

    const responses = await Promise.all(jobs);
    const results = await Promise.all(responses.map(read));

    const successes = results
      .filter((r) => r.status === 200 && r.body.status === 'completed')
      .map((r) => ({ impressions: (r.body.winner ?? r.body.decision).impressions }));

    await assertInvariants(successes);
  });
});
