import express from 'express';
import cors from 'cors';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { id, type Audit, type BuyerBid, type PackageRequest, type Product } from '@poc/shared';
import { auctionService } from './auctionService.js';
import { auditService, addAudit } from './auditService.js';
import { setTimeline, getTimeline } from './timelineStore.js';
import { subscribe, trace, traceService } from './traceService.js';
import { loadInventory, saveInventory, decrementInventory, resetInventory, loadBuys, saveBuy, getBuy, resetBuys, loadAudit, saveAudit, resetAudit } from '@poc/shared';

const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
const ollamaModel = process.env.OLLAMA_MODEL || 'llama3.1';

interface DeliveryMetrics {
  ctr: number;
  viewability: number;
  completion: number;
  leakage: number;
  pacing: number;
}

async function generateDeliveryMetrics(buyer: string, product: Product, budget: number, days: number): Promise<DeliveryMetrics> {
  if (process.env.OLLAMA_ENABLED === 'false') {
    return { ctr: product.forecast.ctr, viewability: 0.82, completion: 0.91, leakage: 0.012, pacing: Math.min(0.97, 0.12 * days) };
  }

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
- pacing: number (0.01 to 0.97)

Do NOT include any text before or after the JSON.`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(`${ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: ollamaModel, prompt, stream: false, format: 'json', options: { temperature: 0.7 } }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new Error(`Ollama returned ${response.status}`);
    const data = (await response.json()) as { response?: string };
    const parsed = JSON.parse(data.response || '{}');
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

  app.get('/.well-known/adagents.json', (_q, r) => r.json({ adagents: [{ name: sellerName, protocol: 'adcp', endpoint: `http://localhost:${process.env.PORT || 4001}/adcp`, capabilities: ['get_products', 'create_media_buy', 'get_media_buy_delivery', 'auction'] }] }));
  app.get('/health', (_q, r) => r.json({ status: 'ok', agent: 'seller', products: products.length, buys: loadBuys().length, inventory: auctionService.inventory() }));
  app.get('/traces', (q, r) => r.json(traceService.list(q.query.correlation_id as string | undefined)));
  app.get('/traces/stream', (_q, r) => subscribe(r));
  app.get('/timeline/:correlation', (q, r) => r.json(getTimeline(q.params.correlation)));
  app.get('/audit', (_q, r) => r.json(loadAudit()));

  app.post('/reset', (_q, r) => {
    auctionService.reset();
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

  app.post('/adcp/create_media_buy', (q, r) => { const start = Date.now(); const body = q.body as { idempotency_key?: string; account?: unknown; brand?: { name?: string; category?: string }; packages: PackageRequest[]; start_time: string; end_time: string; rounds?: number; buyer?: string; impressions?: number }; const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session');
    if (!body.idempotency_key || !body.account || !body.brand || !body.start_time || !body.end_time) return r.status(400).json({ error: 'Invalid AdCP 3.1 create_media_buy request: idempotency_key, account, brand, start_time, and end_time are required' });
    const pkg = body.packages?.[0]; const product = products.find((item) => item.product_id === pkg?.product_id); if (!product || !pkg) return r.status(400).json({ error: 'Unknown product or missing packages' });
    const proposed = pkg.bid_price ?? pkg.budget / (product.forecast.reach / 1000); const impressions = body.impressions || Math.round(pkg.budget / proposed * 1000);
    const bid = { buyer: body.buyer || body.brand.name || 'Buyer', category: body.brand.category || 'Apparel', cpm: proposed, impressions };
    const decision = auctionService.evaluate(bid, product);
    if (decision.status !== 'eligible') { const response = { status: decision.status === 'rejected' ? 'rejected' : 'countered', reason: decision.rule_fired, counter_offer: decision.counter_cpm ? { product_id: product.product_id, bid_price: decision.counter_cpm, minimum_budget: Math.ceil(decision.counter_cpm * impressions / 1000) } : undefined }; log('create_media_buy', body, response, decision.decision, start, correlation); record(correlation, session, decision.status === 'rejected' ? 'Brand Safety' : 'Floor Validation', body, response, decision.decision, decision.rule_fired, decision.reason, decision.http_status, start, product.product_id, bid.buyer); return r.status(decision.http_status).json(response); }
    const result = auctionService.run([bid], product); const winner = result.winner!; const buy = auctionService.book(winner, pkg, body.rounds);
    const storedBuy = { media_buy_id: buy.media_buy_id, correlation, session, product_id: product.product_id, buyer: bid.buyer, total_budget: buy.total_budget, bid_price: bid.cpm, impressions: bid.impressions, created_at: buy.created_at, packages: buy.packages };
    saveBuy(storedBuy);
    decrementInventory(product.product_id, bid.impressions);
    const response = { status: 'completed', media_buy: buy, decision: winner, inventory: auctionService.inventory() }; log('create_media_buy', body, response, 'booking confirmed', start, correlation); record(correlation, session, 'Commit + Audit', body, response, 'Booked', 'inventory.atomic_reservation', 'Inventory reserved atomically before booking.', 200, start, product.product_id, bid.buyer); r.json(response);
  });

  app.post('/adcp/run_auction', (q, r) => { const start = Date.now(); const correlation = q.header('x-correlation-id') || id('corr'); const session = q.header('x-session-id') || id('session'); const bids = q.body?.bids as BuyerBid[]; const product = products.find((item) => item.product_id === q.body?.product_id);
    if (!Array.isArray(bids) || !bids.length) return r.status(400).json({ error: 'Auction requires one or more buyer bids.' });
    if (!product) return r.status(400).json({ error: 'Auction requires a valid product_id from the catalog.' });
    record(correlation, session, 'Evaluation', { bids }, { inventory: auctionService.inventory() }, 'Evaluation started', 'auction.open', `Evaluating all buyer bids against the ${product.product_id} inventory snapshot.`, 200, start, product.product_id);
    const result = auctionService.run(bids, product); const decisions = result.decisions;
    setTimeline(correlation, decisions);
    for (const decision of decisions) record(correlation, session, decision.status === 'rejected' ? 'Guardrail' : decision.status === 'walked_away' ? 'Re-bid' : decision.status === 'won' || decision.status === 'lost' ? 'Winner Selection' : 'Inventory Validation', { bid: bids.find((bid) => bid.buyer === decision.buyer) }, decision, decision.decision, decision.rule_fired, decision.reason, decision.http_status, start, product.product_id, decision.buyer);
    const winner = decisions.find((decision) => decision.status === 'won');
    const media_buy = winner ? auctionService.book(winner, { buyer_ref: `auction-${winner.buyer.toLowerCase().replace(/\W+/g, '-')}`, product_id: product.product_id, budget: winner.revenue || 0, pricing_option_id: 'cpm_standard', bid_price: winner.cpm }) : undefined;
    if (media_buy) {
      const storedBuy = { media_buy_id: media_buy.media_buy_id, correlation, session, product_id: product.product_id, buyer: winner!.buyer, total_budget: media_buy.total_budget, bid_price: winner!.cpm, impressions: winner!.impressions, created_at: media_buy.created_at, packages: media_buy.packages };
      saveBuy(storedBuy);
      decrementInventory(product.product_id, winner!.impressions);
    }
    const response = { status: winner ? 'completed' : 'rejected', decisions, winner, media_buy, inventory: auctionService.inventory() };
    if (winner) record(correlation, session, 'Commit + Audit', { winner }, response, 'Inventory reserved', 'inventory.atomic_reservation', `${winner.impressions.toLocaleString()} impressions reserved before booking.`, 200, start, product.product_id, winner.buyer);
    log('run_auction', { bids }, response, winner ? 'auction complete' : 'auction rejected', start, correlation); r.json(response);
  });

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
