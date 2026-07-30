import { Mandate, SellerEndpoint, Offer, Ctx } from './types.js';

export const OFFER_WINDOW_MS = 8_000;

function toOffer(sellerId: string, product: any, receivedAt: number): Offer {
  return {
    offer_id: `${sellerId}_${product.product_id}`,
    seller_id: sellerId,
    product_id: product.product_id,
    channel: product.channel.toLowerCase(),
    cpm: product.pricing_options?.[0]?.price ?? product.cpm ?? 0,
    available: product.forecast?.reach ?? product.available ?? 0,
    viewability: product.forecast?.viewability ?? product.viewability ?? 0,
    guaranteed: product.delivery_type === 'guaranteed' || product.guaranteed === true,
    pricing_version: 1,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    received_at: receivedAt,
  };
}

export async function discoverOffers(mandate: Mandate, sellers: SellerEndpoint[], ctx: Ctx): Promise<Offer[]> {
  const startWall = ctx.now();
  const calls = sellers.map(async (s) => {
    try {
      const record = await ctx.fetchAgents(s.agents_url);
      if (!record.channels.map((c: string) => c.toLowerCase()).includes(mandate.channel.toLowerCase())) return [];

      const res = await ctx.mcp.call(s.mcp_url, 'get_products', {
        brief: mandate.brief, channel: mandate.channel,
        flight_start: mandate.flight_start, flight_end: mandate.flight_end,
      });

      return (res.products || []).map((p: any) => toOffer(s.seller_id, p, startWall));
    } catch {
      return [];
    }
  });

  const settled = await Promise.all(calls);
  return settled.flat();
}
