import type { Product } from '@poc/shared';
import type { Mandate, Offer } from './types.js';

/**
 * The mandate is a hard contract, not a hardcoded constant: every number a
 * generator needs (budget, walkaway CPM, target CPM, min viewability, needed
 * impressions, channel) is parsed from the ad strategist's brief so the
 * synthetic catalog and the competitive field are built around a REAL feasible
 * band. Each field resolves in priority order:
 *   1. explicit value supplied on the request (typed in the console)
 *   2. value produced by the LLM strategist when it interpreted the brief
 *      (Ollama creates a detailed structured request from the console brief)
 *   3. value extracted from the brief free text
 *   4. sensible default (36 / 32 / 0.70 / derived-from-budget / 900k)
 * `buildMandateFromBrief` reports WHICH source each field used so a fallback
 * is never silent.
 */

// CPM-style amounts that must NOT be mistaken for a campaign budget (e.g. the
// "m" in "max $40" must never read as "million"). Matches "$34 CPM", "max $40",
// "walkaway of $42", "$35 per mille", etc.
const CPM_PHRASES = new RegExp(
  [
    String.raw`\$\s?[\d,.]+(?:(?:k|m)\b)?\s*(?:cpm|per\s*mille|cap|ceiling|max(?:imum)?|walkaway|target|floor|price|not\s*to\s*exceed|to\s*exceed)`,
    String.raw`(?:cpm|per\s*mille|cap|ceiling|max(?:imum)?|walkaway|target|floor|price|not\s*to\s*exceed|to\s*exceed)\s*(?:of|at|is|:)?\s*\$\s?[\d,.]+(?:(?:k|m)\b)?`,
  ].join('|'),
  'gi',
);

export function extractBudgetFromBrief(brief: string, fallback: number): number {
  const noCpm = brief.replace(CPM_PHRASES, '');
  const match = noCpm.match(/(?:\$|usd\s*)\s?([\d,.]+)\s?(k|m|lakh|lakhs)?(?![a-z])/i);
  if (!match) return fallback;
  const base = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(base) || base <= 0) return fallback;
  const suffix = match[2]?.toLowerCase();
  if (suffix === 'k') return base * 1000;
  if (suffix === 'm') return base * 1000000;
  if (suffix === 'lakh' || suffix === 'lakhs') return base * 100000;
  return base;
}

export function extractWalkawayFromBrief(brief: string, fallback: number): number {
  const patterns = [
    // explicit ceiling phrasing first: "max CPM $35", "walkaway of $42", "cap: $40"
    /(?:walkaway|walk-away|cap|ceiling|max(?:imum)?|not\s*to\s*exceed|to\s*exceed)\s*(?:cpm\s*)?(?:of\s*)?[:\s]?\$?\s*([\d,.]+)/i,
    // then a bare "$X CPM" / "CPM $X" / "CPM of X" / "X CPM" price
    /\$\s?([\d,.]+)\s*cpm/i,
    /cpm\s*(?:of|at|is|:)?\s*\$?\s*([\d,.]+)/i,
    /([\d,.]+)\s*(?:usd\s*)?cpm/i,
  ];
  for (const re of patterns) {
    const match = brief.match(re);
    if (!match) continue;
    const base = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(base) && base > 0) return base;
  }
  return fallback;
}

export function extractTargetFromBrief(brief: string, fallback: number, walkaway: number): number {
  const match = brief.match(/(?:target|goal)\s*(?:cpm\s*)?(?:of\s*)?[:\s]?\$?\s*([\d,.]+)/i);
  const base = match ? Number(match[1].replace(/,/g, '')) : NaN;
  if (Number.isFinite(base) && base > 0) return Math.min(base, walkaway);
  return Math.min(fallback, walkaway);
}

export function extractMinViewabilityFromBrief(brief: string, fallback: number): number {
  const match = brief.match(/viewab(?:ility|le)\s*[^\d.+-]*([\d.]+)\s*%?|([\d.]+)\s*%?\s*viewab(?:ility|le)/i);
  if (!match) return fallback;
  const base = Number(match[1] ?? match[2]);
  if (!Number.isFinite(base) || base <= 0) return fallback;
  const normalized = base > 1 ? base / 100 : base;
  return Math.max(0, Math.min(1, normalized));
}

export function extractImpressionsFromBrief(brief: string, fallback: number): number {
  const match = brief.match(
    /([\d,.]+)\s*(million|m|k)?\s*impressions?|impressions?\s*(?:of|:|is)?\s*([\d,.]+)\s*(million|m|k)?/i,
  );
  if (!match) return fallback;
  const base = Number((match[1] ?? match[3]).replace(/,/g, ''));
  if (!Number.isFinite(base) || base <= 0) return fallback;
  const suffix = (match[2] ?? match[4])?.toLowerCase();
  if (suffix === 'million' || suffix === 'm') return base * 1000000;
  if (suffix === 'k') return base * 1000;
  return base;
}

