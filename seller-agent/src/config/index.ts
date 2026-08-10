import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export interface PublisherConfig {
  floor_cpm: number; currency: string;
  safety_buffer_pct: number; hold_ttl_ms: number; clearing_window_ms: number;
  price_headroom: number; price_tick: number;
  max_rounds: number; max_concurrent_holds: number; sov_cap: number;
  blocked_categories: string[]; excluded_advertisers: string[];
  exclusivity: Record<string, string>;
  weights: { price: number; revenue: number; fill: number; flight: number;
             quality: number; creative: number; fairness: number };
}

let cached: PublisherConfig | null = null;

export function loadConfig(): PublisherConfig {
  if (cached) return cached;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const p = process.env.PUBLISHER_CONFIG || path.join(here, 'publisher.json');
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8')) as PublisherConfig;

  const sum = Object.values(cfg.weights).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-9)
    throw new Error(`publisher.json weights must sum to 1.00, got ${sum}`);
  if (cfg.floor_cpm <= 0) throw new Error('floor_cpm must be positive');
  if (cfg.hold_ttl_ms <= cfg.clearing_window_ms)
    throw new Error('hold_ttl_ms must exceed clearing_window_ms');

  cfg.blocked_categories = cfg.blocked_categories.map(s => s.toLowerCase());
  cfg.excluded_advertisers = cfg.excluded_advertisers.map(s => s.toLowerCase());

  cached = cfg;
  return cfg;
}
