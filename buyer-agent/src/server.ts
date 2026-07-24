import cors from 'cors';
import express from 'express';
import { CampaignBrief, id } from '@poc/shared';
import type { Audit, BuyerBid, Product } from '@poc/shared';
import { trace as pushTrace, subscribe, traceService } from './traceService.js';
import { loadAudit, saveAudit, resetAudit } from '@poc/shared';

const seller = process.env.SELLER_URL || 'http://localhost:4001';
const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
const ollamaModel = process.env.OLLAMA_MODEL || 'llama3.1';
const audit: Audit[] = loadAudit() as Audit[];
const buySessions = new Map<string, { correlation: string; session: string; product_id: string }>();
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

function hash(value: string) { return [...value].reduce((total, char) => ((total * 31) + char.charCodeAt(0)) >>> 0, 7); }
function mix(seed: number, salt: number) { return (((seed ^ Math.imul(salt + 1, 2654435761)) >>> 0)); }
function inferCategory(text: string) {
  if (/gambl|casino|betting|sportsbook/i.test(text)) return 'Gambling';
  if (/auto|motor|vehicle|car/i.test(text)) return 'Auto';
  if (/telco|mobile|wireless|network/i.test(text)) return 'Telco';
  if (/media|stream|film|show/i.test(text)) return 'Media';
  return 'Apparel';
}

const NAME_PREFIXES = ['Northline', 'Apex', 'Vertex', 'Bright', 'Pulse', 'Quantum', 'Cobalt', 'Silverline', 'Iron', 'Cedar', 'Solace', 'Fernwood'];
const NAME_SUFFIXES = ['Media', 'Motors', 'Networks', 'Ventures', 'Digital', 'Holdings', 'Collective', 'Group', 'Labs', 'Partners'];
const COMPETITOR_CATEGORY_POOL = ['Telco', 'Auto', 'Media', 'Finance', 'Retail', 'Apparel'];

function competitorName(seed: number, salt: number, used: Set<string>) {
  let candidate: string; let attempt = salt;
  do {
    const prefix = NAME_PREFIXES[mix(seed, attempt) % NAME_PREFIXES.length];
    const suffix = NAME_SUFFIXES[mix(seed, attempt + 41) % NAME_SUFFIXES.length];
    candidate = `${prefix} ${suffix}`;
    attempt += 97;
  } while (used.has(candidate));
  used.add(candidate);
  return candidate;
}

function buildPrimaryBid(brief: CampaignBrief, plan: LlmPlan, product: Product, available: number, budget: number): BuyerBid {
  const floor = product.pricing_options[0].floor_price;
  const seed = hash(`${brief.brief}|${plan.brand}|${budget}|${product.product_id}`);
  const primaryName = plan.brand && plan.brand !== fallbackPlan.brand ? plan.brand : /running|shoe|athletic/i.test(brief.brief) ? 'Velocity Running' : `${slugify(brief.name).replace(/-/g, ' ')} media`;
  const impressions = available > 0 ? Math.min(available, Math.max(1_000, Math.round(budget / floor * 1000))) : Math.max(1_000, Math.round(budget / floor * 1000));
  return { buyer: primaryName.replace(/\b\w/g, (char) => char.toUpperCase()), category: inferCategory(`${plan.product} ${brief.brief}`), cpm: Number((floor + ((seed % 70) / 100)).toFixed(2)), impressions, timestamp: new Date().toISOString() };
}

