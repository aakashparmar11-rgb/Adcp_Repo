import { describe, expect, it } from 'vitest';
import { commitAtomic, type CommitDeps } from '../seller-agent/src/commit.js';
import type { Bid, Hold, InventoryLedger } from '../seller-agent/src/domain/types.js';

const NOW = Date.UTC(2026, 7, 1);

function makeBid(overrides: Partial<Bid> = {}): Bid {
  return {
    bid_id: 'bid_1', buyer_id: 'Acme Sports', product_id: 'p1', window_key: '2026-08',
    cpm: 30, impressions: 100_000, category: 'Apparel',
    advertiser_domain: 'acmesports.example', brand_vertical: 'apparel',
    flight_demand_index: 0.3, creative_formats: ['video_30s'], received_at: NOW,
    ...overrides,
  };
}

function makeLedger(overrides: Partial<InventoryLedger> = {}): InventoryLedger {
  return {
    product_id: 'p1', window_key: '2026-08', forecast_supply: 1_000_000,
    guaranteed_committed: 0, sold: 100_000, version: 0, ...overrides,
  };
}

function makeHold(overrides: Partial<Hold> = {}): Hold {
  return {
    hold_id: 'hold_1', product_id: 'p1', window_key: '2026-08', buyer_id: 'Acme Sports',
    impressions: 100_000, quoted_cpm: 30, pricing_version: 1,
    created_at: NOW - 1000, expires_at: NOW + 600_000, status: 'active', ...overrides,
  };
}

function harness(ledger: InventoryLedger, holds: Hold[], tweak?: (deps: Partial<CommitDeps>) => void) {
  let current = { ...ledger };
  let holdList = holds.map(h => ({ ...h }));
  const converted: string[] = [];
  let mediaBuyId = 0;
  const deps: CommitDeps = {
    getLedger: async () => ({ ...current }),
    getHolds: async () => holdList,
    updateLedger: async (next, ifVersion) => {
      if (current.version !== ifVersion) return false;
      current = next;
      return true;
    },
    convertHold: async (holdId) => {
      converted.push(holdId);
      holdList = holdList.map(h => h.hold_id === holdId ? { ...h, status: 'converted' as const } : h);
    },
    currentPricingVersion: async () => 1,
    newMediaBuyId: () => `buy_${++mediaBuyId}`,
    audit: async () => undefined,
    now: () => NOW,
  };
  if (tweak) tweak(deps);
  return { deps, current: () => current, set: (l: InventoryLedger) => { current = l; }, holdList: () => holdList, converted };
}

describe('commitAtomic — CAS commit with genuine async version check', () => {
  it('commits without a hold: bumps sold and version, returns a media_buy_id', async () => {
    const h = harness(makeLedger(), []);
    const res = await commitAtomic(makeBid(), 30, h.deps);

    expect(res).toEqual({ ok: true, media_buy_id: 'buy_1', clearing_cpm: 30 });
    const l = h.current();
    expect(l.sold).toBe(200_000);
    expect(l.version).toBe(1);
  });

  it('commits with an active hold and converts it, excluding the own hold from availability', async () => {
    const hold = makeHold({ impressions: 100_000 });
    const ledger = makeLedger({ sold: 500_000 });
    const h = harness(ledger, [hold]);

    // avail excluding own hold = 1,000,000 - 500,000 - 0 - 50,000(buffer) = 450,000
    const res = await commitAtomic(makeBid({ impressions: 400_000, hold_id: hold.hold_id }), 30, h.deps);

    expect(res.ok).toBe(true);
    expect(h.converted).toEqual([hold.hold_id]);
    expect(h.holdList().find(x => x.hold_id === hold.hold_id)?.status).toBe('converted');
    expect(h.current().sold).toBe(900_000);
  });

  it('retries once on a version conflict and succeeds on the fresh read', async () => {
    let calls = 0;
    const h = harness(makeLedger(), [], (deps) => {
      deps.updateLedger = async (next, ifVersion) => {
        calls++;
        if (calls === 1) return false;               // simulated concurrent writer won
        if (h.current().version !== ifVersion) return false;
        h.set(next);
        return true;
      };
    });
    const res = await commitAtomic(makeBid(), 30, h.deps);

    expect(res).toMatchObject({ ok: true, media_buy_id: 'buy_1', clearing_cpm: 30 });
    expect(calls).toBe(2);                           // one conflict + one successful CAS
    expect(h.current().sold).toBe(200_000);
    expect(h.current().version).toBe(1);
  });

  it('returns version_conflict when the CAS keeps failing', async () => {
    const h = harness(makeLedger(), [], (deps) => {
      deps.updateLedger = async () => false;
    });
    const res = await commitAtomic(makeBid(), 30, h.deps);
    expect(res).toMatchObject({ ok: false, reason: 'version_conflict' });
  });

  it('returns insufficient when availability cannot cover the bid', async () => {
    const h = harness(makeLedger({ sold: 980_000 }), []); // avail = 1,000,000 - 980,000 - 50,000 = -30,000
    const res = await commitAtomic(makeBid(), 30, h.deps);
    expect(res).toMatchObject({ ok: false, reason: 'insufficient' });
  });

  it('returns hold_expired for an expired hold', async () => {
    const h = harness(makeLedger(), [makeHold({ expires_at: NOW - 1 })]);
    const res = await commitAtomic(makeBid({ hold_id: 'hold_1' }), 30, h.deps);
    expect(res).toMatchObject({ ok: false, reason: 'hold_expired' });
  });

  it('returns stale_pricing when the hold carries an old pricing version', async () => {
    const h = harness(makeLedger(), [makeHold({ pricing_version: 0 })], (deps) => {
      deps.currentPricingVersion = async () => 1;
    });
    const res = await commitAtomic(makeBid({ hold_id: 'hold_1' }), 30, h.deps);
    expect(res).toMatchObject({ ok: false, reason: 'stale_pricing' });
  });
});
