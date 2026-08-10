import { CampaignBrief, id, type Product, loadAudit, saveAudit } from '@poc/shared';
import { trace } from './traceService.js';
import type { Mandate, Offer } from './types.js';
import { gateOffer } from './gate.js';
import { scoreOffer } from './scoring.js';
import { createLlmClient } from '@poc/shared';
import { buildMandateFromBrief } from './mandate.js';

const llm = createLlmClient();

type ToolResult = { success: boolean; data: unknown; error?: string };

/** Detailed, structured request the LLM strategist produces from the brief. */
export type LlmBriefRequest = {
  budget?: number | null;
  walkaway_cpm?: number | null;
  target_cpm?: number | null;
  min_viewability?: number | null;
  impressions_needed?: number | null;
  channel?: string;
  audience?: string;
  objective?: string;
  geo?: string | string[];
  format?: string;
  notes?: string;
};

function extractJson(text: string) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] || text.match(/\{[\s\S]*\}/)?.[0] || text;
  return JSON.parse(candidate);
}

function toPos(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value.replace(/[$,]/g, '')) : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toFraction(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value.replace('%', '')) : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const normalized = n > 1 ? n / 100 : n;
  return Math.max(0, Math.min(1, normalized));
}

/**
 * THE STRATEGIST STEP: route the raw console brief through the LLM (Ollama),
 * which returns a DETAILED structured campaign request. Nothing is defaulted
 * here — fields the brief does not state are left null and resolved lower down
 * (brief regex, then last-resort defaults). Falls back to a pure regex parse
 * when the LLM is disabled or unavailable.
 */
export async function interpretBriefWithLlm(brief: {
  name: string;
  brief: string;
  start_time: string;
  end_time: string;
}): Promise<{ request: LlmBriefRequest | null; source: 'llm' | 'fallback' }> {
  if (process.env.OLLAMA_ENABLED === 'false') return { request: null, source: 'fallback' };

  const prompt = `You are the ad strategist for an AI media buying platform (ADCP). Convert the advertiser's console brief into a detailed, structured campaign request.

Return JSON ONLY with these exact fields:
budget, walkaway_cpm, target_cpm, min_viewability, impressions_needed, channel, audience, objective, geo, format, notes

- budget: total campaign spend in USD (number)
- walkaway_cpm: the maximum CPM the advertiser will pay (number) — often stated as "X CPM"
- target_cpm: the CPM the advertiser is aiming for (number)
- min_viewability: minimum acceptable viewability as a 0-1 fraction (number)
- impressions_needed: target number of impressions (number)
- channel: one of ctv, display, audio, native, dooh, mobile
- audience, objective, geo, format: describe exactly what the brief states
- notes: 1-2 sentences summarizing what the advertiser wants and your reasoning

Rules:
- Use ONLY values stated in or directly inferable from the brief. Do NOT invent numbers or defaults.
- Set a field to null when the brief does not state it. Never output a fixed fallback number.
- Keep dollar amounts and CPMs exactly as written.

Console brief:
Name: ${brief.name}
Brief: ${brief.brief}
Flight: ${brief.start_time} to ${brief.end_time}`;

  try {
    const text = await llm.generate(prompt, 'json');
    const parsed = extractJson(text || '{}') as Partial<LlmBriefRequest>;
    const request: LlmBriefRequest = {
      budget: toPos(parsed.budget),
      walkaway_cpm: toPos(parsed.walkaway_cpm),
      target_cpm: toPos(parsed.target_cpm),
      min_viewability: toFraction(parsed.min_viewability),
      impressions_needed: toPos(parsed.impressions_needed),
      channel: typeof parsed.channel === 'string' && parsed.channel.trim() ? parsed.channel.trim().toLowerCase() : undefined,
      audience: typeof parsed.audience === 'string' && parsed.audience.trim() ? parsed.audience.trim() : undefined,
      objective: typeof parsed.objective === 'string' && parsed.objective.trim() ? parsed.objective.trim() : undefined,
      geo: parsed.geo,
      format: typeof parsed.format === 'string' && parsed.format.trim() ? parsed.format.trim() : undefined,
      notes: typeof parsed.notes === 'string' && parsed.notes.trim() ? parsed.notes.trim() : undefined,
    };
    const hasNumbers = request.budget !== null || request.walkaway_cpm !== null || request.target_cpm !== null
      || request.min_viewability !== null || request.impressions_needed !== null;
    if (!hasNumbers && !request.channel) return { request: null, source: 'fallback' };
    return { request, source: 'llm' };
  } catch (error) {
    console.warn(`[buyer] LLM brief interpretation unavailable; using deterministic parse: ${error instanceof Error ? error.message : error}`);
    return { request: null, source: 'fallback' };
  }
}

