import { InventoryLedger, Hold } from './domain/types.js';
import { loadConfig } from './config/index.js';

export function available(
  ledger: InventoryLedger, holds: Hold[], now: number
): number {
  const cfg = loadConfig();
  const held = holds
    .filter(h => h.product_id === ledger.product_id
              && h.window_key === ledger.window_key
              && h.status === 'active'
              && h.expires_at > now)
    .reduce((s, h) => s + h.impressions, 0);

  const buffer = Math.ceil(ledger.forecast_supply * cfg.safety_buffer_pct);

  return Math.max(0,
    ledger.forecast_supply
    - ledger.guaranteed_committed
    - ledger.sold
    - held
    - buffer);
}

export function availableExcluding(
  ledger: InventoryLedger, holds: Hold[], excludeHoldId: string, now: number
): number {
  return available(ledger, holds.filter(h => h.hold_id !== excludeHoldId), now);
}
