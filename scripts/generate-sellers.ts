/**
 * Generates randomized seller catalogs using Ollama.
 * Each seller gets a unique company name, theme, and realistic ad inventory.
 *
 * MANDATE-AWARE: the generator takes the buyer mandate's feasible band
 * (walkaway_cpm, target_cpm, min_viewability, channel, budget) as inputs and
 * GUARANTEES at least one product per catalog is deliberately priced/qualified
 * inside that band — so a demo run always has an eligible candidate to bid on.
 *
 * Usage: npx tsx scripts/generate-sellers.ts [count] [--walkaway 40] [--target 34]
 *        [--min-viewability 0.70] [--channel "Sports CTV"] [--budget 30000]
 */
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'fs';
import { join } from 'path';

const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
const ollamaModel = process.env.OLLAMA_MODEL || 'llama3.1';
const args = process.argv.slice(2);
const count = parseInt(args.find((a) => /^\d+$/.test(a)) || '4', 10);
const flag = (name: string, def: number) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : def;
};
const stringFlag = (name: string, def: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const MANDATE = {
  channel: stringFlag('--channel', 'Sports CTV'),
  walkaway_cpm: flag('--walkaway', 36),
  target_cpm: flag('--target', 32),
  min_viewability: flag('--min-viewability', 0.70),
  budget: flag('--budget', 30000),
};
const outDir = join(import.meta.dirname || process.cwd(), '../catalog/generated');

const SELLER_THEMES = [
  { type: 'Premium Sports Network', audience: 'Sports fans 18-49', geo: 'US national', channels: ['Sports CTV', 'Sports Mobile', 'Sports Display'] },
  { type: 'Digital News Publisher', audience: 'Affluent news readers 25-65', geo: 'US + EU', channels: ['News OTT', 'News Display', 'News Native'] },
  { type: 'Gaming & Entertainment Hub', audience: 'Gamers and entertainment enthusiasts 16-35', geo: 'Global', channels: ['Gaming CTV', 'Gaming Display', 'Gaming Mobile'] },
  { type: 'Travel & Lifestyle Platform', audience: 'Frequent travelers and lifestyle seekers 25-55', geo: 'US + EU + APAC', channels: ['Travel Display', 'Travel Native', 'Travel Video'] },
  { type: 'Health & Wellness Network', audience: 'Health-conscious adults 25-60', geo: 'US national', channels: ['Health Native', 'Health Display', 'Health Audio'] },
  { type: 'Finance & Business Media', audience: 'Finance professionals and investors 30-65', geo: 'US + UK', channels: ['Finance Display', 'Finance Video', 'Finance Native'] },
  { type: 'Tech & Innovation Publisher', audience: 'Tech enthusiasts and decision makers 22-50', geo: 'Global', channels: ['Tech Display', 'Tech Video', 'Tech Native'] },
  { type: 'Auto & Motors Network', audience: 'Auto enthusiasts and buyers 25-60', geo: 'US + EU', channels: ['Auto CTV', 'Auto Display', 'Auto Mobile'] },
  { type: 'Fashion & Beauty Platform', audience: 'Fashion-forward consumers 18-45', geo: 'US + EU', channels: ['Fashion Display', 'Fashion Video', 'Fashion Native'] },
  { type: 'Food & Dining Network', audience: 'Food enthusiasts and diners 21-55', geo: 'US national', channels: ['Food Display', 'Food Mobile', 'Food DOOH'] },
];

async function generateCatalog(theme: typeof SELLER_THEMES[0]): Promise<{ name: string; catalog: unknown[] }> {
  const prompt = `Generate a realistic programmatic ad inventory catalog for a "${theme.type}" media company.

Company audience: ${theme.audience}
Geography: ${theme.geo}
Channels: ${theme.channels.join(', ')}

Return ONLY a valid JSON object with exactly these keys:
- "company_name": string (a realistic-sounding media company name, 2-3 words)
- "products": array of 3-5 product objects

Each product must have exactly:
- "product_id": string (snake_case, 3-4 words like "premium_sports_ctv")
- "name": string (marketing name like "Prime Sports CTV")
- "description": string (1 sentence describing the inventory)
- "channel": string (one of: ${theme.channels.join(', ')})
- "audience": string (target audience)
- "geo": string (geography)
- "format_ids": array of strings (from: video_15s, video_30s, display_300x250, display_728x90, native, audio_30s, dooh_10s)
- "delivery_type": "guaranteed" or "non_guaranteed"
- "pricing_options": array with one object containing: pricing_option_id ("cpm_standard"), pricing_model ("cpm"), price (number, realistic CPM $10-$50), floor_price (number, 80-90% of price)
- "forecast": object with: reach (number 200000-3000000), ctr (number 0.002-0.015), viewability (number 0.85-0.99)
- "availability": "Available"

Make prices realistic for the channel type. CTV/video is premium ($25-50), display is mid ($12-25), mobile/native is lower ($8-18), audio/DOOH is varied ($10-30).

AT LEAST ONE product MUST be inside this buyer mandate's feasible band:
- channel: "${MANDATE.channel}" exactly
- price: at or below $${MANDATE.walkaway_cpm} CPM (ideally near target $${MANDATE.target_cpm})
- forecast.viewability: at or above ${Math.round(MANDATE.min_viewability * 100)}%

Do NOT include any text before or after the JSON.
Do NOT use markdown fences.`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      let response: Response;
      try {
        response = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: ollamaModel, prompt, stream: false, format: 'json', options: { temperature: 0.7 } }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) throw new Error(`Ollama returned ${response.status}`);
      const data = (await response.json()) as { response?: string };
      const text = data.response || '{}';
      const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonStr = fenced?.[1] || text.match(/\{[\s\S]*\}/)?.[0] || text;
      const parsed = JSON.parse(jsonStr);
      if (parsed.company_name && Array.isArray(parsed.products) && parsed.products.length > 0) {
        return { name: parsed.company_name, catalog: parsed.products };
      }
    } catch (err) {
      console.error(`  Attempt ${attempt + 1} failed for ${theme.type}:`, err instanceof Error ? err.message : err);
    }
  }
  // Fallback: generate a deterministic catalog
  return generateFallback(theme);
}

