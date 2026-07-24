import type { BidDecision, BuyerBid, Product } from '@poc/shared';

export const BLOCKED_CATEGORY = 'gambling';
export const BUYER_COUNTER_FLEXIBILITY = 0.1;

export function evaluateBid(bid: BuyerBid, product: Product, available: number): BidDecision {
  const timestamp = bid.timestamp || new Date().toISOString();
  const base = { buyer: bid.buyer, category: bid.category, cpm: bid.cpm, impressions: bid.impressions, timestamp };
  const floor = product.pricing_options[0].floor_price;
  if (bid.category.toLowerCase() === BLOCKED_CATEGORY) return { ...base, status: 'rejected', http_status: 403, decision: 'Reject', rule_fired: 'brand_safety.blocked_category', reason: `${bid.category} is blocked for ${product.product_id}.` };
  if (bid.cpm < floor) return { ...base, status: 'countered', http_status: 409, decision: 'Counter', rule_fired: 'pricing.floor_cpm', reason: `Bid CPM ${bid.cpm} is below floor CPM ${floor} for ${product.product_id}.`, counter_cpm: floor };
  if (bid.impressions > available) return { ...base, status: 'countered', http_status: 409, decision: 'Counter', rule_fired: 'inventory.available_impressions', reason: `Requested ${bid.impressions.toLocaleString()} impressions exceeds ${available.toLocaleString()} available for ${product.product_id}.`, counter_cpm: bid.cpm };
  return { ...base, status: 'eligible', http_status: 200, decision: 'Eligible', rule_fired: 'auction.eligible', reason: 'Passed brand safety, floor CPM, and inventory validation.', revenue: bid.cpm * bid.impressions / 1000 };
}

export function resolveCounter(decision: BidDecision, bid: BuyerBid, available?: number): BidDecision {
  if (decision.status !== 'countered') return decision;
  if (decision.rule_fired === 'inventory.available_impressions') {
    const avail = available ?? 0;
    if (avail <= 0) return { ...decision, status: 'walked_away', decision: 'Walk Away', rule_fired: 'buyer.insufficient_inventory', reason: `${bid.buyer} could not fill any impressions — inventory is depleted for this product.` };
    const acceptedImpressions = Math.min(bid.impressions, avail);
    const revenue = bid.cpm * acceptedImpressions / 1000;
    return { ...decision, impressions: acceptedImpressions, status: 'eligible', decision: 'Accepted Partial Fill', rule_fired: 'buyer.accepts_partial_fill', reason: `${bid.buyer} accepted ${acceptedImpressions.toLocaleString()} of ${bid.impressions.toLocaleString()} requested impressions — partial fill from available inventory.`, revenue };
  }
  const impliedBudget = (bid.cpm * bid.impressions) / 1000;
  const requiredBudget = ((decision.counter_cpm ?? bid.cpm) * bid.impressions) / 1000;
  if (requiredBudget <= impliedBudget * (1 + BUYER_COUNTER_FLEXIBILITY)) return { ...decision, cpm: decision.counter_cpm!, status: 'eligible', decision: 'Accepted Counter', rule_fired: 'buyer.accepts_counter', reason: `${bid.buyer} accepted the counter at $${decision.counter_cpm} CPM — within budget flexibility.`, revenue: requiredBudget };
  return { ...decision, status: 'walked_away', decision: 'Walk Away', rule_fired: 'buyer.counter_declined', reason: `${bid.buyer} declined the counter at $${decision.counter_cpm} CPM — exceeds budget flexibility.` };
}

export function pickWinner(decisions: BidDecision[]) {
  const eligible = decisions.filter((decision) => decision.status === 'eligible');
  return eligible.sort((a, b) => (b.revenue! - a.revenue!) || Date.parse(a.timestamp) - Date.parse(b.timestamp))[0];
}
