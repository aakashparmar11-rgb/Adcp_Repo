import dotenv from 'dotenv';
import { resolve as resolvePath, dirname } from 'path';
import { fileURLToPath } from 'url';
dotenv.config({ path: resolvePath(dirname(fileURLToPath(import.meta.url)), '../../.env') });
import express from 'express';
import cors from 'cors';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { id, type Audit, type BuyerBid, type PackageRequest, type Product } from '@poc/shared';
import { auctionService } from './auctionService.js';
import { auditService, addAudit } from './auditService.js';
import { setTimeline, getTimeline } from './timelineStore.js';
import { pendingAuctions } from './pendingAuctions.js';
import { withIdempotency, clearIdempotency } from './idempotency.js';
import { subscribe, trace, traceService } from './traceService.js';
import { loadInventory, saveInventory, decrementInventory, resetInventory, loadBuys, saveBuy, getBuy, resetBuys, loadAudit, saveAudit, resetAudit } from '@poc/shared';

import { createLlmClient } from '@poc/shared';
const llm = createLlmClient();

interface DeliveryMetrics {
  ctr: number;
  viewability: number;
  completion: number;
  leakage: number;
  pacing: number;
}

async function generateDeliveryMetrics(buyer: string, product: Product, budget: number, days: number): Promise<DeliveryMetrics> {
  try {
    const prompt = `Generate realistic ad delivery metrics for a campaign.
Buyer: ${buyer}
Product: ${product.name} (${product.channel})
Budget: $${budget}
Days active: ${days}

Return ONLY a JSON object with these fields:
- ctr: number (click-through rate, 0.001 to 0.02)
- viewability: number (0.7 to 0.99)
- completion: number (video completion rate, 0.5 to 0.98)
- leakage: number (ad leakage rate, 0.001 to 0.05)
- pacing: number (0.01 to 0.97)`;

    const text = await llm.generate(prompt, 'json');
    const parsed = JSON.parse(text || '{}');
    return {
      ctr: Math.max(0.001, Math.min(0.02, Number(parsed.ctr) || product.forecast.ctr)),
      viewability: Math.max(0.7, Math.min(0.99, Number(parsed.viewability) || 0.82)),
      completion: Math.max(0.5, Math.min(0.98, Number(parsed.completion) || 0.91)),
      leakage: Math.max(0.001, Math.min(0.05, Number(parsed.leakage) || 0.012)),
      pacing: Math.max(0.01, Math.min(0.97, Number(parsed.pacing) || Math.min(0.97, 0.12 * days))),
    };
  } catch {
    return { ctr: product.forecast.ctr, viewability: 0.82, completion: 0.91, leakage: 0.012, pacing: Math.min(0.97, 0.12 * days) };
  }
}

export const catalogPath = process.env.CATALOG_FILE
  ? resolve(process.env.CATALOG_FILE)
  : join(import.meta.dirname || process.cwd(), '../../catalog/products.json');
const productsData = JSON.parse(readFileSync(catalogPath, 'utf-8')) as Product[];
const sellerName = process.env.SELLER_NAME || 'Local Premium Media Seller';
export const products = productsData as Product[];
export const audit: Audit[] = auditService;

function record(correlation: string, session: string, stage: string, request: unknown, response: unknown, decision: string, rule_fired: string, reason: string, status: number, start: number, product: string, buyer?: string) {
  return trace({ correlation_id: correlation, session_id: session, buyer, product, stage, service: 'Seller ADCP Agent', request, response, decision, rule_fired, reason, status, latency_ms: Date.now() - start });
}
function log(task: string, payload: unknown, response: unknown, decision: string, start: number, correlation = '') {
  const entry = { timestamp: new Date().toISOString(), request_id: id('req'), correlation_id: correlation || id('corr'), agent: 'seller' as const, task, payload, response, decision, latency_ms: Date.now() - start };
  addAudit(entry);
  saveAudit(entry);
}

