import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const DATA_DIR = join(process.cwd(), 'data');

function ensureDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

function readJson<T>(filename: string, fallback: T): T {
  ensureDir();
  const filepath = join(DATA_DIR, filename);
  if (!existsSync(filepath)) return fallback;
  try {
    return JSON.parse(readFileSync(filepath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(filename: string, data: unknown): void {
  ensureDir();
  writeFileSync(join(DATA_DIR, filename), JSON.stringify(data, null, 2));
}

// Inventory
const inventoryDefault: Record<string, number> = {
  sports_ctv_prime: 850000,
  news_ott_premium: 1200000,
  finance_display: 1900000,
  retail_dooh: 700000,
  audio_commute: 1500000,
};

export function loadInventory(): Record<string, number> {
  return readJson('inventory.json', { ...inventoryDefault });
}

export function saveInventory(inv: Record<string, number>): void {
  writeJson('inventory.json', inv);
}

export function decrementInventory(productId: string, impressions: number): number {
  const inv = loadInventory();
  const current = inv[productId] ?? 0;
  inv[productId] = Math.max(0, current - impressions);
  saveInventory(inv);
  return inv[productId];
}

export function resetInventory(): void {
  saveInventory({ ...inventoryDefault });
}

// Campaigns / Buys
export interface StoredBuy {
  media_buy_id: string;
  correlation: string;
  session: string;
  product_id: string;
  buyer: string;
  total_budget: number;
  bid_price: number;
  impressions: number;
  created_at: string;
  packages: Array<{ product_id: string; budget: number; bid_price?: number; buyer_ref?: string }>;
}

export function loadBuys(): StoredBuy[] {
  return readJson('campaigns.json', []);
}

export function saveBuy(buy: StoredBuy): void {
  const buys = loadBuys();
  buys.push(buy);
  writeJson('campaigns.json', buys);
}

export function getBuy(mediaBuyId: string): StoredBuy | undefined {
  return loadBuys().find(b => b.media_buy_id === mediaBuyId);
}

export function resetBuys(): void {
  writeJson('campaigns.json', []);
}

// Audit
export interface AuditEntry {
  timestamp: string;
  request_id: string;
  correlation_id: string;
  agent: string;
  task: string;
  payload: unknown;
  response: unknown;
  decision: string;
  latency_ms: number;
}

export function loadAudit(): AuditEntry[] {
  return readJson('audit.json', []);
}

export function saveAudit(entry: AuditEntry): void {
  const audit = loadAudit();
  audit.unshift(entry);
  writeJson('audit.json', audit);
}

export function resetAudit(): void {
  writeJson('audit.json', []);
}