// Deterministic offline fallback used only when the LLM is unavailable/disabled: seeded from the
// brief/budget/product so a given prompt is reproducible, but no brand, price, or category is
// fixed in source. One slot always lands in the seller's blocked category (brand-safety demo) and
// one is always priced well below floor (walk-away demo), so the negotiation rules stay demonstrable
// even without a running LLM.
function buildProceduralCompetitors(brief: CampaignBrief, product: Product, available: number, budget: number, usedNames: Set<string>): BuyerBid[] {
  const floor = product.pricing_options[0].floor_price;
  const seed = hash(`${brief.brief}|${budget}|${product.product_id}`);
  const blockedSlot: BuyerBid = { buyer: competitorName(seed, 1, usedNames), category: 'Gambling', cpm: Number((floor * (1.05 + (mix(seed, 2) % 30) / 100)).toFixed(2)), impressions: Math.max(1_000, Math.round(available * (0.08 + (mix(seed, 3) % 15) / 100))), timestamp: new Date(Date.now() + 5).toISOString() };
  const underbidderSlot: BuyerBid = { buyer: competitorName(seed, 4, usedNames), category: COMPETITOR_CATEGORY_POOL[mix(seed, 5) % COMPETITOR_CATEGORY_POOL.length], cpm: Number((floor * 0.5).toFixed(2)), impressions: Math.max(1_000, Math.round(available * (0.25 + (mix(seed, 6) % 20) / 100))), timestamp: new Date(Date.now() + 10).toISOString() };
  const competitorCount = 2 + (mix(seed, 7) % 2);
  const generic = Array.from({ length: competitorCount }, (_, index) => {
    const salt = 10 + index * 8;
    const share = 0.15 + (mix(seed, salt) % 35) / 100;
    const multiplier = 0.9 + (mix(seed, salt + 1) % 90) / 100;
    return {
      buyer: competitorName(seed, salt + 2, usedNames),
      category: COMPETITOR_CATEGORY_POOL[mix(seed, salt + 3) % COMPETITOR_CATEGORY_POOL.length],
      cpm: Number((floor * multiplier).toFixed(2)),
      impressions: Math.max(1_000, Math.min(Math.round(available * share), Math.round((budget / floor * 1000) * (0.35 + share)))),
      timestamp: new Date(Date.now() + 15 + index * 5).toISOString(),
    };
  });
  return [blockedSlot, underbidderSlot, ...generic];
}

function ensureUniqueName(name: string, used: Set<string>) {
  const base = name.trim() || 'Unnamed Bidder';
  let candidate = base;
  let attempt = 2;
  while (used.has(candidate)) { candidate = `${base} ${attempt}`; attempt += 1; }
  used.add(candidate);
  return candidate;
}

type LlmCompetitor = { buyer: string; category: string; cpm: number; impressions: number };

// Asks the local LLM to imagine the live competitive landscape for this exact product/brief, so the
// competing bidders reflect real prompt content instead of a fixed or purely seeded set. The seller's
// negotiation rules (floor CPM, brand safety, budget flexibility) still authoritatively decide the
// outcome server-side — the LLM only proposes who else might be bidding, never who wins.
async function generateCompetitorsWithLlm(brief: CampaignBrief, product: Product, budget: number, available: number, correlation: string): Promise<LlmCompetitor[] | undefined> {
  const start = Date.now();
  const floor = product.pricing_options[0].floor_price;
  const prompt = `Generate 2-4 competing advertisers for a programmatic ad auction.
Product: ${product.name} (${product.channel})
Floor CPM: $${floor}, Available: ${available} impressions
Brief: ${brief.brief}
Budget: $${budget}

Return ONLY a valid JSON array. Each object must have exactly these keys: "buyer" (string company name), "category" (one of: Apparel, Auto, Telco, Media, Finance, Retail, Gambling), "cpm" (number), "impressions" (number).
Do NOT include any text before or after the JSON array.
Do NOT use markdown fences.
Example: [{"buyer":"Nike","category":"Apparel","cpm":35,"impressions":120000}]`;

  if (process.env.OLLAMA_ENABLED === 'false') return undefined;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45_000);
      let response: Response;
      try {
        response = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: ollamaModel, prompt, stream: false, format: 'json', options: { temperature: 0.8 } }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) throw new Error(`Ollama returned ${response.status}`);

      const data = (await response.json()) as { response?: string };
      const parsed = extractJson(data.response || '[]');
      const rawList = Array.isArray(parsed) ? parsed
        : Array.isArray((parsed as { competitors?: unknown })?.competitors) ? (parsed as { competitors: unknown[] }).competitors
        : Array.isArray((parsed as { advertisers?: unknown })?.advertisers) ? (parsed as { advertisers: unknown[] }).advertisers
        : Array.isArray((parsed as { bidders?: unknown })?.bidders) ? (parsed as { bidders: unknown[] }).bidders
        : [parsed];
      const list = rawList.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item));
      const competitors: LlmCompetitor[] = list
        .map((entry) => {
          const item = entry as Partial<LlmCompetitor>;
          return {
            buyer: String(item.buyer || '').trim(),
            category: String(item.category || '').trim() || 'Apparel',
            cpm: Number(item.cpm),
            impressions: Math.round(Number(item.impressions)),
          };
        })
        .filter((entry) => entry.buyer && Number.isFinite(entry.cpm) && entry.cpm > 0 && Number.isFinite(entry.impressions) && entry.impressions > 0)
        .slice(0, 5);
      if (competitors.length >= 1) {
        log('local_llm_competitors', { model: ollamaModel, prompt, attempt }, competitors, 'llm competitors generated', start, correlation);
        return competitors;
      }
    } catch (error) {
      log('local_llm_competitors', { model: ollamaModel, prompt, attempt }, { error: error instanceof Error ? error.message : String(error) }, 'llm attempt failed', start, correlation);
    }
  }
  log('local_llm_competitors', { model: ollamaModel, prompt }, {}, 'llm unavailable; procedural fallback used', start, correlation);
  return undefined;
}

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

