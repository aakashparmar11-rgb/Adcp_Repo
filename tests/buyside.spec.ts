import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUYER_PORT = 4111;
const SELLER_A_PORT = 4112;
const SELLER_B_PORT = 4113;

process.env.SELLER_URLS = `http://localhost:${SELLER_A_PORT},http://localhost:${SELLER_B_PORT}`;
process.env.OLLAMA_ENABLED = 'false';

const sellerA = () => fetch(`http://localhost:${SELLER_A_PORT}/health`);
const sellerB = () => fetch(`http://localhost:${SELLER_B_PORT}/health`);

let buyerServer: Server;
let sellers: ChildProcess[] = [];
let tmpRoot: string;

async function startSeller(opts: { port: number; name: string; catalogFile: string; dataDir: string }): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'seller-agent/src/server.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(opts.port),
      SELLER_NAME: opts.name,
      CATALOG_FILE: opts.catalogFile,
      DATA_DIR: opts.dataDir,
      BUYER_URL: `http://localhost:${BUYER_PORT}`,
    },
    stdio: 'pipe',
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  sellers.push(child);
  const url = `http://localhost:${opts.port}/health`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return child;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Seller ${opts.name} on :${opts.port} never became healthy`);
}

const catalogA = [{
  seller_name: 'PubMatic',
  product_id: 'sports_ctv_pubmatic',
  name: 'PubMatic Sports CTV',
  description: 'Premium sports CTV inventory via PubMatic OpenWrap.',
  channel: 'Sports CTV',
  audience: 'Sports fans 25-44',
  geo: 'US metro',
  format_ids: ['video_30s'],
  delivery_type: 'guaranteed',
  pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 32, floor_price: 30 }],
  forecast: { reach: 50000000, ctr: 0.007, viewability: 0.82 },
  availability: 'Available',
}];

const catalogB = [{
  seller_name: 'Premium Sports Network',
  product_id: 'premium_sports_netwo_0',
  name: 'Premium Sports Network Sports CTV',
  description: 'Sports CTV inventory from the Premium Sports Network.',
  channel: 'Sports CTV',
  audience: 'Sports fans 25-44',
  geo: 'US metro',
  format_ids: ['video_30s'],
  delivery_type: 'guaranteed',
  pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 15, floor_price: 12 }],
  forecast: { reach: 50000000, ctr: 0.007, viewability: 0.82 },
  availability: 'Available',
}];

const brief = {
  name: 'test',
  brief: 'Premium athletic footwear launch for sports fans on CTV video.',
  budget: 30000,
  start_time: '2026-08-01T00:00:00Z',
  end_time: '2026-08-31T00:00:00Z',
  buyer: 'Acme Sports',
  topology: 'one-to-many',
};

async function runCampaign() {
  const res = await fetch(`http://localhost:${BUYER_PORT}/campaigns/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(brief),
  });
  return res.json();
}

describe('one-to-many buy-side selection', () => {
  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'adcp-buyside-'));
    const catA = join(tmpRoot, 'catalog-a.json');
    const catB = join(tmpRoot, 'catalog-b.json');
    writeFileSync(catA, JSON.stringify(catalogA));
    writeFileSync(catB, JSON.stringify(catalogB));
    const dataA = join(tmpRoot, 'data-a');
    const dataB = join(tmpRoot, 'data-b');
    await startSeller({ port: SELLER_A_PORT, name: 'PubMatic', catalogFile: catA, dataDir: dataA });
    await startSeller({ port: SELLER_B_PORT, name: 'Premium Sports Network', catalogFile: catB, dataDir: dataB });
    await sellerA();
    await sellerB();
    const { createApp: createBuyer } = await import('../buyer-agent/src/server.js');
    buyerServer = createBuyer().listen(BUYER_PORT);
    await new Promise((r) => setTimeout(r, 50));
  });

  afterAll(async () => {
    for (const child of sellers) child.kill('SIGTERM');
    if (buyerServer) buyerServer.close();
  });

  it('fans out to every registered seller, ranks one offer per seller, and books the top-fit seller directly — zero auctions', async () => {
    const body: any = await runCampaign();
    expect(body.status).toBe('accepted');
    expect(body.topology).toBe('one-to-many');
    expect(body.bids).toHaveLength(0);
    expect(body.auction).toHaveLength(0);
    expect(body.seller).toBeTruthy();
    expect(body.media_buy.media_buy_id).toBeTruthy();

    // Ranking holds exactly one entry per registered seller, with cpm + fit + breakdown.
    expect(body.selection.ranking).toHaveLength(2);
    const sellers = body.selection.ranking.map((r: any) => r.seller_id).sort();
    expect(sellers).toEqual(['Premium Sports Network', 'PubMatic']);
    for (const r of body.selection.ranking) {
      expect(r.seller_id).toBeTruthy();
      expect(r.offer_id).toBeTruthy();
      expect(r.cpm).toBeGreaterThan(0);
      expect(r.fit).toBeGreaterThan(0);
      expect(r.breakdown).toBeDefined();
      expect(r.fit).toBeCloseTo(r.breakdown.total, 5);
    }
    // Fit-descending order; the two catalogs tie on fit so the cheaper one ranks first.
    expect(body.selection.ranking[0].fit).toBeGreaterThanOrEqual(body.selection.ranking[1].fit);
    expect(body.selection.ranking[0].seller_id).toBe('Premium Sports Network');
    expect(body.selection.ranking[0].cpm).toBe(15);
    expect(body.selection.ranking[1].seller_id).toBe('PubMatic');
    expect(body.selection.ranking[1].cpm).toBe(32);

    // Top-ranked on fit (cheaper, ties, wins the tie-break)...
    expect(body.selection.ranking[0].seller_id).toBe('Premium Sports Network');
    expect(body.selection.ranking[0].cpm).toBe(15);

    // ...but the winner is the seller actually booked: Premium is below the
    // seller floor so it declines, and the buyer falls through to PubMatic.
    expect(body.selection.winner.seller_id).toBe('PubMatic');
    expect(body.selection.winner.cpm).toBe(32);
    expect(body.seller).toBe('PubMatic');
  });

  it('falls through the ranking when the top-ranked seller declines, booking the next-ranked seller', async () => {
    // Premium Sports Network lists at $15 CPM, below the seller floor of $30 —
    // its create_media_buy is countered/declined, so the buyer must walk down
    // the ranking and book PubMatic instead.
    const body: any = await runCampaign();
    expect(body.status).toBe('accepted');
    expect(body.seller).toBe('PubMatic');
    expect(body.media_buy.media_buy_id).toBeTruthy();

    const won = body.timeline.filter((e: any) => e.status === 'won');
    const lost = body.timeline.filter((e: any) => e.status === 'lost');
    expect(won).toHaveLength(1);
    expect(won[0].buyer).toBe('PubMatic');
    expect(won[0].decision).toBe('Fall-through after top-ranked decline');
    expect(lost.some((e: any) => e.buyer === 'Premium Sports Network')).toBe(true);
  });
});
