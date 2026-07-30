import { Offer, Mandate, GateResult } from './types.js';

export function gateOffer(offer: Offer, mandate: Mandate, now: number): GateResult {
  if (Date.parse(offer.expires_at) <= now)
    return { ok: false, reason: 'offer expired' };

  if (offer.channel !== mandate.channel)
    return { ok: false, reason: `wrong channel: ${offer.channel}` };

  if (offer.cpm > mandate.walkaway_cpm)
    return { ok: false, reason: `$${offer.cpm} above walk-away $${mandate.walkaway_cpm}` };

  if (offer.viewability < mandate.min_viewability)
    return { ok: false, reason: `viewability ${offer.viewability} below floor` };

  const affordable = Math.min(offer.available, Math.floor(mandate.budget / offer.cpm * 1000));
  if (affordable <= 0)
    return { ok: false, reason: 'budget buys zero impressions here' };

  return { ok: true };
}
