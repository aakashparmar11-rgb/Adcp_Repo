import { Offer, Mandate, FitBreakdown } from './types.js';

export const BUYER_WEIGHTS = {
  price: 0.40,
  reach: 0.25,
  quality: 0.20,
  terms: 0.15,
} as const;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function scoreOffer(offer: Offer, mandate: Mandate): FitBreakdown {
  const affordable = Math.min(offer.available, Math.floor(mandate.budget / offer.cpm * 1000));

  const m = {
    price: clamp01((mandate.walkaway_cpm - offer.cpm) / (mandate.walkaway_cpm - mandate.target_cpm)),
    reach: clamp01(affordable / mandate.impressions_needed),
    quality: clamp01((offer.viewability - mandate.min_viewability) / (1 - mandate.min_viewability)),
    terms: offer.guaranteed ? 1.0 : 0.5,
  };

  const total = BUYER_WEIGHTS.price * m.price
    + BUYER_WEIGHTS.reach * m.reach
    + BUYER_WEIGHTS.quality * m.quality
    + BUYER_WEIGHTS.terms * m.terms;

  return { ...m, total, affordable_impressions: affordable };
}
