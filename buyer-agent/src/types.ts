export interface Mandate {
  campaign_id: string;
  brief: string;
  channel: string;
  budget: number;
  walkaway_cpm: number;
  min_viewability: number;
  target_cpm: number;
  impressions_needed: number;
  flight_start: string;
  flight_end: string;
}

export interface SellerEndpoint {
  seller_id: string;
  agents_url: string;
  mcp_url: string;
}

export interface Offer {
  offer_id: string;
  seller_id: string;
  product_id: string;
  channel: string;
  cpm: number;
  available: number;
  viewability: number;
  guaranteed: boolean;
  pricing_version: number;
  expires_at: string;
  received_at: number;
}

export type GateResult =
  | { ok: true }
  | { ok: false; reason: string };

export interface FitBreakdown {
  price: number; reach: number; quality: number; terms: number;
  total: number;
  affordable_impressions: number;
}

export interface Selection {
  winner: Offer | undefined;
  fit: number;
  ranking: { seller_id: string; offer_id: string; fit: number; breakdown: FitBreakdown }[];
  rejected: { seller_id: string; reason: string }[];
}

export interface BookResult {
  status: 'booked' | 'no_supply' | 'no_eligible' | 'all_unbookable';
  seller?: string;
  media_buy_id?: string;
  fit?: number;
  rejected?: { seller_id: string; reason: string }[];
  offer?: Offer;
}

export interface Ctx {
  now(): number;
  fetchAgents(url: string): Promise<{ channels: string[] }>;
  mcp: {
    call(baseUrl: string, task: string, body: unknown): Promise<any>;
  };
  audit: {
    write(event: string, data: unknown): Promise<void>;
  };
}
