export interface InventoryLedger {
  product_id: string;
  window_key: string;            // '2026-08'
  forecast_supply: number;
  guaranteed_committed: number;  // PG deals — off the top, untouchable
  sold: number;                  // non-guaranteed already committed
  version: number;               // optimistic-concurrency token — CAS on this
}

export interface Hold {
  hold_id: string;
  product_id: string;
  window_key: string;
  buyer_id: string;
  impressions: number;
  quoted_cpm: number;
  pricing_version: number;
  created_at: number;            // epoch ms — also the FCFS tiebreak
  expires_at: number;
  status: 'active' | 'converted' | 'released' | 'expired';
}

export interface Bid {
  bid_id: string;
  idempotency_key?: string;
  buyer_id: string;
  hold_id?: string;
  product_id: string;
  window_key: string;
  cpm: number;
  impressions: number;
  category: string;              // brand-safety check
  advertiser_domain: string;
  brand_vertical: string;        // competitive separation
  flight_demand_index: number;   // 0..1 for the requested dates
  creative_formats: string[];
  expires_at?: string;
  received_at: number;
}

/** Seller-held reputation. NEVER populated from the bid payload. */
export interface BuyerProfile {
  buyer_id: string;
  account_tier: number;          // 0..1 strategic value
  payment_score: number;         // 0..1 settlement history
  credit_limit: number;
  outstanding_exposure: number;
  win_rate_30d: number;          // 0..1 — drives fairness
  abandoned_holds_30d: number;   // penalises reserve-and-shop
}

export const DEFAULT_PROFILE = (buyer_id: string): BuyerProfile => ({
  buyer_id, account_tier: 0.5, payment_score: 0.5,
  credit_limit: Number.MAX_SAFE_INTEGER, outstanding_exposure: 0,
  win_rate_30d: 0.5, abandoned_holds_30d: 0
});

export type GateResult =
  | { kind: 'pass' }
  | { kind: 'eliminate'; rule: string; reason: string }
  | { kind: 'counter'; rule: string; counter_cpm?: number;
      counter_impressions?: number; reason: string };

export interface ScoreBreakdown {
  price: number; revenue: number; fill: number; flight: number;
  quality: number; creative: number; fairness: number;
  total: number;
}

export interface Candidate {
  bid: Bid;
  profile: BuyerProfile;
  score: ScoreBreakdown;
}
