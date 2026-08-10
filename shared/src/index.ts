import { z } from 'zod';
export const BuyerMode = z.enum(['single', 'simulated-field', 'real']);
export type BuyerMode = z.infer<typeof BuyerMode>;
export const Topology = z.enum(['one-to-one', 'many-to-one', 'one-to-many']);
export type Topology = z.infer<typeof Topology>;
export const CampaignBrief = z.object({ name:z.string().min(2), brief:z.string().min(10), budget:z.number().positive().optional(), start_time:z.string(), end_time:z.string(), approval_required:z.boolean().default(false), buyer:z.string().optional(), buyer_mode:BuyerMode.default('single'), topology:Topology.optional(), seller_id:z.string().min(1).optional(), seller_name:z.string().min(1).optional(), correlation_id:z.string().min(1).optional(), session_id:z.string().min(1).optional() });
export type CampaignBrief = z.infer<typeof CampaignBrief>;
export type Product = { product_id:string; seller_name?:string; name:string; description:string; channel:string; audience:string; geo:string; format_ids:string[]; delivery_type:'guaranteed'|'non_guaranteed'; pricing_options:{pricing_option_id:string; pricing_model:'cpm'; price:number; floor_price:number}[]; forecast:{reach:number; ctr:number; viewability:number}; availability:string };
export type PackageRequest = { buyer_ref?:string; product_id:string; budget:number; pricing_option_id:string; bid_price?:number };
export type Buy = { media_buy_id:string; status:'accepted'|'rejected'|'expired'; packages:PackageRequest[]; total_budget:number; created_at:string; rounds:number; counter_offer?:number };
export type Audit = { timestamp:string; request_id:string; correlation_id:string; agent:'buyer'|'seller'; task:string; payload:unknown; response:unknown; decision:string; latency_ms:number };
export type BuyerBid = { buyer:string; category:string; cpm:number; impressions:number; timestamp?:string; flight_demand_index?:number; creative_formats?:string[] };
export type BidDecision = { buyer:string; category:string; cpm:number; impressions:number; status:'rejected'|'countered'|'eligible'|'walked_away'|'won'|'lost'; http_status:number; decision:string; rule_fired:string; reason:string; counter_cpm?:number; counter_impressions?:number; revenue?:number; timestamp:string };
export type AuctionSubmission = { product_id:string; bid:BuyerBid; packages?:PackageRequest[]; start_time?:string; end_time?:string; rounds?:number };
export type AuctionResult = { auction_id:string; status:'pending'|'completed'|'rejected'; product_id:string; product_name?:string; bids:BuyerBid[]; decisions:BidDecision[]; winner?:BidDecision; media_buy?:Buy; created_at:string; resolved_at?:string; window_ms:number; ranking?:{buyer_id:string; cpm:number; impressions:number; score:number; breakdown:unknown; outcome:string}[]; clearing_cpm?:number; savings?:number };
export type TraceEvent = { trace_id:string; correlation_id:string; session_id:string; buyer?:string; product:string; stage:string; service:string; timestamp:string; latency_ms:number; request:unknown; response:unknown; decision:string; rule_fired:string; reason:string; status:number };
export const id = (prefix:string) => `${prefix}_${crypto.randomUUID().slice(0,8)}`;
export * from './dataStore.js';
export * from './llmClient.js';

export class DecisionLogger {
  readonly events: TraceEvent[] = [];
  record(input: Omit<TraceEvent, 'trace_id' | 'timestamp'> & Partial<Pick<TraceEvent, 'trace_id' | 'timestamp'>>) {
    const event: TraceEvent = { trace_id: input.trace_id || id('trace'), timestamp: input.timestamp || new Date().toISOString(), ...input };
    this.events.unshift(event);
    return event;
  }
  list(correlation?: string) { return correlation ? this.events.filter((event) => event.correlation_id === correlation) : this.events; }
  clear() { this.events.length = 0; }
}
