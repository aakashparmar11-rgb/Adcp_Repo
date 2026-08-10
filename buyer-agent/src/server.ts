import dotenv from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });
import cors from 'cors';
import express from 'express';
import { CampaignBrief, id } from '@poc/shared';
import type { Audit, BidDecision, BuyerBid, BuyerMode, Product, Topology } from '@poc/shared';
import { trace as pushTrace, subscribe, traceService } from './traceService.js';
import { loadAudit, saveAudit, resetAudit } from '@poc/shared';
import type { Mandate, Offer, Selection } from './types.js';
import { selectBestOffer, collapsePerSeller } from './select.js';
import { buildCompetitiveField, buildPrimaryBid } from './competitors.js';
import {
  buildMandateFromBrief, buildFallbackAnchor, buildAbsoluteAnchor, type AnchorOffer,
} from './mandate.js';
import { discoverSellers, OFFER_WINDOW_MS } from './discovery.js';
import { runAgenticCampaign, interpretBriefWithLlm } from './agenticLoop.js';
import { createLlmClient } from '@poc/shared';
const llm = createLlmClient();

const sellers = new Set((process.env.SELLER_URLS || process.env.SELLER_URL || '').split(',').map((s) => s.trim()).filter(Boolean));
const registeredSellerInfo = new Map<string, { name: string; catalog_file?: string }>();
const audit: Audit[] = loadAudit() as Audit[];
const buySessions = new Map<string, { correlation: string; session: string; product_id: string; seller_url: string }>();
function trace(correlation_id:string, session_id:string, stage:string, request:unknown, response:unknown, decision:string, rule_fired:string, reason:string, status:number, start:number, product:string, buyer?:string) {
  pushTrace({ correlation_id, session_id, buyer, product, stage, service:'Buyer Agent', request, response, decision, rule_fired, reason, status, latency_ms:Date.now()-start });
}

type LlmPlan = {
  campaign_name: string;
  brand: string;
  product: string;
  audience: string;
  channel: string;
  geo: string;
  format: string;
  objective: string;
  selection_reason: string;
  keywords: string[];
};

const fallbackPlan: LlmPlan = {
  campaign_name: 'prompt-driven-campaign',
  brand: 'brand inferred from brief',
  product: 'product inferred from brief',
  audience: 'audience inferred from brief',
  channel: 'best matching available channel',
  geo: 'seller supported geography',
  format: 'seller supported format',
  objective: 'match campaign brief to high quality inventory',
  selection_reason: 'Fallback deterministic planner used because the local LLM did not return valid JSON.',
  keywords: [],
};

function inferCategory(text: string) {
  if (/gambl|casino|betting|sportsbook/i.test(text)) return 'Gambling';
  if (/auto|motor|vehicle|car/i.test(text)) return 'Auto';
  if (/telco|mobile|wireless|network/i.test(text)) return 'Telco';
  if (/media|stream|film|show/i.test(text)) return 'Media';
  return 'Apparel';
}

// No competitor generation needed. The buyer agent represents the advertiser
// and evaluates SSP offers against the campaign mandate. Each SSP (seller agent)
// returns a single offer for its inventory. The buyer gates (hard constraints),
// scores (fit score), and books the best match.

const log = (
  task: string,
  payload: unknown,
  response: unknown,
  decision: string,
  start: number,
  correlation: string,
) => {
  const entry = {
    timestamp: new Date().toISOString(),
    request_id: id('req'),
    correlation_id: correlation,
    agent: 'buyer' as const,
    task,
    payload,
    response,
    decision,
    latency_ms: Date.now() - start,
  };
  audit.unshift(entry);
  saveAudit(entry);
};

