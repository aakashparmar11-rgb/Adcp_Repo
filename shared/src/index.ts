import { z } from 'zod';
export const CampaignBrief = z.object({ name:z.string().min(2), brief:z.string().min(10), budget:z.number().positive(), start_time:z.string(), end_time:z.string(), approval_required:z.boolean().default(false) });
export type CampaignBrief = z.infer<typeof CampaignBrief>;
export type Product = { product_id:string; name:string; description:string; channel:string; audience:string; geo:string; format_ids:string[]; delivery_type:'guaranteed'|'non_guaranteed'; pricing_options:{pricing_option_id:string; pricing_model:'cpm'; price:number; floor_price:number}[]; forecast:{reach:number; ctr:number; viewability:number}; availability:string };
export type PackageRequest = { buyer_ref?:string; product_id:string; budget:number; pricing_option_id:string; bid_price?:number };
export type Buy = { media_buy_id:string; status:'accepted'|'rejected'|'expired'; packages:PackageRequest[]; total_budget:number; created_at:string; rounds:number; counter_offer?:number };
export type Audit = { timestamp:string; request_id:string; correlation_id:string; agent:'buyer'|'seller'; task:string; payload:unknown; response:unknown; decision:string; latency_ms:number };
export type BuyerBid = { buyer:string; category:string; cpm:number; impressions:number; timestamp?:string };
export type BidDecision = { buyer:string; category:string; cpm:number; impressions:number; status:'rejected'|'countered'|'eligible'|'walked_away'|'won'|'lost'; http_status:number; decision:string; rule_fired:string; reason:string; counter_cpm?:number; revenue?:number; timestamp:string };
export type TraceEvent = { trace_id:string; correlation_id:string; session_id:string; buyer?:string; product:string; stage:string; service:string; timestamp:string; latency_ms:number; request:unknown; response:unknown; decision:string; rule_fired:string; reason:string; status:number };
export const id = (prefix:string) => `${prefix}_${crypto.randomUUID().slice(0,8)}`;
export * from './dataStore.js';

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
