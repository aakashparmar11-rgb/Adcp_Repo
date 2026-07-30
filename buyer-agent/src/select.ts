import { Offer, Mandate, Selection, FitBreakdown } from './types.js';
import { gateOffer } from './gate.js';
import { scoreOffer } from './scoring.js';

export function selectBestOffer(offers: Offer[], mandate: Mandate, now: number): Selection {
  const rejected: Selection['rejected'] = [];
  const eligible: { offer: Offer; breakdown: FitBreakdown }[] = [];

  for (const offer of offers) {
    const g = gateOffer(offer, mandate, now);
    if (!g.ok) { rejected.push({ seller_id: offer.seller_id, reason: g.reason }); continue; }
    eligible.push({ offer, breakdown: scoreOffer(offer, mandate) });
  }

  eligible.sort((a, b) =>
    b.breakdown.total - a.breakdown.total
    || a.offer.cpm - b.offer.cpm
    || b.breakdown.affordable_impressions - a.breakdown.affordable_impressions
    || a.offer.received_at - b.offer.received_at
    || a.offer.seller_id.localeCompare(b.offer.seller_id)
  );

  const ranking = eligible.map(e => ({
    seller_id: e.offer.seller_id, offer_id: e.offer.offer_id, fit: e.breakdown.total, breakdown: e.breakdown,
  }));

  return {
    winner: eligible[0]?.offer,
    fit: eligible[0]?.breakdown.total ?? 0,
    ranking, rejected,
  };
}


