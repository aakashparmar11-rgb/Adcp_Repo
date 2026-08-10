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

/**
 * One-to-many semantics (B3): the buyer compares SELLERS, not catalog rows.
 * A seller may expose several products; we keep only its best-fit eligible
 * offer so the ranking holds exactly one entry per seller. Sellers with zero
 * eligible offers stay in `rejected` (one reason per seller) so the dashboard
 * still shows them as gated out.
 */
export function collapsePerSeller(sel: Selection, offers: Offer[]): Selection {
  const byId = new Map(offers.map((o) => [o.offer_id, o]));
  const best = new Map<string, NonNullable<Selection['ranking']>[number]>();

  for (const entry of sel.ranking) {
    const cur = best.get(entry.seller_id);
    if (!cur || entry.fit > cur.fit) best.set(entry.seller_id, entry);
  }

  const ranking = [...best.values()].sort((a, b) =>
    b.fit - a.fit
    || (byId.get(a.offer_id)?.cpm ?? 0) - (byId.get(b.offer_id)?.cpm ?? 0)
    || a.seller_id.localeCompare(b.seller_id)
  );

  const seen = new Set<string>();
  const rejected = sel.rejected.filter((r) => {
    if (best.has(r.seller_id) || seen.has(r.seller_id)) return false;
    seen.add(r.seller_id);
    return true;
  });

  const winnerEntry = ranking[0];
  const winner = winnerEntry ? byId.get(winnerEntry.offer_id) : undefined;
  return { winner, fit: winnerEntry?.fit ?? 0, ranking, rejected };
}