function slugify(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

const SSP_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'discover_ssp_sellers',
      description: 'Discover all SSP seller agents and their available inventory. Call this first. Each SSP returns its product offers with CPM, available impressions, viewability, and delivery terms.',
      parameters: {
        type: 'object',
        properties: {
          brief: { type: 'string', description: 'The campaign brief text to filter relevant products' },
        },
        required: ['brief'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gate_offer',
      description: 'Gate an SSP offer against the campaign mandate hard constraints (walkaway CPM, minimum viewability, channel — parsed from the campaign brief and shown in the mandate). Returns ok:true if the offer passes all hard gates, or the rejection reason if it fails any.',
      parameters: {
        type: 'object',
        properties: {
          seller_id: { type: 'string', description: 'The SSP name (seller_id from discovery)' },
          offer_id: { type: 'string', description: 'The offer_id from discovery' },
          cpm: { type: 'number', description: 'CPM from the offer' },
          available: { type: 'number', description: 'Available impressions' },
          viewability: { type: 'number', description: 'Viewability rate (0-1)' },
          guaranteed: { type: 'boolean', description: 'Whether the offer is guaranteed' },
          channel: { type: 'string', description: 'Channel from the offer' },
        },
        required: ['seller_id', 'offer_id', 'cpm', 'available', 'viewability', 'guaranteed', 'channel'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'score_fit',
      description: 'Score a gated SSP offer against the campaign mandate using weighted fit criteria: price (40%), reach sufficiency (25%), viewability quality (20%), and delivery terms (15%). Returns a fit score from 0-1 with breakdown.',
      parameters: {
        type: 'object',
        properties: {
          seller_id: { type: 'string', description: 'The SSP name' },
          offer_id: { type: 'string', description: 'The offer ID' },
          cpm: { type: 'number', description: 'Offer CPM' },
          available: { type: 'number', description: 'Available impressions' },
          viewability: { type: 'number', description: 'Viewability rate (0-1)' },
          guaranteed: { type: 'boolean', description: 'Whether guaranteed' },
        },
        required: ['seller_id', 'offer_id', 'cpm', 'available', 'viewability', 'guaranteed'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_media_buy',
      description: 'Book a media buy with the winning SSP for a specific product at the agreed CPM and impressions. The SSP validates against floor price and availability before confirming.',
      parameters: {
        type: 'object',
        properties: {
          seller_url: { type: 'string', description: "The SSP's base URL from discovery" },
          product_id: { type: 'string', description: 'The product ID from discovery' },
          buyer_name: { type: 'string', description: 'Advertiser name' },
          cpm: { type: 'number', description: 'Agreed CPM in USD' },
          impressions: { type: 'number', description: 'Number of impressions to book' },
        },
        required: ['seller_url', 'product_id', 'buyer_name', 'cpm', 'impressions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_delivery',
      description: 'Check delivery metrics for a booked media buy. Returns spend, impressions, CTR, viewability, completion rate, and daily pacing data.',
      parameters: {
        type: 'object',
        properties: {
          seller_url: { type: 'string', description: "The SSP's base URL" },
          media_buy_id: { type: 'string', description: 'The media buy ID returned from booking' },
        },
        required: ['seller_url', 'media_buy_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finalize_campaign',
      description: 'Call this when you have completed the campaign. Provide a summary of what was decided: which SSPs were discovered, which were gated/rejected and why, the fit scores of survivors, which SSP was selected and booked, and the delivery metrics.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Full summary of the campaign execution' },
          status: { type: 'string', enum: ['accepted', 'rejected', 'partial'], description: 'Final campaign status' },
          winner_seller: { type: 'string', description: 'Name of the winning SSP' },
          product_id: { type: 'string', description: 'Product ID that was booked' },
          cpm: { type: 'number', description: 'Final CPM paid' },
          impressions: { type: 'number', description: 'Impressions booked' },
          total_cost: { type: 'number', description: 'Total cost' },
          media_buy_id: { type: 'string', description: 'Media buy ID if booked' },
          gate_results: { type: 'string', description: 'Which SSPs passed/failed gating and why' },
          score_results: { type: 'string', description: 'Fit scores for all gated SSPs' },
          delivery_metrics: { type: 'string', description: 'Delivery metrics summary if available' },
        },
        required: ['summary', 'status'],
      },
    },
  },
];

const SYSTEM_PROMPT = `You are an expert AI media buying agent operating in a programmatic advertising marketplace.

The roles are:
- Ad Strategist (human): types the campaign brief into the DSP
- DSP (you): hosts the buyer agent that executes the brief
- SSPs: supply-side platforms that represent publisher inventory

Your goal is to:
1. Discover available SSP seller agents and their inventory
2. Gate each SSP offer against hard campaign constraints (walkaway CPM, min viewability, channel)
3. Score the surviving offers on fit: price (40%), reach (25%), quality (20%), terms (15%)
4. Select and book the best-fitting SSP
5. Monitor delivery

Guidelines:
- Always start by calling discover_ssp_sellers to see which SSPs are available
- Gate each offer against the hard mandate first — reject any that exceeds walkaway CPM or fails min viewability
- Score only the survivors using score_fit
- Compare fit scores and book the highest-scoring SSP
- Once booked, check delivery to confirm everything is running
- Call finalize_campaign when done with a complete summary`;

let cachedMandate: Mandate | null = null;
let cachedOffers: { offer: Offer; seller_url: string }[] = [];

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

async function discoverSspSellers(sellerUrls: string[], briefText: string): Promise<ToolResult> {
  const brandDomain = `${slugify(briefText.slice(0, 20)) || 'demo-brand'}.example`;
  const account = { brand: { domain: brandDomain }, operator: 'demo-agency.example', sandbox: true };
  const brand = { domain: brandDomain, name: 'Advertiser', product: 'Sports CTV' };

  const results = await Promise.allSettled(
    sellerUrls.map(async (url) => {
      const manifestRes = await fetch(`${url}/.well-known/adagents.json`);
      const manifest = await manifestRes.json();
      const agent = manifest.adagents?.find(
        (c: { protocol: string; capabilities: string[] }) => c.protocol === 'adcp' && c.capabilities.includes('get_products'),
      );
      if (!agent) return { url, products: [], name: manifest.adagents?.[0]?.name || url };
      const res = await fetch(`${url}/adcp/get_products`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ buying_mode: 'brief', brief: briefText, account, brand }),
      });
      const data = await res.json();
      return { url, products: (data.products as Product[]) || [], name: manifest.adagents?.[0]?.name || url };
    }),
  );

  const sspList = results
    .filter((r): r is PromiseFulfilledResult<{ url: string; products: Product[]; name: string }> => r.status === 'fulfilled')
    .map((r) => r.value);

  cachedOffers = [];
  for (const ssp of sspList) {
    for (const p of ssp.products) {
      const sellerId = p.seller_name || ssp.name;
      const offer: Offer = {
        offer_id: `${sellerId}_${p.product_id}`,
        seller_id: sellerId,
        product_id: p.product_id,
        channel: normalizeChannel(p.channel),
        cpm: p.pricing_options[0]?.price ?? 0,
        available: p.forecast?.reach ?? 0,
        viewability: p.forecast?.viewability ?? 0,
        guaranteed: p.delivery_type === 'guaranteed',
        pricing_version: 1,
        expires_at: new Date(Date.now() + 60000).toISOString(),
        received_at: Date.now(),
      };
      cachedOffers.push({ offer, seller_url: ssp.url });
    }
  }

  return {
    success: true,
    data: {
      mandate: cachedMandate,
      ssps: cachedOffers.map((c) => ({
        seller_url: c.seller_url,
        seller_id: c.offer.seller_id,
        product_id: c.offer.product_id,
        channel: c.offer.channel,
        cpm: c.offer.cpm,
        available: c.offer.available,
        viewability: c.offer.viewability,
        guaranteed: c.offer.guaranteed,
        offer_id: c.offer.offer_id,
      })),
    },
  };
}

async function gateSspOffer(sellerId: string, offerId: string, cpm: number, available: number, viewability: number, guaranteed: boolean, channel: string): Promise<ToolResult> {
  const offer: Offer = { offer_id: offerId, seller_id: sellerId, product_id: '', channel, cpm, available, viewability, guaranteed, pricing_version: 1, expires_at: new Date(Date.now() + 60000).toISOString(), received_at: Date.now() };
  const mandate = cachedMandate;
  if (!mandate) return { success: false, data: null, error: 'No mandate cached. Call discover_ssp_sellers first.' };
  const result = gateOffer(offer, mandate, Date.now());
  return { success: result.ok, data: result.ok ? { ok: true } : { ok: false, reason: result.reason } };
}

async function scoreSspFit(sellerId: string, offerId: string, cpm: number, available: number, viewability: number, guaranteed: boolean): Promise<ToolResult> {
  const offer: Offer = { offer_id: offerId, seller_id: sellerId, product_id: '', channel: 'ctv', cpm, available, viewability, guaranteed, pricing_version: 1, expires_at: new Date(Date.now() + 60000).toISOString(), received_at: Date.now() };
  const mandate = cachedMandate;
  if (!mandate) return { success: false, data: null, error: 'No mandate cached. Call discover_ssp_sellers first.' };
  const breakdown = scoreOffer(offer, mandate);
  return { success: true, data: { seller_id: sellerId, offer_id: offerId, ...breakdown } };
}

async function bookMediaBuy(sellerUrl: string, productId: string, buyerName: string, cpm: number, impressions: number): Promise<ToolResult> {
  const body = {
    idempotency_key: id('bk'),
    account: { brand: { domain: 'advertiser.example' }, operator: 'advertiser.example' },
    brand: { name: buyerName, category: 'Apparel' },
    packages: [{ product_id: productId, budget: cpm * impressions / 1000, pricing_option_id: 'cpm_standard', bid_price: cpm }],
    start_time: new Date().toISOString(),
    end_time: new Date(Date.now() + 7 * 86400000).toISOString(),
    buyer: buyerName,
    impressions,
  };
  const res = await fetch(`${sellerUrl}/adcp/create_media_buy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) return { success: false, data: null, error: data.error || 'Booking failed' };
  return { success: true, data };
}

async function checkDelivery(sellerUrl: string, mediaBuyId: string): Promise<ToolResult> {
  const res = await fetch(`${sellerUrl}/adcp/get_media_buy_delivery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ media_buy_id: mediaBuyId }),
  });
  const data = await res.json();
  if (!res.ok) return { success: false, data: null, error: data.error || 'Delivery check failed' };
  return { success: true, data };
}

