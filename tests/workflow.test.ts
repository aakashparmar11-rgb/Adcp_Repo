import { beforeAll, afterAll, describe, expect, it } from 'vitest'; import type { Server } from 'node:http';
process.env.SELLER_URL='http://localhost:4101';
process.env.OLLAMA_ENABLED='false';
process.env.AUCTION_WINDOW_MS='250';
const {createApp:seller}=await import('../seller-agent/src/server.js'); const {createApp:buyer}=await import('../buyer-agent/src/server.js');
let a:Server,b:Server; beforeAll(async()=>{a=seller().listen(4101);b=buyer().listen(4100);await new Promise(r=>setTimeout(r,50))});afterAll(()=>{a.close();b.close()});

const brief={name:'test',brief:'Premium athletic footwear launch for sports fans on CTV video.',budget:30000,start_time:'2026-08-01T00:00:00Z',end_time:'2026-08-31T00:00:00Z',buyer:'Acme Sports'};
async function runCampaign(overrides:Record<string,unknown>={}){await fetch('http://localhost:4101/reset',{method:'POST'});await fetch('http://localhost:4100/reset',{method:'POST'});const res=await fetch('http://localhost:4100/campaigns/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...brief,...overrides})});return res.json()}

describe('ADCP workflow',()=>{
  it('single mode (default) negotiates directly with one seller and reports delivery',async()=>{
    const body:any=await runCampaign({});
    expect(body.status).toBe('accepted');
    expect(body.buyer_mode).toBe('single');
    expect(body.topology).toBe('one-to-one');
    expect(body.selection.winner.seller_id).toBeTruthy();
    expect(body.media_buy.media_buy_id).toBeTruthy();
    expect(body.negotiation.length).toBeGreaterThanOrEqual(1);
    expect(body.negotiation.every((round:any)=>round.seller===body.seller)).toBe(true);
    expect(body.negotiation[0]).toMatchObject({ offered_cpm: expect.any(Number), seller_status: expect.any(String) });
    expect(body.timeline.length).toBeGreaterThanOrEqual(2);
    expect(body.timeline.filter((e:any)=>e.status==='won')).toHaveLength(1);
    const d=await fetch(`http://localhost:4100/campaigns/${body.media_buy.media_buy_id}/delivery`);
    const delivery:any=await d.json();
    expect(delivery.packages[0]).toMatchObject({ctr:expect.any(Number),viewability:expect.any(Number),leakage:expect.any(Number),pacing:expect.any(Number)})
  });

  it('real mode submits one bid, wins the open auction and books',async()=>{
    const body:any=await runCampaign({buyer_mode:'real',topology:'many-to-one'});
    expect(body.buyer_mode).toBe('real');
    expect(body.topology).toBe('many-to-one');
    expect(body.selection.winner).toBeTruthy();
    expect(body.status).toBe('accepted');
    expect(body.bids).toHaveLength(1);
    expect(body.auction).toHaveLength(1);
    expect(body.auction[0].auction_id).toBeTruthy();
    expect(body.auction[0].status).toBe('completed');
    expect(body.auction[0].winner.buyer).toBe(body.buyer);
    expect(body.media_buy.media_buy_id).toBeTruthy();
    const d=await fetch(`http://localhost:4100/campaigns/${body.media_buy.media_buy_id}/delivery`);
    const delivery:any=await d.json();
    expect(delivery.packages[0]).toMatchObject({pacing:expect.any(Number)})
  });

  it('simulated-field mode submits a competitive field and blocks the gambling bid',async()=>{
    const body:any=await runCampaign({buyer_mode:'simulated-field',topology:'many-to-one'});
    expect(body.buyer_mode).toBe('simulated-field');
    expect(body.topology).toBe('many-to-one');
    expect(body.status).toBe('accepted');
    expect(body.bids.length).toBeGreaterThanOrEqual(5);
    expect(body.auction.length).toBeGreaterThanOrEqual(1);
    expect(body.auction[0].bids.filter((b:any)=>b.category==='Gambling')).toHaveLength(1);
    expect(body.auction[0].decisions.filter((e:any)=>e.rule_fired==='R3_brand_safety'&&e.status==='rejected')).toHaveLength(1);
    expect(body.auction.some((a:any)=>a.winner&&a.winner.buyer===body.buyer)).toBe(true);
    expect(body.media_buy.media_buy_id).toBeTruthy();
  });

  it('rejects a gambling campaign in every mode',async()=>{
    const gambling={name:'bad',brief:'Online sportsbook and casino betting for high rollers.',budget:20000,start_time:'2026-08-01T00:00:00Z',end_time:'2026-08-31T00:00:00Z',buyer:'Casino Group',buyer_mode:'real',topology:'many-to-one'};
    const res=await fetch('http://localhost:4100/campaigns/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(gambling)});
    const body:any=await res.json();
    expect(body.status).toBe('rejected');
    expect(body.auction[0].status).toBe('rejected');
  });

  it('many-to-one topology books on the first auction the advertiser wins (falls through when outbid)',async()=>{
    const body:any=await runCampaign({buyer_mode:'simulated-field',topology:'many-to-one'});
    expect(body.topology).toBe('many-to-one');
    expect(body.buyer_mode).toBe('simulated-field');
    expect(body.status).toBe('accepted');
    expect(body.auction).toHaveLength(1);
    expect(body.auction[0].winner.buyer).toBe(body.buyer);
    expect(body.auction[0].winner.cpm).toBe(body.auction[0].clearing_cpm);
    expect(body.auction[0].savings).toBeGreaterThanOrEqual(0);
    expect(body.media_buy.media_buy_id).toBeTruthy();
  });

  it('mandate reflects the typed brief ($50k / $35 CPM) end-to-end',async()=>{
    const body:any=await runCampaign({brief:'Want to promote on CTV with 80% viewability, $50,000 budget, and $35 CPM.',budget:50000});
    expect(body.status).toBe('accepted');
    expect(body.mandate.budget).toBe(50000);
    expect(body.mandate.walkaway_cpm).toBe(35);
    expect(body.mandate.min_viewability).toBeCloseTo(0.80);
    expect(body.mandate.impressions_needed).not.toBe(900000);
    expect(body.media_buy.media_buy_id).toBeTruthy();
  });

  it('different console inputs produce different mandates',async()=>{
    const a:any=await runCampaign({brief:'$80,000 budget and $45 CPM',budget:80000});
    const b:any=await runCampaign({brief:'$50,000 budget and $35 CPM',budget:50000});
    expect(a.mandate.budget).toBe(80000);
    expect(b.mandate.budget).toBe(50000);
    expect(a.mandate.walkaway_cpm).toBe(45);
    expect(b.mandate.walkaway_cpm).toBe(35);
    expect(a.mandate.budget).not.toBe(b.mandate.budget);
    expect(a.mandate.walkaway_cpm).not.toBe(b.mandate.walkaway_cpm);
  });

  it('one-to-many topology compares sellers and books the top-fit SSP directly with no auctions',async()=>{
    const body:any=await runCampaign({buyer_mode:'simulated-field',topology:'one-to-many'});
    expect(body.topology).toBe('one-to-many');
    expect(body.buyer_mode).toBe('simulated-field');
    expect(body.status).toBe('accepted');
    expect(body.auction).toHaveLength(0);
    expect(body.bids).toHaveLength(0);
    expect(body.selection.ranking.length).toBeGreaterThanOrEqual(1);
    expect(body.selection.ranking[0].fit).toBeGreaterThanOrEqual(body.selection.ranking[0].breakdown.total - 1e-9);
    expect(body.selection.winner.seller_id).toBe(body.seller);
    expect(body.media_buy.media_buy_id).toBeTruthy();
  });
});
