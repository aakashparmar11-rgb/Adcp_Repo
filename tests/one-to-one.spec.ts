import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';

process.env.OLLAMA_ENABLED = 'false';
process.env.SELLER_URLS = 'http://localhost:4211,http://localhost:4212';

const { createApp: createSeller } = await import('../seller-agent/src/server.js');
const { createApp: createBuyer } = await import('../buyer-agent/src/server.js');

let sellerA: Server;
let sellerB: Server;
let buyer: Server;

const brief = {
  name: 'single-seller',
  brief: 'Premium athletic footwear launch for sports fans on CTV video; walkaway CPM $36 and target CPM $24.',
  budget: 30000,
  start_time: '2026-08-01T00:00:00Z',
  end_time: '2026-08-31T00:00:00Z',
  buyer: 'Acme Sports',
  topology: 'one-to-one',
  buyer_mode: 'single',
};

beforeAll(async () => {
  sellerA = createSeller().listen(4211);
  sellerB = createSeller().listen(4212);
  buyer = createBuyer().listen(4210);
  await new Promise((resolve) => setTimeout(resolve, 50));
});

afterAll(() => {
  sellerA.close();
  sellerB.close();
  buyer.close();
});

async function run(seller_id: string, correlation_id: string) {
  const response = await fetch('http://localhost:4210/campaigns/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...brief, seller_id, correlation_id, session_id: 'session-' + correlation_id }),
  });
  return response.json();
}

describe('one-to-one direct seller negotiation', () => {
  it('uses only the explicitly selected seller and exposes counter rounds', async () => {
    const body: any = await run('http://localhost:4211', 'corr-one-a');
    expect(body.status).toBe('accepted');
    expect(body.seller).toBeTruthy();
    expect(body.selection.ranking).toHaveLength(1);
    expect(body.negotiation.length).toBeGreaterThanOrEqual(2);
    expect(body.negotiation[0]).toMatchObject({ seller_status: 'Countered', offered_cpm: 24, counter_cpm: 30 });
    expect(body.negotiation.some((round: any) => round.buyer_response === 'accept')).toBe(true);

    const traces: any[] = await (await fetch('http://localhost:4210/traces?correlation_id=corr-one-a')).json();
    const stages = traces.map((event) => event.stage);
    expect(stages).toContain('Seller Connected');
    expect(stages).toContain('Bid Submitted');
    expect(stages).toContain('Seller Evaluation');
    expect(stages).toContain('Buyer Response');
    expect(stages).toContain('Final Outcome');
  });

  it('different seller_id values produce different direct connections', async () => {
    const first: any = await run('http://localhost:4211', 'corr-one-b');
    const second: any = await run('http://localhost:4212', 'corr-one-c');
    expect(first.selection.ranking).toHaveLength(1);
    expect(second.selection.ranking).toHaveLength(1);
    expect(first.seller_url).toBe('http://localhost:4211');
    expect(second.seller_url).toBe('http://localhost:4212');
  });
});
