import { decrementInventory, id, saveBuy, type AuctionResult, type AuctionSubmission, type BidDecision, type BuyerBid, type PackageRequest, type Product } from '@poc/shared';
import { auctionService } from './auctionService.js';
import { trace } from './traceService.js';
import { setTimeline } from './timelineStore.js';

export const AUCTION_WINDOW_MS = Number(process.env.AUCTION_WINDOW_MS || 2500);

interface PendingAuction {
  auction_id: string;
  product: Product;
  bids: Map<string, BuyerBid>;
  submissions: AuctionSubmission[];
  window_ms: number;
  created_at: string;
  timer: ReturnType<typeof setTimeout> | null;
  resolved: AuctionResult | null;
  correlation: string;
  session: string;
}

const auctions = new Map<string, PendingAuction>();
const auctionByProduct = new Map<string, string>();

function record(correlation: string, session: string, stage: string, request: unknown, response: unknown, decision: string, rule_fired: string, reason: string, status: number, start: number, product: string, buyer?: string) {
  trace({ correlation_id: correlation, session_id: session, buyer, product, stage, service: 'Seller ADCP Agent', request, response, decision, rule_fired, reason, status, latency_ms: Date.now() - start });
}

function publicSnapshot(auction: PendingAuction): AuctionResult {
  const bids = Array.from(auction.bids.values());
  return auction.resolved
    ? { ...auction.resolved, bids }
    : {
        auction_id: auction.auction_id,
        status: 'pending',
        product_id: auction.product.product_id,
        product_name: auction.product.name,
        bids,
        decisions: [],
        created_at: auction.created_at,
        window_ms: auction.window_ms,
      };
}

function bookWinner(auction: PendingAuction, winner: BidDecision, start: number, mediaBuyId?: string) {
  const pkg: PackageRequest = {
    buyer_ref: `auction-${winner.buyer.toLowerCase().replace(/\W+/g, '-')}`,
    product_id: auction.product.product_id,
    budget: winner.revenue || 0,
    pricing_option_id: 'cpm_standard',
    bid_price: winner.cpm,
  };
  const buy = auctionService.book(winner, pkg, auction.submissions.length || 1, mediaBuyId);
  const storedBuy = {
    media_buy_id: buy.media_buy_id,
    correlation: auction.correlation,
    session: auction.session,
    product_id: auction.product.product_id,
    buyer: winner.buyer,
    total_budget: buy.total_budget,
    bid_price: winner.cpm,
    impressions: winner.impressions,
    created_at: buy.created_at,
    packages: buy.packages,
  };
  saveBuy(storedBuy);
  decrementInventory(auction.product.product_id, winner.impressions);
  record(auction.correlation, auction.session, 'Commit + Audit', { winner }, { media_buy: buy }, 'Hold converted', 'inventory.cas_commit', `${winner.impressions.toLocaleString()} impressions converted from hold via CAS.`, 200, start, auction.product.product_id, winner.buyer);
  return buy;
}

async function resolve(auction: PendingAuction): Promise<AuctionResult> {
  if (auction.resolved) return auction.resolved;
  if (auction.timer) { clearTimeout(auction.timer); auction.timer = null; }

  const start = Date.now();
  const product = auction.product;
  const bids = Array.from(auction.bids.values());

  record(auction.correlation, auction.session, 'Evaluation', { bids }, { inventory: auctionService.inventory() }, 'Evaluation started', 'auction.open', `Evaluating buyer bids against the ${product.product_id} inventory snapshot.`, 200, start, product.product_id);

  const result = await auctionService.run(bids, product);
  const decisions = result.decisions;
  setTimeline(auction.correlation, decisions);

  for (const decision of decisions) {
    record(auction.correlation, auction.session, decision.status === 'rejected' ? 'Guardrail' : decision.status === 'walked_away' ? 'Re-bid' : decision.status === 'won' || decision.status === 'lost' ? 'Winner Selection' : 'Inventory Validation', { bid: bids.find((bid) => bid.buyer === decision.buyer) }, decision, decision.decision, decision.rule_fired, decision.reason, decision.http_status, start, product.product_id, decision.buyer);
  }

  const winner = decisions.find((decision) => decision.status === 'won');
  const media_buy = winner ? bookWinner(auction, winner, start, result.media_buy_id) : undefined;

  if (!winner && result.commit_reason) {
    record(auction.correlation, auction.session, 'Inventory Validation', { bids }, { commit_reason: result.commit_reason }, 'Rejected', 'inventory.cas_conflict', `Auction winner lost the CAS commit (${result.commit_reason}).`, 409, start, product.product_id);
  }

  auction.resolved = {
    auction_id: auction.auction_id,
    status: winner ? 'completed' : 'rejected',
    product_id: product.product_id,
    product_name: product.name,
    bids,
    decisions,
    winner,
    media_buy,
    created_at: auction.created_at,
    resolved_at: new Date().toISOString(),
    window_ms: auction.window_ms,
    ranking: result.ranking,
    clearing_cpm: result.clearing_cpm,
    savings: result.savings,
  };
  auctionByProduct.delete(product.product_id);
  return auction.resolved;
}

export const pendingAuctions = {
  submit(submission: AuctionSubmission, product: Product, correlation: string, session: string): AuctionResult {
    const existingId = auctionByProduct.get(submission.product_id);
    const existing = existingId ? auctions.get(existingId) : undefined;
    const start = Date.now();

    if (existing && !existing.resolved) {
      existing.bids.set(submission.bid.buyer, submission.bid);
      existing.submissions.push(submission);
      record(correlation, session, 'Bid Submission', submission, { auction_id: existing.auction_id, bids_received: existing.bids.size }, 'Bid joined', 'auction.join', `${submission.bid.buyer} joined the open auction for ${submission.product_id}.`, 200, start, submission.product_id, submission.bid.buyer);
      return publicSnapshot(existing);
    }

    const auction: PendingAuction = {
      auction_id: id('auc'),
      product,
      bids: new Map([[submission.bid.buyer, submission.bid]]),
      submissions: [submission],
      window_ms: AUCTION_WINDOW_MS,
      created_at: new Date().toISOString(),
      timer: null,
      resolved: null,
      correlation,
      session,
    };
    auction.timer = setTimeout(() => { void resolve(auction).catch(() => undefined); }, auction.window_ms);
    auctions.set(auction.auction_id, auction);
    auctionByProduct.set(submission.product_id, auction.auction_id);

    record(correlation, session, 'Bid Submission', submission, { auction_id: auction.auction_id, window_ms: auction.window_ms }, 'Auction opened', 'auction.open', `First bid received — auction ${auction.auction_id} opened for ${submission.product_id} (${auction.window_ms}ms window).`, 200, start, submission.product_id, submission.bid.buyer);
    return publicSnapshot(auction);
  },

  get(auctionId: string): AuctionResult | undefined {
    const auction = auctions.get(auctionId);
    return auction ? publicSnapshot(auction) : undefined;
  },

  async resolveNow(auctionId: string): Promise<AuctionResult | undefined> {
    const auction = auctions.get(auctionId);
    if (!auction) return undefined;
    return resolve(auction);
  },

  async resolveAll(): Promise<void> {
    await Promise.all(Array.from(auctions.values()).map(async (auction) => {
      if (auction.timer) { clearTimeout(auction.timer); auction.timer = null; }
      if (!auction.resolved) await resolve(auction);
    }));
  },

  clear(): void {
    for (const auction of auctions.values()) {
      if (auction.timer) { clearTimeout(auction.timer); auction.timer = null; }
    }
    auctions.clear();
    auctionByProduct.clear();
  },
};
