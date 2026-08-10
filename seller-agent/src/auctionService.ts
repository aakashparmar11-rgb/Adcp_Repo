import { id, loadBuys, saveAudit, type BidDecision, type BuyerBid, type Buy, type PackageRequest, type Product } from '@poc/shared';
import { evaluateBid, pickWinner, resolveCounter, type EvaluateResult } from './negotiationEngine.js';
import { available } from './availability.js';
import { loadConfig } from './config/index.js';
import type { BookingContext } from './rules.js';
import type { Bid, Hold, InventoryLedger } from './domain/types.js';
import {
  ensureLedger, getHolds, getLedger, ledgerSummary, pushHold, removeHold,
  resetLedgers, seedInventory, sweepExpiredHolds, updateHoldStatus, updateLedger, convertHold,
  inventory as ledgerInventory,
} from './ledgerStore.js';
import { placeHold } from './holds.js';
import { commitAtomic, type CommitResult } from './commit.js';
import { addAudit } from './auditService.js';

const negotiationState = new Map<string, { rounds: number; lastCounter: number | null }>();

/**
 * Pricing is static in this POC (single catalog snapshot). Kept as a version
 * token so the hold→commit stale-pricing guard is real code, not dead code.
 */
const PRICING_VERSION = 1;

function windowKeyFor(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function buyerDomain(buyer: string): string {
  return buyer.toLowerCase().replace(/\s+/g, '') + '.example';
}

function toBid(bid: BuyerBid, product: Product, windowKey: string, now: number): Bid {
  return {
    bid_id: id('bid'),
    buyer_id: bid.buyer,
    product_id: product.product_id,
    window_key: windowKey,
    cpm: bid.cpm,
    impressions: bid.impressions,
    category: bid.category || 'Apparel',
    advertiser_domain: buyerDomain(bid.buyer),
    brand_vertical: (bid.category || 'apparel').toLowerCase(),
    // The buyer payload is honored so a soft-flight / format-aware bidder can
    // genuinely outscore a higher-CPM advertiser (the "upset" path).
    flight_demand_index: bid.flight_demand_index ?? 0.3,
    creative_formats: bid.creative_formats?.length ? bid.creative_formats : (product.format_ids || []),
    received_at: bid.timestamp ? Date.parse(bid.timestamp) : now,
  };
}

function bookingContext(product: Product, availableNow: number, ledger: InventoryLedger): BookingContext {
  const cfg = loadConfig();
  return {
    availableNow,
    windowTotalImpressions: ledger.forecast_supply,
    advertiserImpressions: (domain) => loadBuys()
      .filter(b => b.product_id === product.product_id && buyerDomain(b.buyer) === domain)
      .reduce((s, b) => s + (b.impressions || 0), 0),
    exclusivityHeldBy: (vertical) => cfg.exclusivity[vertical] ?? null,
    roundsSoFar: (buyerId) => negotiationState.get(buyerId)?.rounds ?? 0,
    lastCounter: (buyerId) => negotiationState.get(buyerId)?.lastCounter ?? null,
  };
}

function mapRanking(ranking: import('./domain/types.js').Candidate[], winnerBuyerId?: string): RunOutcome['ranking'] {
  return ranking.map((c) => ({
    buyer_id: c.bid.buyer_id, cpm: c.bid.cpm, impressions: c.bid.impressions,
    score: +c.score.total.toFixed(4), breakdown: c.score,
    outcome: c.bid.buyer_id === winnerBuyerId ? 'won' : 'lost',
  }));
}

function toDecision(bid: Bid, r: EvaluateResult): BidDecision {
  return {
    buyer: bid.buyer_id, category: bid.category, cpm: bid.cpm, impressions: bid.impressions,
    timestamp: new Date(bid.received_at).toISOString(),
    status: r.status, http_status: r.http, decision: r.status,
    rule_fired: r.rule, reason: r.reason,
    counter_cpm: r.counter_cpm, counter_impressions: r.counter_impressions,
    revenue: r.revenue,
  };
}

export type RunOutcome = {
  decisions: BidDecision[];
  winner?: BidDecision;
  ranking: { buyer_id: string; cpm: number; impressions: number; score: number; breakdown: unknown; outcome: string }[];
  remaining_impressions: number;
  clearing_cpm?: number;
  savings?: number;
  status: 'completed' | 'no_winner';
  media_buy_id?: string;
  commit_reason?: 'insufficient' | 'version_conflict' | 'hold_expired' | 'stale_pricing';
};

const commitDeps: import('./commit.js').CommitDeps = {
  getLedger,
  getHolds,
  updateLedger,
  convertHold,
  currentPricingVersion: async () => PRICING_VERSION,
  newMediaBuyId: () => id('buy'),
  audit: async (event: string, payload: unknown) => {
    const entry = {
      timestamp: new Date().toISOString(), request_id: id('req'), correlation_id: '',
      agent: 'seller' as const, task: event, payload, response: null,
      decision: event, latency_ms: 0,
    };
    addAudit(entry);
    saveAudit(entry);
  },
  now: () => Date.now(),
};

export const auctionService = {
  inventory: () => ledgerInventory(),
  debugLedgers: () => ledgerSummary(),
  reset: () => { resetLedgers(); negotiationState.clear(); },
  loadInventory: (inv: Record<string, number>) => { seedInventory(inv); },

  /** Single-bid validation used by create_media_buy. Returns a BidDecision. */
  async evaluate(bid: BuyerBid, product: Product): Promise<BidDecision> {
    const now = Date.now();
    const windowKey = windowKeyFor(now);
    await ensureLedger(product.product_id, windowKey, product.forecast?.reach ?? 0);
    await sweepExpiredHolds(now);
    const [ledger, holds] = await Promise.all([
      getLedger(product.product_id, windowKey),
      getHolds(product.product_id, windowKey),
    ]);
    const availableNow = available(ledger, holds, now);
    const book = bookingContext(product, availableNow, ledger);
    const b = toBid(bid, product, windowKey, now);
    const r = evaluateBid(b, book, now);
    if (r.status === 'countered') {
      const st = negotiationState.get(b.buyer_id) ?? { rounds: 0, lastCounter: null };
      negotiationState.set(b.buyer_id, { rounds: st.rounds + 1, lastCounter: r.counter_cpm ?? st.lastCounter });
    }
    return toDecision(b, r);
  },

  async run(bids: BuyerBid[], product: Product): Promise<RunOutcome> {
    const now = Date.now();
    const windowKey = windowKeyFor(now);
    await ensureLedger(product.product_id, windowKey, product.forecast?.reach ?? 0);
    await sweepExpiredHolds(now);
    const [ledger, holds] = await Promise.all([
      getLedger(product.product_id, windowKey),
      getHolds(product.product_id, windowKey),
    ]);
    const availableNow = available(ledger, holds, now);
    const book = bookingContext(product, availableNow, ledger);
    const supportedFormats = product.format_ids || [];

    const decisions: BidDecision[] = [];
    const eligible: Bid[] = [];
    const rejected: { buyer_id: string; rule: string; reason: string }[] = [];
    const countered: { buyer_id: string; rule: string; reason: string; outcome: string }[] = [];

    for (const raw of bids) {
      const bid = toBid(raw, product, windowKey, now);
      const r = evaluateBid(bid, book, now);
      const decision = toDecision(bid, r);
      if (r.status === 'eligible') {
        eligible.push(bid);
        decisions.push(decision);
      } else if (r.status === 'countered') {
        const res = resolveCounter(bid, r);
        if (res.accepted && res.bid) {
          eligible.push(res.bid);
          decisions.push({
            ...decision, cpm: res.bid.cpm, impressions: res.bid.impressions,
            status: 'eligible', decision: 'Eligible', rule_fired: res.outcome,
            reason: res.outcome === 'accepted_counter'
              ? `Counter accepted at $${res.bid.cpm.toFixed(2)} CPM.`
              : 'Partial fill accepted.',
          });
        } else {
          decisions.push({
            ...decision, status: 'walked_away', decision: 'Walk Away',
            rule_fired: 'buyer.counter_declined', reason: 'Bidder walked away from the counter.',
          });
          countered.push({ buyer_id: bid.buyer_id, rule: r.rule, reason: r.reason, outcome: 'walked_away' });
        }
      } else {
        decisions.push(decision);
        rejected.push({ buyer_id: bid.buyer_id, rule: r.rule, reason: r.reason });
      }
    }

    const { winner, clearing_cpm, ranking } = pickWinner(eligible, availableNow, supportedFormats);

    if (!winner || clearing_cpm === null) {
      return { decisions, winner: undefined, ranking: [], remaining_impressions: availableNow, status: 'no_winner' };
    }
    if (winner.bid.impressions <= 0 || winner.bid.impressions > availableNow)
      return { decisions, winner: undefined, ranking: mapRanking(ranking), remaining_impressions: availableNow, status: 'no_winner', commit_reason: 'insufficient' };

    // Reserve the winner's impressions before the CAS commit. A hold (1) makes
    // the concurrent view truthful during the commit and (2) exercises the
    // hold→convert path that the plan requires. The commit itself is the
    // authoritative gate — the gate checks above are advisory only.
    let hold: Hold | null = null;
    if (!winner.bid.hold_id) {
      hold = placeHold(ledger, holds, winner.bid.buyer_id, winner.bid.impressions, winner.bid.cpm, PRICING_VERSION, now);
      if (!hold) {
        return { decisions, winner: undefined, ranking: mapRanking(ranking), remaining_impressions: availableNow, status: 'no_winner', commit_reason: 'insufficient' };
      }
      await pushHold(hold);
    }

    const commitBid: Bid = winner.bid.hold_id ? winner.bid : { ...winner.bid, hold_id: hold!.hold_id };
    const commit: CommitResult = await commitAtomic(commitBid, clearing_cpm, commitDeps);

    if (!commit.ok) {
      if (hold) await removeHold(hold.hold_id);
      const [l, h] = await Promise.all([
        getLedger(product.product_id, windowKey),
        getHolds(product.product_id, windowKey),
      ]);
      return {
        decisions, winner: undefined, ranking: mapRanking(ranking),
        remaining_impressions: available(l, h, now),
        clearing_cpm, savings: +(winner.bid.cpm - clearing_cpm).toFixed(2),
        status: 'no_winner', commit_reason: commit.reason,
      };
    }

    // Release any other eligible bid's hold (future-proof: only the winner is
    // ever held in the current flow, so this is a no-op today).
    for (const bid of eligible) {
      if (bid.bid_id !== winner.bid.bid_id && bid.hold_id)
        await updateHoldStatus(bid.hold_id, 'released');
    }
    negotiationState.set(winner.bid.buyer_id, { rounds: 0, lastCounter: null });

    const finalDecisions = decisions.map((d): BidDecision => {
      if (d.buyer === winner.bid.buyer_id) {
        return {
          ...d, cpm: clearing_cpm, revenue: clearing_cpm * d.impressions / 1000,
          status: 'won', decision: 'Won', rule_fired: 'auction.yield_score',
          reason: `Won with yield score ${winner.score.total.toFixed(4)}; cleared at $${clearing_cpm.toFixed(2)} CPM.`,
        };
      }
      if (d.status === 'eligible') {
        return { ...d, status: 'lost', decision: 'Lost', rule_fired: 'auction.yield_score',
                 reason: `Lost to ${winner.bid.buyer_id} on yield score.` };
      }
      return d;
    });

    const [lAfter, hAfter] = await Promise.all([
      getLedger(product.product_id, windowKey),
      getHolds(product.product_id, windowKey),
    ]);

    return {
      decisions: finalDecisions,
      winner: finalDecisions.find((d) => d.status === 'won'),
      ranking: mapRanking(ranking, winner.bid.buyer_id),
      remaining_impressions: available(lAfter, hAfter, now),
      clearing_cpm,
      savings: +(winner.bid.cpm - clearing_cpm).toFixed(2),
      media_buy_id: commit.media_buy_id,
      status: 'completed',
    };
  },

  book(winner: BidDecision, pkg: PackageRequest, rounds = 1, mediaBuyId?: string): Buy {
    return { media_buy_id: mediaBuyId || id('buy'), status: 'accepted', packages: [pkg], total_budget: winner.revenue || pkg.budget, created_at: new Date().toISOString(), rounds };
  },
};
