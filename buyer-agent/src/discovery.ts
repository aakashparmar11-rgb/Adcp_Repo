import type { Product } from '@poc/shared';

export const OFFER_WINDOW_MS = Number(process.env.OFFER_WINDOW_MS || 5000);

export interface DiscoveryResult {
  sellerUrl: string;
  products: Product[];
  name: string;
  silent: boolean;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/**
 * Bounded discovery (B1): every seller gets exactly OFFER_WINDOW_MS to answer.
 * A seller that hangs, errors, or returns no manifest is reported back as
 * `silent` rather than blocking or failing the whole campaign.
 */
export async function discoverSellers(
  sellerUrls: string[],
  call: (task: string, body: unknown, correlation: string, session: string, product: string, sellerUrl?: string) => Promise<unknown>,
  brief: string,
  account: unknown,
  brandInfo: unknown,
  correlation: string,
  session: string,
): Promise<DiscoveryResult[]> {
  const results = await Promise.all(sellerUrls.map(async (sellerUrl) => {
    try {
      const manifestRes = await withTimeout(
        fetch(`${sellerUrl}/.well-known/adagents.json`),
        OFFER_WINDOW_MS,
        `${sellerUrl} manifest`,
      );
      const manifest = await manifestRes.json();
      const agent = manifest.adagents?.find(
        (c: { protocol: string; capabilities: string[] }) => c.protocol === 'adcp' && c.capabilities.includes('get_products'),
      );
      if (!agent) return { sellerUrl, products: [] as Product[], name: manifest.adagents?.[0]?.name || sellerUrl, silent: true };

      const discovery = await withTimeout(
        call('get_products', { buying_mode: 'brief', brief, account, brand: brandInfo }, correlation, session, 'catalog', sellerUrl),
        OFFER_WINDOW_MS,
        `${sellerUrl} get_products`,
      ) as { products?: Product[] };

      return { sellerUrl, products: discovery.products || [], name: manifest.adagents?.[0]?.name || sellerUrl, silent: false };
    } catch {
      return { sellerUrl, products: [] as Product[], name: sellerUrl, silent: true };
    }
  }));

  return results;
}
