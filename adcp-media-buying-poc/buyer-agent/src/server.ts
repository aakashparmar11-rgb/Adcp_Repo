import cors from 'cors';
import express from 'express';
import { CampaignBrief, id } from '@poc/shared';
import type { Audit, Product } from '@poc/shared';

const seller = process.env.SELLER_URL || 'http://localhost:4001';
const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
const ollamaModel = process.env.OLLAMA_MODEL || 'llama3.1';
const audit: Audit[] = [];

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

const log = (
  task: string,
  payload: unknown,
  response: unknown,
  decision: string,
  start: number,
  correlation: string,
) =>
  audit.unshift({
    timestamp: new Date().toISOString(),
    request_id: id('req'),
    correlation_id: correlation,
    agent: 'buyer',
    task,
    payload,
    response,
    decision,
    latency_ms: Date.now() - start,
  });

async function call(task: string, body: unknown, correlation: string) {
  const start = Date.now();
  const response = await fetch(`${seller}/adcp/${task}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlation },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  log(task, body, data, response.ok ? 'success' : 'failure', start, correlation);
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
    const response = await fetch(`${ollamaUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: ollamaModel,
        prompt,
        stream: false,
        format: 'json',
        options: { temperature: 0.1 },
      }),
    });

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
  const correlation = id('corr');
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

  const agent = manifest.adagents?.find(
    (candidate: { protocol: string; capabilities: string[] }) =>
      candidate.protocol === 'adcp' && candidate.capabilities.includes('get_products'),
  );
  if (!agent) throw new Error('No ADCP seller advertising get_products');

  const brandDomain = `${slugify(effective_campaign.brand) || 'demo-brand'}.example`;
  const account = { brand: { domain: brandDomain }, operator: 'demo-agency.example', sandbox: true };
  const brand = { domain: brandDomain, name: effective_campaign.brand, product: effective_campaign.product };
  const discovery = await call('get_products', { buying_mode: 'brief', brief: brief.brief, account, brand }, correlation);
  const ranked_products = (discovery.products as Product[])
    .map((product) => ({ ...product, buyer_score: Number(score(product, brief.brief, llm_plan).toFixed(2)) }))
    .sort((a, b) => b.buyer_score - a.buyer_score);
  const selected = ranked_products[0];
  const option = selected.pricing_options[0];
  let proposed = Number((option.floor_price * 0.88).toFixed(2));
  const timeline = [];
  let result;

  for (let round = 1; round <= 3; round++) {
    const payload = {
      idempotency_key: crypto.randomUUID(),
      account,
      brand,
      start_time: brief.start_time,
      end_time: brief.end_time,
      rounds: round,
      packages: [
        {
          buyer_ref: `${effective_campaign.name}-${round}`,
          product_id: selected.product_id,
          budget: effective_campaign.budget,
          pricing_option_id: option.pricing_option_id,
          bid_price: proposed,
        },
      ],
    };
    result = await call('create_media_buy', payload, correlation);
    timeline.push({ round, bid_price: proposed, response: result });
    if (result.status === 'completed') break;
    proposed = result.counter_offer.bid_price;
  }

  if (result.status !== 'completed') return { status: 'rejected', effective_campaign, llm_plan, ranked_products, timeline, correlation_id: correlation };
  return { status: 'accepted', effective_campaign, llm_plan, media_buy: result.media_buy, selected, ranked_products, timeline, correlation_id: correlation };
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.get('/health', (_q, response) => response.json({ status: 'ok', agent: 'buyer', llm: { url: ollamaUrl, model: ollamaModel } }));
  app.post('/campaigns/run', async (request, response) => {
    try {
      response.json(await runCampaign(request.body));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Campaign failed' });
    }
  });
  app.get('/campaigns/:id/delivery', async (request, response) => {
    try {
      response.json(await call('get_media_buy_delivery', { media_buy_id: request.params.id }, id('corr')));
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : 'Delivery failed' });
    }
  });
  app.get('/audit', (_q, response) => response.json(audit));
  return app;
}

if (process.env.NODE_ENV !== 'test') createApp().listen(process.env.PORT || 4000, () => console.log('Buyer agent on :4000'));
