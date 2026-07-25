import { beforeAll, afterAll, describe, expect, it } from 'vitest'; import type { Server } from 'node:http';
import productsData from '../catalog/products.json' with { type: 'json' };
process.env.SELLER_URL='http://localhost:4101';
process.env.OLLAMA_ENABLED='false';
const {createApp:seller}=await import('../seller-agent/src/server.js'); const {createApp:buyer}=await import('../buyer-agent/src/server.js');
let a:Server,b:Server; beforeAll(async()=>{a=seller().listen(4101);b=buyer().listen(4100);await new Promise(r=>setTimeout(r,50))});afterAll(()=>{a.close();b.close()});
describe('ADCP workflow',()=>{it('discovers, evaluates every buyer, books the revenue winner and reports delivery',async()=>{
  await fetch('http://localhost:4101/reset',{method:'POST'});
  await fetch('http://localhost:4100/reset',{method:'POST'});
  const res=await fetch('http://localhost:4100/campaigns/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'test',brief:'Premium athletic footwear launch for sports fans on CTV video.',budget:30000,start_time:'2026-08-01T00:00:00Z',end_time:'2026-08-31T00:00:00Z'})});
  const body:any=await res.json();
  expect(body.status).toBe('accepted');
  expect(body.selected.product_id).toBe('sports_ctv_prime');
  const floor = (productsData as any[]).find((product) => product.product_id === body.selected.product_id).pricing_options[0].floor_price;
  expect(body.timeline).toHaveLength(body.bids.length);
  expect(body.timeline.filter((entry:any) => entry.rule_fired === 'brand_safety.blocked_category' && entry.status === 'rejected')).toHaveLength(1);
  expect(body.timeline.filter((entry:any) => entry.status === 'walked_away').length).toBeGreaterThanOrEqual(1);
  const winners = body.timeline.filter((entry:any) => entry.status === 'won');
  expect(winners).toHaveLength(1);
  expect(winners[0].cpm).toBeGreaterThanOrEqual(floor);
  expect(winners[0].revenue).toBeGreaterThan(0);
  expect(body.winner).toMatchObject({ status: 'won', buyer: winners[0].buyer });
  const d=await fetch(`http://localhost:4100/campaigns/${body.media_buy.media_buy_id}/delivery`);
  const delivery:any=await d.json();
  expect(delivery.packages[0]).toMatchObject({ctr:expect.any(Number),viewability:expect.any(Number),leakage:expect.any(Number),pacing:expect.any(Number)})
})});