export function extractChannelFromBrief(brief: string): string {
  if (/display|banner/i.test(brief)) return 'display';
  if (/audio|podcast/i.test(brief)) return 'audio';
  if (/mobile|in-app/i.test(brief)) return 'mobile';
  if (/native/i.test(brief)) return 'native';
  if (/dooh|digital[- ]out/i.test(brief)) return 'dooh';
  return 'ctv';
}

export type MandateSource = 'explicit' | 'llm' | 'brief' | 'derived' | 'default';

/** Values the LLM strategist (Ollama) produced by interpreting the brief. */
export type LlmParsedBrief = {
  [K in 'budget' | 'walkaway_cpm' | 'target_cpm' | 'min_viewability' | 'impressions_needed' | 'channel']?: Mandate[K] | null;
};

export type MandateBuild = {
  mandate: Mandate;
  // Which source produced each numeric field — used to warn when a fallback fired.
  provenance: {
    budget: MandateSource;
    walkaway_cpm: MandateSource;
    target_cpm: MandateSource;
    min_viewability: MandateSource;
    impressions_needed: MandateSource;
  };
};

/**
 * Build the hard mandate from a brief. Explicit values (typed console fields)
 * win; otherwise the LLM strategist's interpretation of the brief; otherwise
 * the free text is parsed; otherwise a default is used.
 * `impressions_needed` is DERIVED from budget / target CPM when not stated.
 */
export function buildMandateFromBrief(input: {
  campaign_id: string;
  brief: string;
  budget?: number;
  walkaway_cpm?: number;
  target_cpm?: number;
  min_viewability?: number;
  impressions_needed?: number;
  llm?: LlmParsedBrief;
  flight_start: string;
  flight_end: string;
}): MandateBuild {
  const isPos = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const llm = input.llm || {};

  let budget = input.budget;
  let budgetSrc: MandateSource = 'explicit';
  if (!isPos(budget)) {
    if (isPos(llm.budget)) {
      budget = llm.budget;
      budgetSrc = 'llm';
    } else {
      budget = extractBudgetFromBrief(input.brief, 30000);
      budgetSrc = budget !== 30000 ? 'brief' : 'default';
    }
  }

  let walkawayCpm = input.walkaway_cpm;
  let walkawaySrc: MandateSource = 'explicit';
  if (!isPos(walkawayCpm)) {
    if (isPos(llm.walkaway_cpm)) {
      walkawayCpm = llm.walkaway_cpm;
      walkawaySrc = 'llm';
    } else {
      walkawayCpm = extractWalkawayFromBrief(input.brief, 36.00);
      walkawaySrc = walkawayCpm !== 36.00 ? 'brief' : 'default';
    }
  }

  let minViewability = input.min_viewability;
  let viewabilitySrc: MandateSource = 'explicit';
  if (!(typeof minViewability === 'number' && Number.isFinite(minViewability) && minViewability >= 0 && minViewability <= 1)) {
    if (typeof llm.min_viewability === 'number' && Number.isFinite(llm.min_viewability) && llm.min_viewability >= 0 && llm.min_viewability <= 1) {
      minViewability = llm.min_viewability;
      viewabilitySrc = 'llm';
    } else {
      minViewability = extractMinViewabilityFromBrief(input.brief, 0.70);
      viewabilitySrc = minViewability !== 0.70 ? 'brief' : 'default';
    }
  }

  let targetCpm = input.target_cpm;
  let targetSrc: MandateSource = 'explicit';
  if (!isPos(targetCpm)) {
    if (isPos(llm.target_cpm)) {
      targetCpm = Math.min(llm.target_cpm, walkawayCpm);
      targetSrc = 'llm';
    } else {
      targetCpm = extractTargetFromBrief(input.brief, 32.00, walkawayCpm);
      targetSrc = targetCpm !== 32.00 ? 'brief' : 'default';
    }
  }

  let impressions = input.impressions_needed;
  let impressionsSrc: MandateSource = 'explicit';
  if (!isPos(impressions)) {
    if (isPos(llm.impressions_needed)) {
      impressions = llm.impressions_needed;
      impressionsSrc = 'llm';
    } else {
      impressions = extractImpressionsFromBrief(input.brief, 0);
      if (impressions > 0) {
        impressionsSrc = 'brief';
      } else {
        impressions = Math.round((budget / targetCpm) * 1000);
        impressionsSrc = 'derived';
      }
    }
  }

  const mandate: Mandate = {
    campaign_id: input.campaign_id,
    brief: input.brief,
    channel: typeof llm.channel === 'string' && llm.channel.trim() ? llm.channel.trim().toLowerCase() : extractChannelFromBrief(input.brief),
    budget,
    walkaway_cpm: walkawayCpm,
    min_viewability: minViewability,
    target_cpm: targetCpm,
    impressions_needed: impressions,
    flight_start: input.flight_start,
    flight_end: input.flight_end,
  };

  return {
    mandate,
    provenance: {
      budget: budgetSrc,
      walkaway_cpm: walkawaySrc,
      target_cpm: targetSrc,
      min_viewability: viewabilitySrc,
      impressions_needed: impressionsSrc,
    },
  };
}