/**
 * Guarantee the catalog is mandate-aware: force the first product into the
 * feasible band (price ≤ walkaway, viewability ≥ min, channel = mandate), so
 * every generated catalog exposes at least one candidate a run can actually
 * clear and book against. Everything else stays as generated.
 */
function constrainCatalogToMandate(catalog: unknown[]): void {
  const target = catalog[0] as {
    channel: string;
    pricing_options: { price: number; floor_price: number }[];
    forecast: { viewability: number };
  };
  if (!target) return;
  const price = Number(target.pricing_options?.[0]?.price) || 0;
  const cap = Math.max(10, MANDATE.walkaway_cpm - 1);
  const constrainedPrice = Math.max(10, Math.min(price || cap, cap));
  target.pricing_options[0].price = Number(constrainedPrice.toFixed(2));
  target.pricing_options[0].floor_price = Number((constrainedPrice * 0.9).toFixed(2));
  target.forecast.viewability = Math.max(
    Number(target.forecast.viewability) || 0,
    Math.min(0.99, MANDATE.min_viewability + 0.10),
  );
  target.channel = MANDATE.channel;
}

function generateFallback(theme: typeof SELLER_THEMES[0]): { name: string; catalog: unknown[] } {
  const names = ['Apex', 'Vertex', 'Pulse', 'Quantum', 'Cobalt', 'Silverline', 'Northline', 'Bright', 'Iron', 'Cedar'];
  const suffixes = ['Media', 'Digital', 'Networks', 'Publishing', 'Studios'];
  const companyName = `${names[Math.floor(Math.random() * names.length)]} ${suffixes[Math.floor(Math.random() * suffixes.length)]}`;
  const products = theme.channels.map((channel, i) => ({
    product_id: `${theme.type.toLowerCase().replace(/[^a-z]+/g, '_').slice(0, 20)}_${i}`,
    name: `${channel} Premium`,
    description: `Premium ${channel.toLowerCase()} inventory for ${theme.audience.toLowerCase()}.`,
    channel,
    audience: theme.audience,
    geo: theme.geo,
    format_ids: channel.includes('Video') || channel.includes('CTV') || channel.includes('OTT') ? ['video_30s'] : channel.includes('Audio') ? ['audio_30s'] : channel.includes('DOOH') ? ['dooh_10s'] : ['display_300x250', 'native'],
    delivery_type: i === 0 ? 'guaranteed' : 'non_guaranteed',
    pricing_options: [{ pricing_option_id: 'cpm_standard', pricing_model: 'cpm', price: 15 + i * 5, floor_price: 12 + i * 4 }],
    forecast: { reach: 500000 + i * 300000, ctr: 0.005 + i * 0.001, viewability: 0.90 + i * 0.02 },
    availability: 'Available',
  }));
  return { name: companyName, catalog: products };
}

async function main() {
  console.log(`Generating ${count} seller catalogs using Ollama (${ollamaModel})...`);
  console.log(`Feasible band (mandate-aware): channel="${MANDATE.channel}" price ≤ $${MANDATE.walkaway_cpm} (target $${MANDATE.target_cpm}), viewability ≥ ${MANDATE.min_viewability}\n`);

  // Persist with timestamp
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runDir = join(outDir, `run_${timestamp}`);
  mkdirSync(runDir, { recursive: true });

  const manifest: { name: string; port: number; catalog_file: string }[] = [];
  const themes = [...SELLER_THEMES].sort(() => Math.random() - 0.5).slice(0, count);

  for (let i = 0; i < count; i++) {
    const theme = themes[i];
    const port = 4001 + i;
    console.log(`[${i + 1}/${count}] ${theme.type} → port ${port}...`);

    const { name, catalog } = await generateCatalog(theme);
    constrainCatalogToMandate(catalog);
    const filename = `seller_${i + 1}_${port}.json`;
    const filepath = join(runDir, filename);
    writeFileSync(filepath, JSON.stringify(catalog, null, 2));

    manifest.push({ name, port, catalog_file: filepath });
    console.log(`  ✓ ${name} — ${catalog.length} products → ${filename}\n`);
  }

  // Symlink latest run
  const latestLink = join(outDir, 'latest');
  if (existsSync(latestLink)) rmSync(latestLink, { recursive: true });
  try { mkdirSync(outDir, { recursive: true }); } catch {}
  writeFileSync(latestLink, timestamp);

  // Write manifest to run dir and as current
  const manifestPath = join(runDir, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const currentManifest = join(outDir, 'manifest.json');
  writeFileSync(currentManifest, JSON.stringify(manifest, null, 2));
  console.log(`Manifest written to ${manifestPath}`);
  console.log(`Previous runs preserved in ${outDir}`);
  console.log(`\nSeller URLs: ${manifest.map((s) => `http://localhost:${s.port}`).join(', ')}`);
}

main().catch(console.error);