async function executeTool(name: string, args: Record<string, unknown>, sellerUrls: string[]): Promise<ToolResult> {
  switch (name) {
    case 'discover_ssp_sellers':
      return discoverSspSellers(sellerUrls, String(args.brief || ''));
    case 'gate_offer':
      return gateSspOffer(
        String(args.seller_id), String(args.offer_id),
        Number(args.cpm), Number(args.available),
        Number(args.viewability), Boolean(args.guaranteed),
        String(args.channel),
      );
    case 'score_fit':
      return scoreSspFit(
        String(args.seller_id), String(args.offer_id),
        Number(args.cpm), Number(args.available),
        Number(args.viewability), Boolean(args.guaranteed),
      );
    case 'book_media_buy':
      return bookMediaBuy(
        String(args.seller_url),
        String(args.product_id),
        String(args.buyer_name),
        Number(args.cpm),
        Number(args.impressions),
      );
    case 'check_delivery':
      return checkDelivery(String(args.seller_url), String(args.media_buy_id));
    default:
      return { success: false, data: null, error: `Unknown tool: ${name}` };
  }
}

export async function runAgenticCampaign(input: unknown) {
  const brief = CampaignBrief.parse(input);
  const correlation = id('corr');
  const session = id('session');

  // STRATEGIST STEP: the console brief routes through the LLM (Ollama), which
  // produces a detailed structured campaign request. The hard mandate is then
  // built from it — explicit console values > LLM interpretation > brief regex
  // > last-resort default — with provenance so a fallback is never silent.
  const interpreted = await interpretBriefWithLlm(brief);
  const { request: llmRequest } = interpreted;
  const explicitBudget = typeof brief.budget === 'number' && Number.isFinite(brief.budget) && brief.budget > 0 ? brief.budget : undefined;
  const { mandate, provenance } = buildMandateFromBrief({
    campaign_id: correlation,
    brief: brief.brief,
    budget: explicitBudget,
    llm: llmRequest ?? undefined,
    flight_start: brief.start_time,
    flight_end: brief.end_time,
  });
  cachedMandate = mandate;
  const fallbackFields = Object.entries(provenance).filter(([, src]) => src === 'default' || src === 'derived').map(([field, src]) => `${field}:${src}`);
  if (fallbackFields.length) {
    console.warn(`[buyer] agentic campaign ${correlation}: mandate fields fell back (${fallbackFields.join(', ')}); raw brief: ${brief.brief}`);
  }

  const audit = loadAudit();
  const logFunc = (task: string, payload: unknown, response: unknown, decision: string) => {
    const entry = { timestamp: new Date().toISOString(), request_id: id('req'), correlation_id: correlation, agent: 'buyer' as const, task, payload, response, decision, latency_ms: 0 };
    audit.unshift(entry);
    saveAudit(entry);
  };

  const sellerUrls = Array.from(
    new Set((process.env.SELLER_URLS || process.env.SELLER_URL || '').split(',').map((s) => s.trim()).filter(Boolean)),
  );

  const messages: { role: string; content: string; tool_calls?: unknown[]; tool_call_id?: string }[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: `Execute a buy-side campaign with the following mandate from the ad strategist:

Brief: ${brief.brief}
Budget: $${mandate.budget.toLocaleString()}
Flight: ${brief.start_time} to ${brief.end_time}

Campaign name: ${brief.name}

Hard constraints (parsed from the brief):
- Walkaway CPM: $${mandate.walkaway_cpm.toFixed(2)}
- Minimum viewability: ${Math.round(mandate.min_viewability * 100)}%
- Channel: ${mandate.channel}

Soft targets:
- Target CPM: $${mandate.target_cpm.toFixed(2)}
- Impressions needed: ${mandate.impressions_needed.toLocaleString()}

Available SSPs: ${sellerUrls.join(', ')}

Discover available SSP sellers, gate each offer against the hard mandate, score survivors on fit, and book the best one. Call finalize_campaign when done.`,
    },
  ];

  let finalResult: Record<string, unknown> = { status: 'rejected', summary: 'Agent did not complete the campaign' };
  let iterations = 0;
  let finalized = false;
  let lastBooked: Record<string, unknown> | null = null;
  const maxIterations = 20;

  while (iterations < maxIterations && !finalized) {
    iterations++;
    const chatStart = Date.now();
    const response = await llm.chat(messages as any, SSP_TOOLS as any);
    const msg = response.message;

    logFunc('agent_think', { iteration: iterations, thought: msg.content || '(tool call)' }, msg, 'agent processing');
    trace({ correlation_id: correlation, session_id: session, stage: 'Agent Thought', request: {}, response: { iteration: iterations, content: msg.content }, decision: 'Processing', rule_fired: 'agent.think', reason: msg.content || '', status: 200, latency_ms: Date.now() - chatStart, product: 'campaign', service: 'Buyer Agent' });

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls.map((tc) => ({ id: `call_${iterations}`, type: 'function', function: tc.function })) });

      for (const tc of msg.tool_calls) {
        const fn = tc.function;
        let args: Record<string, unknown>;
        try { args = JSON.parse(fn.arguments); } catch { args = {}; }

        if (fn.name === 'finalize_campaign') {
          finalResult = { ...args, correlation_id: correlation, session_id: session };
          finalized = true;
          logFunc('finalize_campaign', {}, args, 'campaign finalized');
          trace({ correlation_id: correlation, session_id: session, stage: 'Finalize', request: {}, response: args, decision: 'Completed', rule_fired: 'agent.complete', reason: args.summary as string || '', status: 200, latency_ms: Date.now() - chatStart, product: 'campaign', service: 'Buyer Agent' });
          messages.push({ role: 'tool', content: JSON.stringify({ ok: true }), tool_call_id: `call_${iterations}` });
          break;
        }

        const toolStart = Date.now();
        const result = await executeTool(fn.name, args, sellerUrls);
        if (fn.name === 'book_media_buy' && result.success && (result.data as any)?.status === 'completed') {
          lastBooked = { media_buy: (result.data as any).media_buy, ...args };
        }
        const resultStr = JSON.stringify(result);
        logFunc(`tool:${fn.name}`, args, result, result.success ? 'success' : 'failure');
        trace({ correlation_id: correlation, session_id: session, stage: fn.name, request: args, response: result, decision: result.success ? 'Success' : 'Failure', rule_fired: `agent.tool.${fn.name}`, reason: result.error || 'ok', status: result.success ? 200 : 400, latency_ms: Date.now() - toolStart, product: 'campaign', service: 'Buyer Agent' });
        messages.push({ role: 'tool', content: resultStr, tool_call_id: `call_${iterations}` });
      }
    } else {
      messages.push({ role: 'assistant', content: msg.content || '' });
    }
  }

  if (iterations >= maxIterations) {
    logFunc('agent_timeout', { iterations }, {}, 'Max iterations reached');
  }

  return {
    ...finalResult,
    ...(lastBooked || {}),
    agentic_mode: true,
    iteration_count: iterations,
    correlation_id: correlation,
    session_id: session,
  };
}
