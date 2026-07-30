import { Mandate, BookResult, Offer, FitBreakdown } from './types.js';
import { selectBestOffer } from './select.js';
import { writeAudit } from './audit.js';

export type BookOneFn = (
  offer: Offer,
  breakdown: FitBreakdown,
  mandate: Mandate,
) => Promise<{ ok: boolean; media_buy_id?: string }>;

export async function runBuyLoop(
  offers: Offer[],
  mandate: Mandate,
  now: number,
  book: BookOneFn,
): Promise<BookResult> {
  if (offers.length === 0)
    return { status: 'no_supply' };

  const sel = selectBestOffer(offers, mandate, now);
  writeAudit('selection.decided', {
    campaign: mandate.campaign_id,
    ranking: sel.ranking, rejected: sel.rejected,
  });

  if (!sel.winner)
    return { status: 'no_eligible', rejected: sel.rejected };

  for (const candidate of sel.ranking) {
    const offer = offers.find(o => o.offer_id === candidate.offer_id);
    if (!offer) continue;

    try {
      const res = await book(offer, candidate.breakdown, mandate);
      if (res.ok) {
        writeAudit('booked', { winner: offer.seller_id });
        return {
          status: 'booked', seller: offer.seller_id,
          media_buy_id: res.media_buy_id, fit: candidate.fit, offer,
        };
      }
    } catch {
      continue;
    }
  }

  return { status: 'all_unbookable', rejected: sel.rejected };
}
