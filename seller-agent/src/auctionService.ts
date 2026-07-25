import { id, type BidDecision, type BuyerBid, type Buy, type PackageRequest, type Product } from '@poc/shared';
import { evaluateBid, pickWinner, resolveCounter } from './negotiationEngine.js';

const remainingImpressions = new Map<string, number>();
let reservationLock = false;

function available(product: Product) {
  if (!remainingImpressions.has(product.product_id)) remainingImpressions.set(product.product_id, product.forecast.reach);
  return remainingImpressions.get(product.product_id)!;
}

export const auctionService = {
  inventory: () => Object.fromEntries(remainingImpressions),
  reset: () => { remainingImpressions.clear(); reservationLock = false; },
  loadInventory: (inv: Record<string, number>) => { remainingImpressions.clear(); Object.entries(inv).forEach(([k, v]) => remainingImpressions.set(k, v)); },
  evaluate: (bid: BuyerBid, product: Product) => evaluateBid(bid, product, available(product)),
  run(bids: BuyerBid[], product: Product) {
    const evaluated = bids.map((bid) => evaluateBid(bid, product, available(product)));
    const resolved = evaluated.map((decision, index) => resolveCounter(decision, bids[index], available(product)));
    const winner = pickWinner(resolved);
    if (!winner) return { decisions: resolved, winner: undefined, remaining_impressions: available(product) };
    if (winner.impressions <= 0 || !winner.revenue || winner.revenue <= 0) return { decisions: resolved, winner: undefined, remaining_impressions: available(product) };
    if (winner.impressions > available(product)) return { decisions: resolved, winner: undefined, remaining_impressions: available(product) };
    if (reservationLock) throw new Error('Inventory reservation conflict');
    reservationLock = true;
    try { remainingImpressions.set(product.product_id, available(product) - winner.impressions); } finally { reservationLock = false; }
    const final = resolved.map((decision): BidDecision => decision.buyer === winner.buyer ? { ...decision, status: 'won', decision: 'Won', rule_fired: 'auction.max_revenue', reason: `Won with $${winner.revenue!.toLocaleString()} publisher revenue.` } : decision.status === 'eligible' ? { ...decision, status: 'lost', decision: 'Lost', rule_fired: 'auction.max_revenue', reason: `Lost to ${winner.buyer} on publisher revenue.` } : decision);
    return { decisions: final, winner: final.find((decision) => decision.status === 'won'), remaining_impressions: available(product) };
  },
  book(winner: BidDecision, pkg: PackageRequest, rounds = 1): Buy { return { media_buy_id: id('buy'), status: 'accepted', packages: [pkg], total_budget: winner.revenue || pkg.budget, created_at: new Date().toISOString(), rounds }; },
};