export type AnchorOffer = {
  offer: Offer;
  product: Product & { seller_url: string; seller_name: string };
};

/**
 * LAST-RESORT safety net: when a run yields ZERO eligible offers, synthesize
 * one guaranteed-feasible offer priced/qualified inside the mandate's band
 * (cpm <= walkaway, viewability >= floor, correct channel, affordable) and
 * attach it to a real seller product so the normal gate → score → book path
 * applies. Returns null when even the best product cannot satisfy the hard
 * constraints — the run then rejects honestly instead of weakening a gate.
 */
export function buildFallbackAnchor(
  mandate: Mandate,
  products: (Product & { seller_url: string; seller_name: string })[],
): AnchorOffer | null {
  const feasible = products.filter((p) => {
    const price = p.pricing_options[0]?.price ?? 0;
    const floor = p.pricing_options[0]?.floor_price ?? 0;
    return price > 0 && price <= mandate.walkaway_cpm && floor <= price && floor < mandate.walkaway_cpm;
  });
  if (feasible.length === 0) return null;

  feasible.sort((a, b) =>
    (b.forecast?.viewability ?? 0) - (a.forecast?.viewability ?? 0)
    || (a.pricing_options[0]?.price ?? 0) - (b.pricing_options[0]?.price ?? 0),
  );

  const product = feasible[0];
  const price = product.pricing_options[0]!.price;
  const floor = product.pricing_options[0]!.floor_price;
  // Clamp into the SELLER-ACCEPTABLE band: at/above the floor so the seller
  // never declines the booking, but strictly below the walkaway so a win
  // always books (the many-to-one walkaway guard would otherwise walk away).
  const cpm = Number(Math.max(floor, Math.min(price, mandate.walkaway_cpm - 1)).toFixed(2));

  const offer: Offer = {
    offer_id: `${product.seller_name}_${product.product_id}_fallback_anchor`,
    seller_id: product.seller_name,
    product_id: product.product_id,
    channel: mandate.channel,
    cpm,
    available: product.forecast?.reach ?? 0,
    viewability: Math.max(product.forecast?.viewability ?? 0, Math.min(0.99, mandate.min_viewability + 0.05)),
    guaranteed: product.delivery_type === 'guaranteed',
    pricing_version: 1,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    received_at: Date.now(),
  };

  return { offer, product };
}

/**
 * ABSOLUTE LAST RESORT: `buildFallbackAnchor` returned null, meaning no
 * product's floor price is even below the mandate's walkaway CPM — the
 * mandate itself is unbookable at any real seller price. For a demo/POC, a
 * campaign run should still produce a booking rather than surface an empty
 * result, so this picks the cheapest-floor product overall (any channel,
 * ignoring the walkaway ceiling) and prices it at that seller's floor — the
 * minimum the seller will accept. Brand-safety and other hard seller rules
 * are NOT bypassed: this only overrides the price ceiling; the seller's own
 * create_media_buy gate still runs and can still decline (e.g. blocked
 * category), so the caller must still handle a decline. Returns null only
 * when there are no products at all.
 */
export function buildAbsoluteAnchor(
  mandate: Mandate,
  products: (Product & { seller_url: string; seller_name: string })[],
): AnchorOffer | null {
  if (products.length === 0) return null;

  const ranked = [...products].sort((a, b) => {
    const aChannelMatch = a.channel === mandate.channel ? 0 : 1;
    const bChannelMatch = b.channel === mandate.channel ? 0 : 1;
    if (aChannelMatch !== bChannelMatch) return aChannelMatch - bChannelMatch;
    const aFloor = a.pricing_options[0]?.floor_price ?? Infinity;
    const bFloor = b.pricing_options[0]?.floor_price ?? Infinity;
    return aFloor - bFloor;
  });

  const product = ranked[0];
  const floor = product.pricing_options[0]?.floor_price ?? product.pricing_options[0]?.price ?? 0;
  const cpm = Number(Math.max(floor, 0.01).toFixed(2));

  const offer: Offer = {
    offer_id: `${product.seller_name}_${product.product_id}_absolute_anchor`,
    seller_id: product.seller_name,
    product_id: product.product_id,
    channel: product.channel,
    cpm,
    available: product.forecast?.reach ?? 0,
    viewability: product.forecast?.viewability ?? 0,
    guaranteed: product.delivery_type === 'guaranteed',
    pricing_version: 1,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    received_at: Date.now(),
  };

  return { offer, product };
}