export function createApp() {
  const app = express(); app.use(cors()); app.use(express.json());

  // Load persisted inventory into auction service on startup
  const persistedInventory = loadInventory();
  auctionService.loadInventory(persistedInventory);

  app.get('/.well-known/adagents.json', (_q, r) => r.json({ adagents: [{ name: sellerName, protocol: 'adcp', endpoint: `http://localhost:${process.env.PORT || 4001}/adcp`, capabilities: ['get_products', 'create_media_buy', 'get_media_buy_delivery', 'auction', 'submit_bid'] }] }));
  app.get('/health', (_q, r) => r.json({ status: 'ok', agent: 'seller', seller: sellerName, products: products.length, buys: loadBuys().length, inventory: auctionService.inventory() }));
  app.get('/traces', (q, r) => r.json(traceService.list(q.query.correlation_id as string | undefined)));
  app.get('/traces/stream', (_q, r) => subscribe(r));
  app.get('/timeline/:correlation', (q, r) => r.json(getTimeline(q.params.correlation)));
  app.get('/audit', (_q, r) => r.json(loadAudit()));
  app.get('/adcp/_ledger', (_q, r) => r.json({ ledgers: auctionService.debugLedgers(), inventory: auctionService.inventory() }));

  app.post('/reset', (_q, r) => {
    auctionService.reset();
    pendingAuctions.clear();
    clearIdempotency();
    resetBuys();
    resetAudit();
    resetInventory();
    traceService.clear();
    auctionService.loadInventory(loadInventory());
    r.json({ status: 'reset', inventory: auctionService.inventory() });
  });

  app.post('/inventory', (q, r) => {
    const updates = q.body as Record<string, number>;
    const current = auctionService.inventory();
    const merged = { ...current, ...updates };
    auctionService.loadInventory(merged);
    saveInventory(merged);
    r.json({ status: 'updated', inventory: auctionService.inventory() });
  });

  app.post('/adcp/get_products', (q, r) => { const start = Date.now(); const body = q.body; const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session');
    if (body.buying_mode !== 'brief' || typeof body.brief !== 'string' || !body.account || !body.brand) return r.status(400).json({ error: 'Invalid AdCP 3.1 get_products request: buying_mode, brief, account, and brand are required for this POC' });
    const response = { $schema: 'https://adcontextprotocol.org/schemas/3.1.4/media-buy/get-products-response.json', context_id: id('ctx'), products, catalog_version: 'local-v1' };
    log('get_products', body, response, 'catalog returned', start, correlation); record(correlation, session, 'get_products', body, response, 'Catalog returned', 'catalog.product_match', `Returned ${products.length} catalog products for buyer ranking.`, 200, start, 'catalog'); r.json(response);
  });

  app.post(['/adcp/evaluateBid', '/adcp/evaluate_bid'], async (q, r) => { const start = Date.now(); const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session'); const body = q.body as { product_id?: string; bid?: BuyerBid };
    if (!body.product_id || !body.bid) return r.status(400).json({ error: 'product_id and bid are required' });
    const product = products.find((item) => item.product_id === body.product_id);
    if (!product) return r.status(400).json({ error: 'Unknown product' });
    const decision = await auctionService.evaluate(body.bid, product);
    const counter_offer = decision.counter_cpm ? { product_id: product.product_id, bid_price: decision.counter_cpm, minimum_budget: Math.ceil(decision.counter_cpm * body.bid.impressions / 1000) } : decision.counter_impressions ? { product_id: product.product_id, counter_impressions: decision.counter_impressions } : undefined;
    record(correlation, session, 'Seller Evaluation', body, { ...decision, counter_offer }, decision.status === 'eligible' ? 'Pass' : decision.status === 'countered' ? 'Countered with floor/inventory' : 'Rejected', 'seller.' + decision.rule_fired, decision.reason, decision.http_status, start, product.product_id, body.bid.buyer);
    r.status(decision.http_status).json({ ...decision, counter_offer });
  });

  app.post('/adcp/create_media_buy', async (q, r) => { const start = Date.now(); const body = q.body as { idempotency_key?: string; account?: unknown; brand?: { name?: string; category?: string }; packages: PackageRequest[]; start_time: string; end_time: string; rounds?: number; buyer?: string; impressions?: number }; const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session');
    if (!body.idempotency_key || !body.account || !body.brand || !body.start_time || !body.end_time) return r.status(400).json({ error: 'Invalid AdCP 3.1 create_media_buy request: idempotency_key, account, brand, start_time, and end_time are required' });
    const brand = body.brand!;
    try {
      const response = await withIdempotency(body.idempotency_key, async () => {
        const pkg = body.packages?.[0]; const product = products.find((item) => item.product_id === pkg?.product_id); if (!product || !pkg) return { http: 400, json: { error: 'Unknown product or missing packages' } };
        const proposed = pkg.bid_price ?? pkg.budget / (product.forecast.reach / 1000); const impressions = body.impressions || Math.round(pkg.budget / proposed * 1000);
        const bid = { buyer: body.buyer || brand.name || 'Buyer', category: brand.category || 'Apparel', cpm: proposed, impressions };
        const decision = await auctionService.evaluate(bid, product);
        if (decision.status !== 'eligible') {
          const payload = { status: decision.status === 'rejected' ? 'rejected' : 'countered', reason: decision.rule_fired, counter_offer: decision.counter_cpm ? { product_id: product.product_id, bid_price: decision.counter_cpm, minimum_budget: Math.ceil(decision.counter_cpm * impressions / 1000) } : decision.counter_impressions ? { product_id: product.product_id, counter_impressions: decision.counter_impressions } : undefined };
          log('create_media_buy', body, payload, decision.decision, start, correlation); record(correlation, session, decision.status === 'rejected' ? 'Brand Safety' : 'Floor Validation', body, payload, decision.decision, decision.rule_fired, decision.reason, decision.http_status, start, product.product_id, bid.buyer);
          return { http: decision.http_status, json: payload };
        }
        const result = await auctionService.run([bid], product);
        if (result.status === 'no_winner' || !result.winner) {
          const reason = result.commit_reason === 'insufficient'
            ? 'Inventory exhausted before the commit — a concurrent buy took the last impressions.'
            : 'Inventory reservation conflict — retry.';
          const payload = { status: 'rejected', reason, code: result.commit_reason || 'no_inventory' };
          log('create_media_buy', body, payload, 'inventory conflict', start, correlation); record(correlation, session, 'Inventory Validation', body, payload, 'Rejected', 'inventory.cas_conflict', reason, 409, start, product.product_id, bid.buyer);
          return { http: 409, json: payload };
        }
        const winner = result.winner!; const buy = auctionService.book(winner, pkg, body.rounds, result.media_buy_id);
        const storedBuy = { media_buy_id: buy.media_buy_id, correlation, session, product_id: product.product_id, buyer: bid.buyer, total_budget: buy.total_budget, bid_price: winner.cpm, impressions: winner.impressions, created_at: buy.created_at, packages: buy.packages };
        saveBuy(storedBuy);
        decrementInventory(product.product_id, winner.impressions);
        const payload = { status: 'completed', media_buy: buy, decision: winner, inventory: auctionService.inventory() }; log('create_media_buy', body, payload, 'booking confirmed', start, correlation); record(correlation, session, 'Commit + Audit', body, payload, 'Booked', 'inventory.cas_commit', `Hold converted to a booking via CAS at $${winner.cpm.toFixed(2)} CPM.`, 200, start, product.product_id, bid.buyer);
        return { http: 200, json: payload };
      });
      r.status(response.http).json(response.json);
    } catch (error) { r.status(500).json({ error: error instanceof Error ? error.message : 'booking failed' }); }
  });

  app.post('/adcp/run_auction', async (q, r) => { const start = Date.now(); const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session'); const bids = q.body?.bids as BuyerBid[]; const product = products.find((item) => item.product_id === q.body?.product_id);
    if (!Array.isArray(bids) || !bids.length) return r.status(400).json({ error: 'Auction requires one or more buyer bids.' });
    if (!product) return r.status(400).json({ error: 'Auction requires a valid product_id from the catalog.' });
    record(correlation, session, 'Evaluation', { bids }, { inventory: auctionService.inventory() }, 'Evaluation started', 'auction.open', `Evaluating all buyer bids against the ${product.product_id} inventory snapshot.`, 200, start, product.product_id);
    const result = await auctionService.run(bids, product); const decisions = result.decisions;
    setTimeline(correlation, decisions);
    for (const decision of decisions) record(correlation, session, decision.status === 'rejected' ? 'Guardrail' : decision.status === 'walked_away' ? 'Re-bid' : decision.status === 'won' || decision.status === 'lost' ? 'Winner Selection' : 'Inventory Validation', { bid: bids.find((bid) => bid.buyer === decision.buyer) }, decision, decision.decision, decision.rule_fired, decision.reason, decision.http_status, start, product.product_id, decision.buyer);
    const winner = decisions.find((decision) => decision.status === 'won');
    const media_buy = winner ? auctionService.book(winner, { buyer_ref: `auction-${winner.buyer.toLowerCase().replace(/\W+/g, '-')}`, product_id: product.product_id, budget: winner.revenue || 0, pricing_option_id: 'cpm_standard', bid_price: winner.cpm }, 1, result.media_buy_id) : undefined;
    if (media_buy) {
      const storedBuy = { media_buy_id: media_buy.media_buy_id, correlation, session, product_id: product.product_id, buyer: winner!.buyer, total_budget: media_buy.total_budget, bid_price: winner!.cpm, impressions: winner!.impressions, created_at: media_buy.created_at, packages: media_buy.packages };
      saveBuy(storedBuy);
      decrementInventory(product.product_id, winner!.impressions);
    }
    const response = { status: winner ? 'completed' : 'rejected', decisions, winner, media_buy, inventory: auctionService.inventory(), ranking: result.ranking, clearing_cpm: result.clearing_cpm, savings: result.savings, commit_reason: result.commit_reason };
    if (winner) record(correlation, session, 'Commit + Audit', { winner }, response, 'Hold converted', 'inventory.cas_commit', `${winner.impressions.toLocaleString()} impressions converted from hold via CAS.`, 200, start, product.product_id, winner.buyer);
    else if (result.commit_reason) record(correlation, session, 'Inventory Validation', { bids }, response, 'Rejected', 'inventory.cas_conflict', `Auction winner lost the CAS commit (${result.commit_reason}).`, 409, start, product.product_id);
    log('run_auction', { bids }, response, winner ? 'auction complete' : 'auction rejected', start, correlation); r.json(response);
  });

  app.post('/adcp/submit_bid', (q, r) => { const start = Date.now(); const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session'); const body = q.body as { product_id?: string; bid?: BuyerBid; packages?: PackageRequest[]; start_time?: string; end_time?: string; rounds?: number };
    if (!body.product_id || !body.bid || typeof body.bid.buyer !== 'string' || typeof body.bid.cpm !== 'number' || typeof body.bid.impressions !== 'number') return r.status(400).json({ error: 'Invalid submit_bid request: product_id and a full bid (buyer, category, cpm, impressions) are required' });
    const product = products.find((item) => item.product_id === body.product_id);
    if (!product) return r.status(400).json({ error: 'Unknown product' });
    try {
      const result = pendingAuctions.submit({ product_id: body.product_id, bid: body.bid, packages: body.packages, start_time: body.start_time, end_time: body.end_time, rounds: body.rounds }, product, correlation, session);
      log('submit_bid', { product_id: body.product_id, bid: body.bid }, result, result.status, start, correlation); r.json(result);
    } catch (error) { r.status(400).json({ error: error instanceof Error ? error.message : 'submit_bid failed' }); }
  });

  app.get('/adcp/auction/:auction_id', (q, r) => { const result = pendingAuctions.get(q.params.auction_id); if (!result) return r.status(404).json({ error: 'Unknown auction_id' }); r.json(result); });

  app.post('/adcp/auction/:auction_id/resolve', async (q, r) => { const start = Date.now(); const correlation = q.header('x-correlation-id') || id('corr'); const result = await pendingAuctions.resolveNow(q.params.auction_id); if (!result) return r.status(404).json({ error: 'Unknown auction_id' }); log('resolve_auction', { auction_id: q.params.auction_id }, result, result.status, start, correlation); r.json(result); });

  app.post('/adcp/get_media_buy_delivery', async (q, r) => { const start = Date.now(); const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session'); const buyData = getBuy(q.body.media_buy_id); if (!buyData) return r.status(404).json({ error: 'Unknown media_buy_id' }); const product = products.find((item) => item.product_id === buyData.product_id)!; const days = Math.max(1, Math.min(7, Math.floor((Date.now() - Date.parse(buyData.created_at)) / 86400000) + 1)); const ratio = Math.min(.97, .12 * days); const spend = Number((buyData.total_budget * ratio).toFixed(2)); const impressions = Math.round(spend / (buyData.bid_price || product.pricing_options[0].price) * 1000); const metrics = await generateDeliveryMetrics(buyData.buyer, product, buyData.total_budget, days); const daily = Array.from({ length: days }, (_, index) => ({ date: new Date(Date.now() - (days - 1 - index) * 86400000).toISOString().slice(0, 10), spend: Number((spend / days).toFixed(2)), impressions: Math.round(impressions / days), pacing: Math.round(metrics.pacing * 100) })); const response = { media_buy_id: buyData.media_buy_id, status: 'active', as_of: new Date().toISOString(), packages: [{ product_id: product.product_id, spend, impressions, ctr: metrics.ctr, viewability: metrics.viewability, completion: metrics.completion, leakage: metrics.leakage, pacing: metrics.pacing, daily }] }; log('get_media_buy_delivery', q.body, response, 'simulated delivery returned', start, correlation); record(correlation, session, 'Delivery', q.body, response, 'Delivery updated', 'delivery.simulation', 'LLM-driven delivery telemetry generated.', 200, start, product.product_id); r.json(response);
  });
  return app;
}
if (process.env.NODE_ENV !== 'test') {
  createApp().listen(process.env.PORT || 4001, async () => {
    console.log(`Seller ADCP server (${sellerName}) on :${process.env.PORT || 4001}`);
    const buyerUrl = process.env.BUYER_URL || 'http://localhost:4000';
    try {
      await fetch(`${buyerUrl}/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: `http://localhost:${process.env.PORT || 4001}`, name: sellerName, catalog_file: catalogPath }),
      });
      console.log(`  Registered with buyer at ${buyerUrl}`);
    } catch { console.log(`  Note: buyer at ${buyerUrl} not reachable — register manually`); }
  });
}