async function call(task: string, body: unknown, correlation: string, session: string, product: string) {
  const start = Date.now();
  const response = await fetch(`${seller}/adcp/${task}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlation, 'x-session-id': session },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  log(task, body, data, response.ok ? 'success' : 'failure', start, correlation);
  trace(correlation, session, task === 'get_products' ? 'get_products' : task === 'run_auction' ? 'Bid Submission' : task === 'get_media_buy_delivery' ? 'Delivery' : 'Commit + Audit', body, data, response.ok ? 'Success' : 'Failure', `adcp.${task}`, response.ok ? 'ADCP response received.' : (data.error || 'ADCP request failed.'), response.status, start, product);
  if (!response.ok) throw new Error(data.error || task);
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

function extractBudgetFromBrief(brief: string, fallback: number) {
  const match = brief.match(/(?:\$|usd\s*)\s?([\d,.]+)\s?(k|m|lakh|lakhs)?/i);
  if (!match) return fallback;

  const base = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(base) || base <= 0) return fallback;

  const suffix = match[2]?.toLowerCase();
  if (suffix === 'k') return base * 1000;
  if (suffix === 'm') return base * 1000000;
  if (suffix === 'lakh' || suffix === 'lakhs') return base * 100000;
  return base;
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
Budget: ${brief.budget}
Start: ${brief.start_time}
End: ${brief.end_time}`;

  if (process.env.OLLAMA_ENABLED === 'false') {
    const plan = { ...fallbackPlan, keywords: brief.brief.toLowerCase().split(/\W+/).filter(Boolean).slice(0, 12) };
    log('local_llm_plan', { model: ollamaModel, prompt }, plan, 'llm disabled; fallback used', start, correlation);
    return plan;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45_000);
    let response: Response;
    try {
      response = await fetch(`${ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: ollamaModel,
          prompt,
          stream: false,
          format: 'json',
          options: { temperature: 0.1 },
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) throw new Error(`Ollama returned ${response.status}`);

    const data = (await response.json()) as { response?: string };
    const parsed = extractJson(data.response || '{}') as Partial<LlmPlan>;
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
    log('local_llm_plan', { model: ollamaModel, prompt }, plan, 'llm plan generated', start, correlation);
    return plan;
  } catch (error) {
    const plan = { ...fallbackPlan, selection_reason: error instanceof Error ? error.message : fallbackPlan.selection_reason };
    log('local_llm_plan', { model: ollamaModel, prompt }, plan, 'llm unavailable; fallback used', start, correlation);
    return plan;
  }
}

const score = (product: Product, brief: string, plan: LlmPlan) => {
  const text = `${brief} ${plan.brand} ${plan.product} ${plan.audience} ${plan.channel} ${plan.format} ${plan.objective} ${plan.keywords.join(' ')}`.toLowerCase();
  const searchableProduct = `${product.name} ${product.description} ${product.channel} ${product.audience} ${product.geo} ${product.format_ids.join(' ')}`.toLowerCase();
  let relevance = 0;

  for (const keyword of plan.keywords) {
    if (keyword && searchableProduct.includes(keyword.toLowerCase())) relevance += 12;
  }
  if (/sports|running|athletic|fitness/.test(text) && searchableProduct.includes('sports')) relevance += 30;
  if (/ctv|video|completion/.test(text) && /(ctv|ott|video)/.test(searchableProduct)) relevance += 25;
  if (/news/.test(text) && searchableProduct.includes('news')) relevance += 20;
  if (/finance|investor/.test(text) && searchableProduct.includes('finance')) relevance += 20;
  if (/audio|commut/.test(text) && searchableProduct.includes('audio')) relevance += 20;
  if (/dooh|retail|shopper/.test(text) && searchableProduct.includes('dooh')) relevance += 20;

  return product.forecast.viewability * 40 + product.forecast.ctr * 1000 + product.forecast.reach / 100000 + relevance;
};

export async function runCampaign(input: unknown) {
  const brief = CampaignBrief.parse(input);
  const auction_mode = (typeof (input as { auction_mode?: unknown }).auction_mode === 'string' && (input as { auction_mode: string }).auction_mode === 'single') ? 'single' : 'multi';
  const correlation = id('corr');
  const session = id('session');
  const llm_plan = await planWithLocalLlm(brief, correlation);
  const effective_campaign = {
    name: slugify(llm_plan.campaign_name) || slugify(brief.name) || 'prompt-campaign',
    brand: llm_plan.brand,
    product: llm_plan.product,
    budget: extractBudgetFromBrief(brief.brief, brief.budget),
    start_time: brief.start_time,
    end_time: brief.end_time,
  };
  const discoveryStart = Date.now();
  const manifestResponse = await fetch(`${seller}/.well-known/adagents.json`);
  const manifest = await manifestResponse.json();
  log(
    'read_adagents',
    {},
    manifest,
    manifestResponse.ok ? 'seller discovered' : 'discovery failed',
    discoveryStart,
    correlation,
  );
  trace(correlation, session, 'Discovery', {}, manifest, manifestResponse.ok ? 'Seller discovered' : 'Discovery failed', 'agent.discovery', 'Located the ADCP seller manifest.', manifestResponse.status, discoveryStart, 'catalog');

  const agent = manifest.adagents?.find(
    (candidate: { protocol: string; capabilities: string[] }) =>
      candidate.protocol === 'adcp' && candidate.capabilities.includes('get_products'),
  );
  if (!agent) throw new Error('No ADCP seller advertising get_products');

  const brandDomain = `${slugify(effective_campaign.brand) || 'demo-brand'}.example`;
  const account = { brand: { domain: brandDomain }, operator: 'demo-agency.example', sandbox: true };
  const brand = { domain: brandDomain, name: effective_campaign.brand, product: effective_campaign.product };
  const discovery = await call('get_products', { buying_mode: 'brief', brief: brief.brief, account, brand }, correlation, session, 'catalog');
  const ranked_products = (discovery.products as Product[])
    .map((product) => ({ ...product, buyer_score: Number(score(product, brief.brief, llm_plan).toFixed(2)) }))
    .sort((a, b) => b.buyer_score - a.buyer_score);
  const selected = ranked_products[0];
  trace(correlation, session, 'Product Match', { ranked_products }, { selected: selected.product_id }, 'Matched', 'buyer.product_ranking', `${selected.product_id} is the best brief match (score ${selected.buyer_score}).`, 200, Date.now(), selected.product_id);
  const inventoryStart = Date.now();
  const healthResponse = await fetch(`${seller}/health`); const health = await healthResponse.json() as { inventory: Record<string, number> };
  const available = health.inventory[selected.product_id] ?? selected.forecast.reach;
  trace(correlation, session, 'Inventory Validation', {}, health, 'Inventory snapshot received', 'inventory.current_availability', `Bids will be calculated from the live ${selected.product_id} availability snapshot (${available.toLocaleString()} impressions).`, healthResponse.status, inventoryStart, selected.product_id);
  const budget = extractBudgetFromBrief(brief.brief, brief.budget);
  const primary = buildPrimaryBid(brief, llm_plan, selected, available, budget);
  let bids: BuyerBid[] = [primary];
  let bidSource: 'llm' | 'procedural' | 'none' = 'none';
  if (auction_mode === 'multi') {
    const usedNames = new Set<string>([primary.buyer]);
    const llmCompetitors = await generateCompetitorsWithLlm(brief, selected, budget, available, correlation);
    if (llmCompetitors && llmCompetitors.length > 0) {
      bidSource = 'llm';
      const llmBids = llmCompetitors.map((competitor, index) => ({
        buyer: ensureUniqueName(competitor.buyer, usedNames),
        category: competitor.category,
        cpm: Number(competitor.cpm.toFixed(2)),
        impressions: Math.max(1_000, Math.min(competitor.impressions, available)),
        timestamp: new Date(Date.now() + 5 + index * 5).toISOString(),
      }));
      const targetCount = 4;
      const proceduralNeeded = Math.max(0, targetCount - llmBids.length);
      const proceduralBids = proceduralNeeded > 0
        ? buildProceduralCompetitors(brief, selected, available, budget, usedNames).slice(0, proceduralNeeded)
        : [];
      bids = [primary, ...llmBids, ...proceduralBids];
    } else {
      bidSource = 'procedural';
      bids = [primary, ...buildProceduralCompetitors(brief, selected, available, budget, usedNames)];
    }
  }
  trace(correlation, session, 'Bid Submission', { auction_mode, bid_source: bidSource, bids }, {}, 'Bids calculated', bidSource === 'llm' ? 'buyer.llm_competitor_generation' : 'buyer.dynamic_bid_generation', bidSource === 'llm' ? `Ollama (${ollamaModel}) generated the competing bid landscape for this brief/product; the seller's rules decide the outcome.` : 'CPM and impression requests were derived from the submitted brief, budget, product floor, and current availability (procedural fallback — LLM unavailable or disabled).', 200, Date.now(), selected.product_id, effective_campaign.brand);
  const result = await call('run_auction', { bids, product_id: selected.product_id }, correlation, session, selected.product_id);
  const timeline = result.decisions || [];
  if (result.status !== 'completed') return { status: 'rejected', effective_campaign, llm_plan, ranked_products, timeline, correlation_id: correlation, session_id:session };
  buySessions.set(result.media_buy.media_buy_id, { correlation, session, product_id: selected.product_id });
  return { status: 'accepted', auction_mode, bids, effective_campaign, llm_plan, media_buy: result.media_buy, selected, ranked_products, timeline, winner:result.winner, correlation_id: correlation, session_id:session };
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.get('/health', (_q, response) => response.json({ status: 'ok', agent: 'buyer', llm: { url: ollamaUrl, model: ollamaModel } }));
  app.get('/traces', (request, response) => response.json(traceService.list(request.query.correlation_id as string | undefined)));
  app.get('/traces/stream', (_q, response) => subscribe(response));
  app.post('/reset', (_q,response)=>{ traceService.clear(); audit.length=0; resetAudit(); buySessions.clear(); response.json({status:'reset'}); });
  app.post('/campaigns/run', async (request, response) => {
    try {
      response.json(await runCampaign(request.body));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Campaign failed' });
    }
  });
  app.get('/campaigns/:id/delivery', async (request, response) => {
    try {
      const context = buySessions.get(request.params.id) || { correlation: id('corr'), session: id('session'), product_id: 'unknown' };
      response.json(await call('get_media_buy_delivery', { media_buy_id: request.params.id }, context.correlation, context.session, context.product_id));
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : 'Delivery failed' });
    }
  });
  app.get('/audit', (_q, response) => response.json(audit));
  return app;
}

if (process.env.NODE_ENV !== 'test') createApp().listen(process.env.PORT || 4000, () => console.log('Buyer agent on :4000'));