async function call(task: string, body: unknown, correlation: string, session: string, product: string, sellerUrl?: string) {
  const baseUrl = sellerUrl || Array.from(sellers)[0] || 'http://localhost:4001';
  const start = Date.now();
  const response = await fetch(`${baseUrl}/adcp/${task}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlation, 'x-session-id': session },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  log(task, body, data, response.ok ? 'success' : 'failure', start, correlation);
  trace(correlation, session, task === 'get_products' ? 'get_products' : task === 'evaluateBid' ? 'Seller Evaluation' : task === 'run_auction' ? 'Bid Submission' : task === 'get_media_buy_delivery' ? 'Delivery' : 'Commit + Audit', body, data, response.ok ? 'Success' : 'Failure', `adcp.${task}`, response.ok ? 'ADCP response received.' : (data.error || 'ADCP request failed.'), response.status, start, product);
  // 409 on create_media_buy is a legitimate "countered" business outcome
  // (price counter or inventory conflict), carrying a usable body the caller
  // needs to inspect (counter_offer) — not a hard failure to throw away.
  if (!response.ok && response.status !== 409) throw new Error(data.error || task);
  return data;
}

function extractJson(text: string) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] || text.match(/\{[\s\S]*\}/)?.[0] || text;
  return JSON.parse(candidate);
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

async function planWithLocalLlm(brief: CampaignBrief, correlation: string): Promise<LlmPlan> {
  const start = Date.now();
  const prompt = `You are an AI media buying planner for an AdCP buyer agent.
Return JSON only with these exact fields:
campaign_name, brand, product, audience, channel, geo, format, objective, selection_reason, keywords.
campaign_name must be a short slug-like campaign name based on the actual brand/product in the brief.
keywords must be an array of short lowercase terms useful for matching ad inventory.

Campaign:
Name: ${brief.name}
Brief: ${brief.brief}
Budget: ${brief.budget ?? 'not specified — infer from brief'}
Start: ${brief.start_time}
End: ${brief.end_time}`;

  if (process.env.OLLAMA_ENABLED === 'false') {
    const plan = { ...fallbackPlan, keywords: brief.brief.toLowerCase().split(/\W+/).filter(Boolean).slice(0, 12) };
    log('local_llm_plan', { model: llm.model, prompt }, plan, 'llm disabled; fallback used', start, correlation);
    return plan;
  }

  try {
    const text = await llm.generate(prompt, 'json');
    const parsed = extractJson(text || '{}') as Partial<LlmPlan>;
    const plan: LlmPlan = {
      campaign_name: slugify(String(parsed.campaign_name || `${parsed.brand || 'prompt'}-${parsed.product || 'campaign'}`)) || fallbackPlan.campaign_name,
      brand: String(parsed.brand || fallbackPlan.brand),
      product: String(parsed.product || fallbackPlan.product),
      audience: String(parsed.audience || fallbackPlan.audience),
      channel: String(parsed.channel || fallbackPlan.channel),
      geo: String(parsed.geo || fallbackPlan.geo),
      format: String(parsed.format || fallbackPlan.format),
      objective: String(parsed.objective || fallbackPlan.objective),
      selection_reason: String(parsed.selection_reason || fallbackPlan.selection_reason),
      keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String) : [],
    };
    log('local_llm_plan', { model: llm.model, prompt }, plan, 'llm plan generated', start, correlation);
    return plan;
  } catch (error) {
    const plan = { ...fallbackPlan, selection_reason: error instanceof Error ? error.message : fallbackPlan.selection_reason };
    log('local_llm_plan', { model: llm.model, prompt }, plan, 'llm unavailable; fallback used', start, correlation);
    return plan;
  }
}

function normalizeChannel(raw: string): string {
  const lower = raw.toLowerCase();
  if (/ctv|ott|video/.test(lower)) return 'ctv';
  if (/display/.test(lower)) return 'display';
  if (/audio/.test(lower)) return 'audio';
  if (/native/.test(lower)) return 'native';
  if (/dooh/.test(lower)) return 'dooh';
  if (/mobile/.test(lower)) return 'mobile';
  const words = lower.split(/\W+/);
  return words[words.length - 1] || 'display';
}

function productToOffer(product: Product & { seller_url: string; seller_name: string }, _receivedAt: number): Offer {
  return {
    offer_id: `${product.seller_name}_${product.product_id}`,
    seller_id: product.seller_name,
    product_id: product.product_id,
    channel: normalizeChannel(product.channel),
    cpm: product.pricing_options[0]?.price ?? 0,
    available: product.forecast?.reach ?? 0,
    viewability: product.forecast?.viewability ?? 0,
    guaranteed: product.delivery_type === 'guaranteed',
    pricing_version: 1,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    received_at: _receivedAt,
  };
}

async function pollAuction(sellerUrl: string, auctionId: string, timeoutMs = 12_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${sellerUrl}/adcp/auction/${auctionId}`);
    const data = await res.json();
    if (data.status !== 'pending') return data;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Auction ${auctionId} did not resolve within ${timeoutMs}ms`);
}

type BuyOutcome = {
  media_buy?: { media_buy_id: string };
  auction: any[];
  timeline: any[];
  bids: BuyerBid[];
};

async function runSimulatedFieldMode(input: {
  buyerName: string;
  brief: CampaignBrief;
  llm_plan: LlmPlan;
  productByOffer: Map<string, Product & { seller_url: string; seller_name: string }>;
  selection: Selection;
  mandate: Mandate;
  correlation: string;
  session: string;
}): Promise<BuyOutcome> {
  const { buyerName, brief, productByOffer, selection, mandate, correlation, session } = input;
  const auctions: any[] = [];
  const allBids: BuyerBid[] = [];
  let bookedMediaBuy: { media_buy_id: string } | undefined;

  // Walk the ranked sellers and auction each one. The mandate-aware field
  // guarantees the advertiser's anchor bid is eligible at every seller, so a
  // win always books; if a competitor out-ranks the anchor (or a walkaway
  // guard fires), the buyer falls through to the next-ranked seller instead of
  // stranding the whole campaign on one lost auction.
  for (const candidate of selection.ranking) {
    const prod = productByOffer.get(candidate.offer_id);
    if (!prod) continue;
    const bids = buildCompetitiveField(brief, prod, prod.forecast.reach, mandate.budget, buyerName, mandate);
    const primary = bids[0];
    allBids.push(...bids);

    trace(correlation, session, 'Bid Submission', { auction_mode: 'simulated-field', seller: prod.seller_name, bids }, {}, 'Bids submitted', 'buyer.auction.submit', `Submitting ${bids.length} bids (${bids.map(b => b.buyer).join(', ')}) to ${prod.seller_name} for ${prod.product_id}.`, 200, Date.now(), prod.product_id, buyerName);

    const result = await call('run_auction', { bids, product_id: prod.product_id }, correlation, session, prod.product_id, prod.seller_url);
    const decisions: BidDecision[] = result?.decisions || [];
    const winner: BidDecision | undefined = result?.winner;

    auctions.push({ status: result.status, seller: prod.seller_name, seller_url: prod.seller_url, product_id: prod.product_id, bids, decisions, winner, media_buy: result.media_buy, clearing_cpm: result.clearing_cpm, savings: result.savings, ranking: result.ranking || [] });

    if (winner && winner.buyer === primary.buyer) {
      if (winner.cpm >= mandate.walkaway_cpm) {
        trace(correlation, session, 'Booking', { seller: prod.seller_name, clearing: winner.cpm, walkaway: mandate.walkaway_cpm }, {}, 'Walked away', 'buyer.walkaway_guard', `Clearing $${winner.cpm} CPM at/above walkaway $${mandate.walkaway_cpm} — declining and moving on to the next SSP.`, 200, Date.now(), prod.product_id, buyerName);
        continue;
      }
      bookedMediaBuy = result.media_buy;
      buySessions.set(result.media_buy.media_buy_id, { correlation, session, product_id: prod.product_id, seller_url: prod.seller_url });
      trace(correlation, session, 'Commit + Audit', { winner, buyer: buyerName }, result.media_buy, 'Booked', 'auction.min_winning_bid', `${buyerName} won the ${prod.seller_name} auction, cleared at $${winner.cpm} CPM (below walkaway $${mandate.walkaway_cpm}).`, 200, Date.now(), prod.product_id, buyerName);
      break;
    }
    if (result.status === 'completed') {
      trace(correlation, session, 'Booking', { seller: prod.seller_name, outbid: winner?.buyer }, {}, 'Outbid', 'auction.lost', `${buyerName} was outbid by ${winner?.buyer} on ${prod.seller_name}; moving to the next-ranked SSP.`, 200, Date.now(), prod.product_id, buyerName);
    }
  }

  return { media_buy: bookedMediaBuy, auction: auctions, timeline: auctions.flatMap(a => a.decisions), bids: allBids };
}

async function runRealMode(input: {
  buyerName: string;
  brief: CampaignBrief;
  llm_plan: LlmPlan;
  productByOffer: Map<string, Product & { seller_url: string; seller_name: string }>;
  selection: Selection;
  mandate: Mandate;
  correlation: string;
  session: string;
}): Promise<BuyOutcome> {
  const { buyerName, brief, llm_plan, productByOffer, selection, mandate, correlation, session } = input;
  const winner = selection.winner;
  const prod = winner ? productByOffer.get(winner.offer_id) : undefined;
  if (!winner || !prod) throw new Error('No eligible SSP to bid on');

  const primary = buildPrimaryBid(brief, llm_plan, prod, prod.forecast.reach, mandate.budget, buyerName, mandate);

  trace(correlation, session, 'Bid Submission', { auction_mode: 'real', seller: prod.seller_name, bid: primary }, {}, 'Bid submitted', 'buyer.auction.submit', `${buyerName} submitted a bid to ${prod.seller_name} for ${prod.product_id} — awaiting auction resolution.`, 200, Date.now(), prod.product_id, buyerName);

  const submission = await call('submit_bid', {
    product_id: prod.product_id,
    bid: primary,
    start_time: brief.start_time,
    end_time: brief.end_time,
  }, correlation, session, prod.product_id, prod.seller_url);

  const resolved = await pollAuction(prod.seller_url, submission.auction_id);
  const won = resolved.winner?.buyer === primary.buyer;

  if (won && resolved.media_buy) {
    buySessions.set(resolved.media_buy.media_buy_id, { correlation, session, product_id: prod.product_id, seller_url: prod.seller_url });
  }

  if (!won) {
    trace(correlation, session, 'Auction Outcome', { auction_id: resolved.auction_id, submitted: primary.buyer, winner: resolved.winner?.buyer }, { bids: resolved.bids }, 'Lost', 'auction.max_revenue', `${primary.buyer} lost the ${prod.seller_name} auction to ${resolved.winner?.buyer}.`, 200, Date.now(), prod.product_id, primary.buyer);
  }

  return {
    media_buy: won ? resolved.media_buy : undefined,
    auction: [{
      auction_id: resolved.auction_id,
      status: resolved.status,
      seller: prod.seller_name,
      seller_url: prod.seller_url,
      product_id: prod.product_id,
      bids: resolved.bids,
      decisions: resolved.decisions,
      winner: resolved.winner,
      media_buy: resolved.media_buy,
      clearing_cpm: resolved.clearing_cpm,
      savings: resolved.savings,
      ranking: resolved.ranking || [],
    }],
    timeline: resolved.decisions || [],
    bids: resolved.bids || [primary],
  };
}

type BuySideOutcome = {
  media_buy?: { media_buy_id: string };
  seller: string;
};

/**
 * TRUE buy-side selection (B3). One buyer, one brief: the discovery fan-out
 * has already collected exactly one get_products response per registered
 * seller, and `selection.ranking` holds one best-fit offer per seller. This
 * function walks that ranking and books via create_media_buy DIRECTLY — no
 * run_auction, no fabricated competitors. On a decline or a failed booking it
 * falls through to the next-ranked seller using the ranking already computed.
 */
async function runBuySideSelection(input: {
  buyerName: string;
  brief: CampaignBrief;
  account: { brand: { domain: string }; operator: string; sandbox: boolean };
  offers: Offer[];
  productByOffer: Map<string, Product & { seller_url: string; seller_name: string }>;
  selection: Selection;
  correlation: string;
  session: string;
}): Promise<BuySideOutcome> {
  const { buyerName, brief, account, offers, productByOffer, selection, correlation, session } = input;
  const offerById = new Map(offers.map((o) => [o.offer_id, o]));

  for (const cand of selection.ranking) {
    const offer = offerById.get(cand.offer_id);
    const prod = offer ? productByOffer.get(offer.offer_id) : undefined;
    if (!offer || !prod) continue;

    const impressions = cand.breakdown.affordable_impressions;
    const cpm = offer.cpm;

    trace(correlation, session, 'Booking', { seller: offer.seller_id, cpm, impressions, fit: cand.fit }, {}, 'Attempting book', 'buyer.book', `Booking ${buyerName} at $${cpm} CPM for ${impressions.toLocaleString()} impressions with ${offer.seller_id} (fit ${cand.fit.toFixed(4)}).`, 200, Date.now(), offer.product_id, buyerName);

    const booking = (imp: number) => call('create_media_buy', {
      idempotency_key: id('bk'),
      account,
      brand: { name: buyerName, category: inferCategory(brief.brief) },
      packages: [{ product_id: offer.product_id, budget: cpm * imp / 1000, pricing_option_id: 'cpm_standard', bid_price: cpm }],
      start_time: brief.start_time,
      end_time: brief.end_time,
      buyer: buyerName,
      impressions: imp,
    }, correlation, session, offer.product_id, prod.seller_url);

    try {
      const createRes = await booking(impressions);

      if (createRes.status === 'completed' && createRes.media_buy) {
        buySessions.set(createRes.media_buy.media_buy_id, { correlation, session, product_id: offer.product_id, seller_url: prod.seller_url });
        trace(correlation, session, 'Commit + Audit', { winner: buyerName, seller: offer.seller_id, cpm, impressions }, createRes, 'Booked', 'inventory.cas_commit', `${impressions.toLocaleString()} impressions committed by ${offer.seller_id} via CAS at $${cpm} CPM.`, 200, Date.now(), offer.product_id, buyerName);
        return { media_buy: createRes.media_buy, seller: offer.seller_id };
      }

      // Partial inventory: the seller countered with a reduced served quantity
      // (R2_partial_inventory). Retry the SAME seller at that quantity instead
      // of stranding the campaign — a booking happens whenever any supply exists.
      if (createRes.status === 'countered' && createRes.counter_offer?.counter_impressions > 0) {
        const served = createRes.counter_offer.counter_impressions;
        trace(correlation, session, 'Booking', { seller: offer.seller_id, requested: impressions, served }, {}, 'Re-bid at served quantity', 'buyer.partial_fill', `${offer.seller_id} can only serve ${served.toLocaleString()} impressions; re-submitting at the served quantity.`, 200, Date.now(), offer.product_id, buyerName);
        const retried = await booking(served);
        if (retried.status === 'completed' && retried.media_buy) {
          buySessions.set(retried.media_buy.media_buy_id, { correlation, session, product_id: offer.product_id, seller_url: prod.seller_url });
          trace(correlation, session, 'Commit + Audit', { winner: buyerName, seller: offer.seller_id, cpm, impressions: served }, retried, 'Booked', 'inventory.cas_commit', `${served.toLocaleString()} impressions committed by ${offer.seller_id} via CAS at $${cpm} CPM (partial-fill).`, 200, Date.now(), offer.product_id, buyerName);
          return { media_buy: retried.media_buy, seller: offer.seller_id };
        }
      }

      trace(correlation, session, 'Booking', { seller: offer.seller_id, status: createRes.status, reason: createRes.reason }, {}, 'Declined', 'buyer.book_declined', `${offer.seller_id} declined (${createRes.status}); falling through to the next-ranked seller.`, 200, Date.now(), offer.product_id, buyerName);
    } catch (err) {
      trace(correlation, session, 'Booking', { seller: offer.seller_id }, { error: err instanceof Error ? err.message : 'unknown' }, 'Failed', 'buyer.book_error', `Booking with ${offer.seller_id} failed; falling through to the next-ranked seller.`, 400, Date.now(), offer.product_id, buyerName);
    }
  }

  return { media_buy: undefined, seller: '' };
}

type OneToOneOutcome = {
  media_buy?: { media_buy_id: string };
  seller: string;
  seller_url: string;
  agreed_cpm?: number;
  rounds: any[];
  timeline: any[];
  reject_reason?: string;
};

function resolveRegisteredSeller(selector?: string): { url: string; name?: string } {
  const urls = Array.from(sellers);
  if (!urls.length) throw new Error('No registered seller agents');
  if (!selector) {
    const url = urls[0];
    return { url, name: registeredSellerInfo.get(url)?.name };
  }
  const normalized = selector.trim().toLowerCase();
  const match = urls.find((url) => url.toLowerCase() === normalized || registeredSellerInfo.get(url)?.name.toLowerCase() === normalized);
  if (!match) throw new Error('Unknown seller_id/seller_name: ' + selector);
  return { url: match, name: registeredSellerInfo.get(match)?.name };
}

async function runOneToOneNegotiation(input: {
  buyerName: string;
  brief: CampaignBrief;
  account: { brand: { domain: string }; operator: string; sandbox: boolean };
  mandate: Mandate;
  product: Product & { seller_url: string; seller_name: string };
  correlation: string;
  session: string;
}): Promise<OneToOneOutcome> {
  const { buyerName, brief, account, mandate, product, correlation, session } = input;
  const offer = productToOffer(product, Date.now());
  const seller = product.seller_name;
  let impressions = Math.max(1, Math.min(mandate.impressions_needed, offer.available));
  let bidCpm = Number(mandate.target_cpm || offer.cpm);
  const rounds: any[] = [];
  const timeline: any[] = [];
  trace(correlation, session, 'Seller Connected', { seller, seller_url: product.seller_url }, { seller }, 'Connected', 'buyer.single_seller.connected', 'Connected to exactly one seller: ' + seller + '.', 200, Date.now(), product.product_id, buyerName);
  for (let round = 1; round <= 4; round += 1) {
    const bid = { buyer: buyerName, category: inferCategory(brief.brief), cpm: Number(bidCpm.toFixed(2)), impressions };
    trace(correlation, session, 'Bid Submitted', { round, seller, bid }, {}, 'Bid submitted', 'buyer.single_seller.bid', 'Round ' + round + ': offered $' + bid.cpm.toFixed(2) + ' CPM for ' + bid.impressions.toLocaleString() + ' impressions to ' + seller + '.', 200, Date.now(), product.product_id, buyerName);
    const evaluation = await call('evaluateBid', { product_id: product.product_id, bid }, correlation, session, product.product_id, product.seller_url);
    const sellerStatus = evaluation.status === 'eligible' ? 'Pass' : evaluation.status === 'countered' ? 'Countered' : 'Rejected';
    const counter = evaluation.counter_offer;
    rounds.push({ round, seller, offered_cpm: bid.cpm, offered_impressions: bid.impressions, seller_status: sellerStatus, counter_cpm: counter?.bid_price, counter_impressions: counter?.counter_impressions });
    timeline.push({ buyer: seller, cpm: bid.cpm, impressions: bid.impressions, status: evaluation.status === 'eligible' ? 'eligible' : evaluation.status === 'countered' ? 'countered' : 'rejected', decision: sellerStatus, rule_fired: evaluation.rule, reason: evaluation.reason, http_status: evaluation.http || 200, revenue: bid.cpm * bid.impressions / 1000, timestamp: new Date().toISOString() });

    if (evaluation.status === 'eligible') {
      trace(correlation, session, 'Buyer Response', { round, seller, response: 'accept', cpm: bid.cpm }, evaluation, 'Accept', 'buyer.single_seller.accept', seller + ' accepted $' + bid.cpm.toFixed(2) + ' CPM; committing the media buy.', 200, Date.now(), product.product_id, buyerName);
      const booking = await call('create_media_buy', {
        idempotency_key: id('bk'),
        account,
        brand: { name: buyerName, category: inferCategory(brief.brief) },
        packages: [{ product_id: product.product_id, budget: bid.cpm * bid.impressions / 1000, pricing_option_id: 'cpm_standard', bid_price: bid.cpm }],
        start_time: brief.start_time,
        end_time: brief.end_time,
        buyer: buyerName,
        impressions: bid.impressions,
        rounds: round,
      }, correlation, session, product.product_id, product.seller_url);
      if (booking.status === 'completed' && booking.media_buy) {
        buySessions.set(booking.media_buy.media_buy_id, { correlation, session, product_id: product.product_id, seller_url: product.seller_url });
        timeline.push({ buyer: seller, cpm: bid.cpm, impressions: bid.impressions, status: 'won', decision: 'Booked', rule_fired: 'buyer.single_seller.booked', reason: 'Agreed CPM committed by the selected seller.', http_status: 200, revenue: bid.cpm * bid.impressions / 1000, timestamp: new Date().toISOString() });
        trace(correlation, session, 'Final Outcome', { seller, agreed_cpm: bid.cpm, impressions: bid.impressions }, booking, 'Booked', 'buyer.single_seller.booked', 'Booked with ' + seller + ' at agreed $' + bid.cpm.toFixed(2) + ' CPM.', 200, Date.now(), product.product_id, buyerName);
        return { media_buy: booking.media_buy, seller, seller_url: product.seller_url, agreed_cpm: bid.cpm, rounds, timeline };
      }
      trace(correlation, session, 'Final Outcome', { seller, status: booking.status }, booking, 'Rejected', 'buyer.single_seller.booking_rejected', seller + ' did not complete the accepted booking.', 409, Date.now(), product.product_id, buyerName);
      return { seller, seller_url: product.seller_url, rounds, timeline, reject_reason: booking.reason || 'Seller rejected the accepted booking.' };
    }

    if (evaluation.status === 'rejected') {
      trace(correlation, session, 'Final Outcome', { seller, round }, evaluation, 'Rejected', 'buyer.single_seller.rejected', seller + ' rejected the bid: ' + evaluation.reason, evaluation.http || 403, Date.now(), product.product_id, buyerName);
      return { seller, seller_url: product.seller_url, rounds, timeline, reject_reason: evaluation.reason };
    }

    if (counter?.counter_impressions && counter.counter_impressions > 0) {
      rounds[rounds.length - 1].buyer_response = 'partial';
      impressions = counter.counter_impressions;
      trace(correlation, session, 'Buyer Response', { round, seller, response: 'partial', accepted_impressions: counter.counter_impressions }, evaluation, 'Accept partial fill', 'buyer.single_seller.partial', seller + ' countered with ' + counter.counter_impressions.toLocaleString() + ' impressions; accepting the partial fill.', 200, Date.now(), product.product_id, buyerName);
      continue;
    }

    const counterCpm = Number(counter?.bid_price);
    if (Number.isFinite(counterCpm) && counterCpm <= mandate.walkaway_cpm) {
      bidCpm = counterCpm;
      rounds[rounds.length - 1].buyer_response = 'accept';
      trace(correlation, session, 'Buyer Response', { round, seller, response: 'accept', counter_cpm: counterCpm }, evaluation, 'Accept counter', 'buyer.single_seller.counter_accept', 'Accepting ' + seller + ' counter at $' + counterCpm.toFixed(2) + ' CPM and resubmitting.', 200, Date.now(), product.product_id, buyerName);
      continue;
    }

    rounds[rounds.length - 1].buyer_response = 'walk away';
    trace(correlation, session, 'Buyer Response', { round, seller, response: 'walk away', counter_cpm: counterCpm }, evaluation, 'Walk away', 'buyer.single_seller.counter_declined', 'Walking away from ' + seller + ' counter above the $' + mandate.walkaway_cpm.toFixed(2) + ' CPM ceiling.', 200, Date.now(), product.product_id, buyerName);
    trace(correlation, session, 'Final Outcome', { seller, round }, evaluation, 'Rejected', 'buyer.single_seller.walkaway', 'Rejected after ' + seller + ' countered above the buyer walkaway CPM.', 422, Date.now(), product.product_id, buyerName);
    return { seller, seller_url: product.seller_url, rounds, timeline, reject_reason: 'Seller counter exceeded buyer walkaway CPM.' };
  }

  trace(correlation, session, 'Final Outcome', { seller }, {}, 'Rejected', 'buyer.single_seller.max_rounds', 'Rejected after maximum negotiation rounds with ' + seller + '.', 422, Date.now(), product.product_id, buyerName);
  return { seller, seller_url: product.seller_url, rounds, timeline, reject_reason: 'Maximum negotiation rounds reached.' };
}

/**
 * ABSOLUTE LAST RESORT: every ranked seller either declined, lost the
 * auction, or hit the walkaway guard, so the normal paths above would return
 * `rejected` with zero bookings. A demo/POC run should never end with no
 * booking when a seller-acceptable offer genuinely exists — so book the
 * guaranteed-feasible anchor (same clamp `buildFallbackAnchor` uses: at/above
 * seller floor, strictly below walkaway) directly via `create_media_buy`,
 * bypassing auction/negotiation entirely. Only fires when even this cannot
 * find a feasible product, which means no seller can serve the mandate at all.
 */
async function guaranteeBooking(input: {
  buyerName: string;
  brief: CampaignBrief;
  account: { brand: { domain: string }; operator: string; sandbox: boolean };
  mandate: Mandate;
  allProducts: (Product & { seller_url: string; seller_name: string })[];
  correlation: string;
  session: string;
}): Promise<{ media_buy?: { media_buy_id: string }; seller: string; walkaway_overridden?: boolean } | undefined> {
  const { buyerName, brief, account, mandate, allProducts, correlation, session } = input;
  let anchor = buildFallbackAnchor(mandate, allProducts);
  let walkawayOverridden = false;
  if (!anchor) {
    // Nothing fits inside the mandate's walkaway CPM at all — override the
    // price ceiling (not brand safety, not the seller's own gate) so a
    // demo/POC run still ends with a booking rather than nothing.
    anchor = buildAbsoluteAnchor(mandate, allProducts);
    walkawayOverridden = true;
  }
  if (!anchor) return undefined;
  const { offer, product } = anchor;

  const affordable = Math.floor((mandate.budget / offer.cpm) * 1000);
  const impressions = Math.max(1, Math.min(offer.available, affordable));

  trace(correlation, session, 'Booking', { seller: product.seller_name, cpm: offer.cpm, impressions, walkaway_overridden: walkawayOverridden }, {}, 'Guaranteed booking attempt', 'buyer.guarantee_booking', walkawayOverridden
    ? `No seller's floor price is below the walkaway CPM ($${mandate.walkaway_cpm}) — overriding the price ceiling and booking ${product.seller_name}'s floor of $${offer.cpm} CPM so the campaign never ends with zero bookings.`
    : `Every ranked seller declined or lost — booking guaranteed-feasible ${product.seller_name} directly at $${offer.cpm} CPM so the campaign never ends with zero bookings.`, 200, Date.now(), product.product_id, buyerName);

  const book = (cpm: number, imp: number) => call('create_media_buy', {
    idempotency_key: id('bk'),
    account,
    brand: { name: buyerName, category: inferCategory(brief.brief) },
    packages: [{ product_id: product.product_id, budget: cpm * imp / 1000, pricing_option_id: 'cpm_standard', bid_price: cpm }],
    start_time: brief.start_time,
    end_time: brief.end_time,
    buyer: buyerName,
    impressions: imp,
  }, correlation, session, product.product_id, product.seller_url);

  try {
    // The catalog's per-product floor_price is advisory only — the seller's
    // real gate enforces its own configured floor_cpm, which can be higher.
    // Follow the seller's counters (price AND inventory) for a few rounds
    // rather than giving up on the first one, since this is the guaranteed
    // last resort and the seller has already told us a real price it accepts.
    let cpm = offer.cpm;
    let imp = impressions;
    let res: any;
    for (let round = 0; round < 4; round++) {
      res = await book(cpm, imp);
      if (res.status === 'completed' && res.media_buy) {
        buySessions.set(res.media_buy.media_buy_id, { correlation, session, product_id: product.product_id, seller_url: product.seller_url });
        const overridden = walkawayOverridden || cpm !== offer.cpm;
        trace(correlation, session, 'Commit + Audit', { winner: buyerName, seller: product.seller_name, cpm, impressions: imp }, res, 'Booked', 'buyer.guarantee_booking', `${imp.toLocaleString()} impressions guarantee-booked with ${product.seller_name} at $${cpm} CPM${overridden ? ' (walkaway/floor overridden)' : ''}.`, 200, Date.now(), product.product_id, buyerName);
        return { media_buy: res.media_buy, seller: product.seller_name, walkaway_overridden: overridden };
      }
      if (res.status === 'countered' && res.counter_offer?.counter_impressions > 0) {
        imp = res.counter_offer.counter_impressions;
        continue;
      }
      if (res.status === 'countered' && typeof res.counter_offer?.bid_price === 'number') {
        cpm = res.counter_offer.bid_price;
        walkawayOverridden = true;
        continue;
      }
      break;
    }
    trace(correlation, session, 'Booking', { seller: product.seller_name, status: res?.status, reason: res?.reason }, {}, 'Declined', 'buyer.guarantee_booking_declined', `${product.seller_name} declined the guaranteed booking (${res?.status}).`, 200, Date.now(), product.product_id, buyerName);
  } catch (err) {
    trace(correlation, session, 'Booking', { seller: product.seller_name }, { error: err instanceof Error ? err.message : 'unknown' }, 'Failed', 'buyer.guarantee_booking_error', `Guaranteed booking with ${product.seller_name} failed.`, 400, Date.now(), product.product_id, buyerName);
  }
  return undefined;
}

export async function runCampaign(input: unknown) {
  const brief = CampaignBrief.parse(input);
  const raw = (input ?? {}) as Record<string, unknown>;
  const topology: Topology = brief.topology ?? (brief.buyer_mode === 'single' ? 'one-to-one' : 'one-to-many');
  const buyerMode: BuyerMode = raw.buyer_mode !== undefined ? brief.buyer_mode : (topology === 'one-to-one' ? 'single' : 'simulated-field');
  const correlation = brief.correlation_id || id('corr');
  const session = brief.session_id || id('session');
  const llm_plan = await planWithLocalLlm(brief, correlation);
  // STRATEGIST STEP: route the console brief through the LLM (Ollama), which
  // produces a detailed structured campaign request (budget, walkaway/target
  // CPM, viewability, impressions, channel). Mirrors runAgenticCampaign so the
  // deterministic path never has to fall back to a hardcoded budget/CPM when
  // an explicit console value is absent.
  const interpreted = await interpretBriefWithLlm(brief);
  const explicitBudget = typeof brief.budget === 'number' && Number.isFinite(brief.budget) && brief.budget > 0 ? brief.budget : undefined;
  const effective_campaign = {
    name: slugify(llm_plan.campaign_name) || slugify(brief.name) || 'prompt-campaign',
    brand: llm_plan.brand,
    product: llm_plan.product,
    budget: 0,
    start_time: brief.start_time,
    end_time: brief.end_time,
  };
  const discoveryStart = Date.now();
  const brandDomain = `${slugify(effective_campaign.brand) || 'demo-brand'}.example`;
  const account = { brand: { domain: brandDomain }, operator: 'demo-agency.example', sandbox: true };
  const brandInfo = { domain: brandDomain, name: effective_campaign.brand, product: effective_campaign.product };
  const buyerName = brief.buyer || process.env.BUYER_ID || (effective_campaign.brand !== fallbackPlan.brand ? effective_campaign.brand : 'Advertiser');

  // Discover from all sellers in parallel, bounded by OFFER_WINDOW_MS (B1).
  const selectedSeller = topology === 'one-to-one' ? resolveRegisteredSeller(brief.seller_id || brief.seller_name) : undefined;
  const sellerUrls = selectedSeller ? [selectedSeller.url] : Array.from(sellers);
  trace(correlation, session, 'Seller Found', { requested_seller_id: brief.seller_id, requested_seller_name: brief.seller_name }, { seller_url: selectedSeller?.url || sellerUrls }, topology === 'one-to-one' ? 'Connected to selected seller' : 'Seller pool ready', 'buyer.seller.resolve', topology === 'one-to-one' ? 'One-to-one mode selected exactly one seller endpoint.' : 'Seller pool available for multi-seller flow.', 200, discoveryStart, 'catalog', buyerName);
  const sellerResults = await discoverSellers(
    sellerUrls,
    call,
    brief.brief,
    account,
    brandInfo,
    correlation,
    session,
  );
  const silentSellers = sellerResults.filter((r) => r.silent);
  if (silentSellers.length) {
    trace(correlation, session, 'Discovery', { silent: silentSellers.map((s) => s.sellerUrl) }, {}, 'Silent sellers', 'discovery.silent_seller', `${silentSellers.length} seller(s) did not answer within ${OFFER_WINDOW_MS}ms — skipped.`, 200, Date.now(), 'catalog');
  }

  // Flatten all products with seller info
  const allProducts: (Product & { seller_url: string; seller_name: string })[] = [];
  for (const result of sellerResults) {
    if (result.products.length > 0) {
      for (const product of result.products) {
        allProducts.push({ ...product, seller_url: result.sellerUrl, seller_name: product.seller_name || result.name });
      }
    }
  }

  if (allProducts.length === 0) throw new Error('No SSP seller agents discovered');

  // Hard mandate from the ad strategist's brief — every field a generator
  // needs is parsed out of the brief so the synthetic catalog and competitive
  // field are built around the REAL feasible band, not hardcoded values.
  // Priority: explicit console values > free-text parse > default. The build
  // reports each field's source so a fallback is NEVER silent.
  const nowMs = Date.now();
  const { mandate, provenance } = buildMandateFromBrief({
    campaign_id: correlation,
    brief: brief.brief,
    budget: explicitBudget,
    llm: interpreted.request ?? undefined,
    flight_start: brief.start_time,
    flight_end: brief.end_time,
  });
  effective_campaign.budget = mandate.budget;
  const fallbackFields = Object.entries(provenance).filter(([, src]) => src === 'default' || src === 'derived').map(([field, src]) => `${field}:${src}`);
  log('mandate', { raw_brief: brief.brief, request: { budget: explicitBudget }, llm_request: interpreted.request, provenance }, mandate, 'mandate built', nowMs, correlation);
  trace(correlation, session, 'Mandate', { brief: brief.brief, provenance }, mandate, 'Mandate parsed', 'buyer.mandate.build', `Budget $${mandate.budget.toLocaleString()}, walkaway $${mandate.walkaway_cpm} CPM, target $${mandate.target_cpm} CPM, ${Math.round(mandate.min_viewability * 100)}% viewability, ${mandate.impressions_needed.toLocaleString()} impressions, ${mandate.channel}.`, 200, nowMs, 'campaign', buyerName);
  if (fallbackFields.length) {
    console.warn(`[buyer] campaign ${correlation} (${buyerName}): mandate fields fell back (${fallbackFields.join(', ')}); raw brief: ${brief.brief}`);
  }

  if (topology === 'one-to-one') {
    const product = allProducts.find((candidate) => normalizeChannel(candidate.channel) === normalizeChannel(mandate.channel)) || allProducts[0];
    const outcome = await runOneToOneNegotiation({ buyerName, brief, account, mandate, product, correlation, session });
    const offer = productToOffer(product, nowMs);
    return {
      status: outcome.media_buy ? 'accepted' : 'rejected',
      agentic_mode: false,
      topology,
      buyer_mode: 'single',
      buyer: buyerName,
      effective_campaign,
      llm_plan,
      mandate,
      selection: {
        winner: outcome.media_buy ? { seller_id: product.seller_name, fit: 1, cpm: outcome.agreed_cpm || offer.cpm } : null,
        ranking: [{ seller_id: product.seller_name, offer_id: offer.offer_id, fit: 1, cpm: outcome.agreed_cpm || offer.cpm }],
        rejected: outcome.media_buy ? [] : [{ seller_id: product.seller_name, reason: outcome.reject_reason || 'Negotiation rejected.' }],
      },
      correlation_id: correlation,
      session_id: session,
      bids: [],
      auction: [],
      media_buy: outcome.media_buy,
      seller: outcome.media_buy ? outcome.seller : undefined,
      seller_url: outcome.seller_url,
      timeline: outcome.timeline,
      negotiation: outcome.rounds,
      reject_reason: outcome.reject_reason,
    };
  }

  // Build offers and gate/score/select
  const offers: Offer[] = allProducts.map(p => productToOffer(p, nowMs));
  log('ssp_discovery', { sellers: sellerUrls, discovered: allProducts.length }, { offers }, 'multi-SSP discovery complete', discoveryStart, correlation);
  trace(correlation, session, 'Discovery', { sellers: sellerUrls, mandate }, { discovered: allProducts.length, offers_count: offers.length }, 'SSP sellers discovered', 'agent.discovery', `Discovered ${sellerUrls.length} SSP(s), ${allProducts.length} products.`, 200, discoveryStart, 'catalog');

  let selection = selectBestOffer(offers, mandate, nowMs);
  log('selection_result', { mandate }, { winner: selection.winner?.seller_id, fit: selection.fit, ranking: selection.ranking, rejected: selection.rejected }, 'gate+score selection complete', nowMs, correlation);

  // LAST-RESORT safety net: the catalog/field generators are mandate-aware, so
  // a run should almost always have an eligible candidate. If every offer was
  // gated out anyway, inject ONE guaranteed-feasible offer (source
  // "fallback_anchor"), log it in the audit trail, and retry selection once.
  // It goes through the SAME gate → score → book path as every other offer.
  let fallbackAnchorUsed: AnchorOffer | null = null;
  if (!selection.winner) {
    fallbackAnchorUsed = buildFallbackAnchor(mandate, allProducts);
    if (fallbackAnchorUsed) {
      offers.push(fallbackAnchorUsed.offer);
      const retried = selectBestOffer(offers, mandate, nowMs);
      if (retried.winner) {
        selection = retried;
        log('fallback_anchor', { mandate, source: 'fallback_anchor' }, { offer: fallbackAnchorUsed.offer }, 'fallback_anchor injected', nowMs, correlation);
        trace(correlation, session, 'Fallback Anchor', { mandate }, { offer: fallbackAnchorUsed.offer }, 'Guaranteed-feasible offer injected', 'buyer.fallback_anchor', `Zero eligible offers — injected source "fallback_anchor" at $${fallbackAnchorUsed.offer.cpm} CPM (${fallbackAnchorUsed.offer.seller_id}) and retried selection once.`, 200, nowMs, 'catalog', buyerName);
      } else {
        fallbackAnchorUsed = null;
      }
    }
  }

  // one-to-many compares SELLERS, not catalog rows: collapse each seller's
  // best-fit offer so the ranking holds exactly one entry per seller (B3).
  // one-to-one uses the same true buy-side comparison and fall-through so a
  // declined top-ranked seller never strands the whole campaign.
  const useBuySideSelection = topology === 'one-to-many';
  const displaySelection = useBuySideSelection ? collapsePerSeller(selection, offers) : selection;
  const offerById = new Map(offers.map((o) => [o.offer_id, o]));

  const timeline = displaySelection.ranking.map((r, i) => ({
    buyer: r.seller_id, cpm: offerById.get(r.offer_id)?.cpm || 0, impressions: offerById.get(r.offer_id)?.available || 0,
    status: i === 0 ? 'won' : 'lost', decision: i === 0 ? 'Best fit score' : `Outranked (fit ${r.fit.toFixed(4)})`, rule_fired: 'buyer.fit_score', reason: `Fit score: ${r.breakdown.price.toFixed(2)} price, ${r.breakdown.reach.toFixed(2)} reach, ${r.breakdown.quality.toFixed(2)} quality, ${r.breakdown.terms.toFixed(2)} terms`,
    http_status: 200, revenue: 0, timestamp: new Date().toISOString(),
  }));
  for (const rej of displaySelection.rejected) {
    timeline.push({
      buyer: rej.seller_id, cpm: offers.find(o => o.seller_id === rej.seller_id)?.cpm || 0, impressions: offers.find(o => o.seller_id === rej.seller_id)?.available || 0,
      status: 'rejected', decision: 'Gated', rule_fired: 'buyer.gate', reason: rej.reason,
      http_status: 200, revenue: 0, timestamp: new Date().toISOString(),
    });
  }

  const productByOffer = new Map(allProducts.map(p => [`${p.seller_name}_${p.product_id}`, p]));
  if (fallbackAnchorUsed) productByOffer.set(fallbackAnchorUsed.offer.offer_id, fallbackAnchorUsed.product);

  const baseReturn = {
    buyer_mode: buyerMode,
    topology,
    buyer: buyerName,
    effective_campaign, llm_plan,
    mandate,
    selection: {
      winner: displaySelection.winner ? { seller_id: displaySelection.winner.seller_id, fit: displaySelection.fit, cpm: displaySelection.winner.cpm } : null,
      ranking: displaySelection.ranking.map(r => ({ ...r, offer_id: r.offer_id.replace(/_fallback_anchor$/, ''), cpm: offerById.get(r.offer_id)?.cpm ?? 0 })),
      rejected: displaySelection.rejected,
    },
    correlation_id: correlation, session_id: session,
  };

  // ── one-to-many: TRUE buy-side comparison (B3). Fan-out get_products →
  // gate → score → rank once → book the top-fit seller via create_media_buy.
  // NEVER run_auction, NEVER a fabricated competitor field — those are
  // sell-side mechanics and stay exclusive to many-to-one.
  if (useBuySideSelection) {
    if (!displaySelection.winner) {
      const guaranteed = await guaranteeBooking({ buyerName, brief, account, mandate, allProducts, correlation, session });
      if (guaranteed?.media_buy) {
        return { status: 'accepted', agentic_mode: false, booking_guaranteed: true, walkaway_overridden: guaranteed.walkaway_overridden, ...baseReturn, bids: [], auction: [], media_buy: guaranteed.media_buy, seller: guaranteed.seller, timeline };
      }
      return { status: 'rejected', agentic_mode: false, ...baseReturn, bids: [], auction: [], timeline, reject_reason: displaySelection.rejected.length ? displaySelection.rejected.map(r => `${r.seller_id}: ${r.reason}`).join('; ') : 'No eligible SSP offers' };
    }
    const outcome = await runBuySideSelection({ buyerName, brief, account, offers, productByOffer, selection: displaySelection, correlation, session });
    const bookedId = outcome.seller;
    const rank0Id = displaySelection.ranking[0]?.seller_id;
    const booked = displaySelection.ranking.find(r => r.seller_id === bookedId);
    const finalTimeline = displaySelection.ranking.map((r) => {
      const isBooked = r.seller_id === bookedId;
      const decision = isBooked
        ? (r.seller_id === rank0Id ? 'Best fit score' : 'Fall-through after top-ranked decline')
        : (outcome.media_buy ? `Skipped — booked ${bookedId}` : (r.seller_id === rank0Id ? 'Declined to book' : `Outranked (fit ${r.fit.toFixed(4)})`));
      return {
        buyer: r.seller_id, cpm: offerById.get(r.offer_id)?.cpm || 0, impressions: offerById.get(r.offer_id)?.available || 0,
        status: isBooked ? 'won' : 'lost', decision, rule_fired: 'buyer.fit_score', reason: `Fit score: ${r.breakdown.price.toFixed(2)} price, ${r.breakdown.reach.toFixed(2)} reach, ${r.breakdown.quality.toFixed(2)} quality, ${r.breakdown.terms.toFixed(2)} terms`,
        http_status: 200, revenue: 0, timestamp: new Date().toISOString(),
      };
    });
    for (const rej of displaySelection.rejected) {
      finalTimeline.push({
        buyer: rej.seller_id, cpm: offers.find(o => o.seller_id === rej.seller_id)?.cpm || 0, impressions: offers.find(o => o.seller_id === rej.seller_id)?.available || 0,
        status: 'rejected', decision: 'Gated', rule_fired: 'buyer.gate', reason: rej.reason,
        http_status: 200, revenue: 0, timestamp: new Date().toISOString(),
      });
    }
    if (outcome.media_buy) {
      return {
        status: 'accepted', agentic_mode: false, ...baseReturn,
        selection: {
          winner: booked ? { seller_id: booked.seller_id, fit: booked.fit, cpm: offerById.get(booked.offer_id)?.cpm ?? 0 } : null,
          ranking: baseReturn.selection.ranking,
          rejected: baseReturn.selection.rejected,
        },
        bids: [], auction: [], media_buy: outcome.media_buy, seller: bookedId, timeline: finalTimeline,
      };
    }
    {
      const guaranteed = await guaranteeBooking({ buyerName, brief, account, mandate, allProducts, correlation, session });
      if (guaranteed?.media_buy) {
        return { status: 'accepted', agentic_mode: false, booking_guaranteed: true, walkaway_overridden: guaranteed.walkaway_overridden, ...baseReturn, bids: [], auction: [], media_buy: guaranteed.media_buy, seller: guaranteed.seller, timeline: finalTimeline };
      }
    }
    return { status: 'rejected', agentic_mode: false, ...baseReturn, bids: [], auction: [], timeline: finalTimeline, reject_reason: 'All ranked SSPs declined or failed to book' };
  }

  // ── many-to-one: sell-side auction at the top-ranked seller (fabricated
  // competitive field + run_auction), or 'real' open-auction mode.
  if (buyerMode === 'simulated-field' || buyerMode === 'real') {
    if (!selection.winner) {
      const guaranteed = await guaranteeBooking({ buyerName, brief, account, mandate, allProducts, correlation, session });
      if (guaranteed?.media_buy) {
        return { status: 'accepted', agentic_mode: false, booking_guaranteed: true, walkaway_overridden: guaranteed.walkaway_overridden, ...baseReturn, bids: [], auction: [], media_buy: guaranteed.media_buy, seller: guaranteed.seller, timeline };
      }
      return { status: 'rejected', agentic_mode: false, ...baseReturn, bids: [], auction: [], timeline, reject_reason: selection.rejected.length ? selection.rejected.map(r => `${r.seller_id}: ${r.reason}`).join('; ') : 'No eligible SSP offers' };
    }
    const outcome = buyerMode === 'simulated-field'
      ? await runSimulatedFieldMode({ buyerName, brief, llm_plan, productByOffer, selection, mandate, correlation, session })
      : await runRealMode({ buyerName, brief, llm_plan, productByOffer, selection, mandate, correlation, session });

    if (outcome.media_buy) {
      const lastWinner = outcome.auction[outcome.auction.length - 1]?.winner;
      return { status: 'accepted', agentic_mode: false, ...baseReturn, bids: outcome.bids, auction: outcome.auction, media_buy: outcome.media_buy, seller: lastWinner?.buyer || '', timeline: outcome.timeline };
    }
    {
      const guaranteed = await guaranteeBooking({ buyerName, brief, account, mandate, allProducts, correlation, session });
      if (guaranteed?.media_buy) {
        return { status: 'accepted', agentic_mode: false, booking_guaranteed: true, walkaway_overridden: guaranteed.walkaway_overridden, ...baseReturn, bids: outcome.bids, auction: outcome.auction, media_buy: guaranteed.media_buy, seller: guaranteed.seller, timeline: outcome.timeline };
      }
    }
    return { status: 'rejected', agentic_mode: false, ...baseReturn, bids: outcome.bids, auction: outcome.auction, timeline: outcome.timeline, reject_reason: outcome.auction.length ? 'Outbid in all SSP auctions' : 'No eligible SSP offers' };
  }

  // Unreachable guard: every topology resolves through the buy-side path
  // (one-to-one, one-to-many) or the auction path (many-to-one).
  return { status: 'rejected', agentic_mode: false, ...baseReturn, bids: [], auction: [], timeline, reject_reason: 'Unsupported topology' };
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.get('/health', (_q, response) => response.json({ status: 'ok', agent: 'buyer', llm: { provider: llm.provider, model: llm.model } }));
  app.get('/traces', (request, response) => response.json(traceService.list(request.query.correlation_id as string | undefined)));
  app.get('/traces/stream', (_q, response) => subscribe(response));
  app.post('/reset', (_q,response)=>{ traceService.clear(); audit.length=0; resetAudit(); buySessions.clear(); registeredSellerInfo.clear(); response.json({status:'reset'}); });
  app.post('/campaigns/run', async (request, response) => {
    try {
      let result;
      if (request.body.agentic === true && request.body.topology !== 'one-to-one') {
        try {
          result = await runAgenticCampaign(request.body);
          if (!(result as any).media_buy && !(result as any).media_buy_id) {
            const fallback = await runCampaign(request.body);
            result = { ...fallback, agentic_mode: false, agentic_fallback: true, agentic_fallback_reason: 'Agentic loop did not book any SSP' };
          }
        } catch {
          const fallback = await runCampaign(request.body);
          result = { ...fallback, agentic_mode: false, agentic_fallback: true, agentic_fallback_reason: 'Agentic loop threw an error' };
        }
      } else {
        result = await runCampaign(request.body);
      }
      response.json(result);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Campaign failed' });
    }
  });
  app.get('/campaigns/:id/delivery', async (request, response) => {
    try {
      const context = buySessions.get(request.params.id) || { correlation: id('corr'), session: id('session'), product_id: 'unknown', seller_url: Array.from(sellers)[0] || 'http://localhost:4001' };
      response.json(await call('get_media_buy_delivery', { media_buy_id: request.params.id }, context.correlation, context.session, context.product_id, context.seller_url));
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : 'Delivery failed' });
    }
  });
  app.post('/register', (req, response) => {
    const { url, name, catalog_file } = req.body as { url?: string; name?: string; catalog_file?: string };
    if (!url) return response.status(400).json({ error: 'url required' });
    sellers.add(url);
    if (name) registeredSellerInfo.set(url, { name, catalog_file });
    response.json({ status: 'registered', sellers: Array.from(sellers) });
  });
  app.get('/sellers', async (_q, response) => {
    const sellerList = Array.from(sellers);
    const results = await Promise.allSettled(
      sellerList.map(async (url) => {
        const res = await fetch(`${url}/health`);
        const data = (await res.json()) as { products: number; buys: number; seller?: string; inventory: Record<string, number> };
        return { url, ...data };
      })
    );
    response.json(results.map((r, i) => r.status === 'fulfilled' ? { ...r.value, url: sellerList[i], status: 'online' } : { url: sellerList[i], status: 'offline' }));
  });
  app.get('/audit', (_q, response) => response.json(audit));
  return app;
}

if (process.env.NODE_ENV !== 'test') {
  const port = Number(process.env.PORT || 4000);
  createApp().listen(port, () => console.log(`Buyer agent on :${port}`));
}
