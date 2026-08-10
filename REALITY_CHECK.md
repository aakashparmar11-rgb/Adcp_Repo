# ADCP POC — What's Real vs What Would Be Real

## What This POC Actually Is

A local, deterministic simulation of an agentic ad marketplace running on your laptop.

**It demonstrates the workflow shape:**
```
Discover → Gate → Score → Select → Auction → Book → Monitor Delivery
```

That's it. It proves the sequencing works — nothing more.

---

## What's Actually Real (works today)

| Aspect | Status |
|---|---|
| Express HTTP servers for buyer/seller | Functional |
| Product catalog ingest (JSON) | Works for local files |
| Rule-based negotiation (floor CPM, brand safety, inventory check) | Deterministic, works |
| Seller auction (evaluate bids → pick winner by max revenue) | Deterministic, works |
| SSE trace streaming to dashboard | Working |
| Ollama integration for text generation | Works, but purely cosmetic |
| Multi-seller discovery via `.well-known/adagents.json` | Working |
| File-based persistence (campaigns, audit logs) | Working |

---

## What's NOT Real (POC shortcuts)

### 1. No Real Ad Server Integration
```
POC:    reads products.json from disk
Real:   connects to GAM, FreeWheel, Magnite, Xandr APIs
```
The catalog is static JSON. Real inventory requires:
- Live availability checks against publisher ad servers
- Real-time pricing (not static floor_price)
- Actual audience segments, not hardcoded geo/channel strings
- Deal/pipeline integration (PMPs, PG deals, open exchange)

### 2. No Real Transactions
```
POC:    creates a JSON record with "media_buy_id"
Real:   requires IO signing, deal ID generation, payment settlement
```
No money changes hands. No invoices, no discrepancy reports, no payment rails.

### 3. No Real Delivery
```
POC:    generateDeliveryMetrics() returns simulated CTR/viewability/pacing
Real:   queries ad server reporting APIs for actual delivery data
```
Every metric in the dashboard is fake — hardcoded defaults or Ollama-generated.

### 4. No Authentication or Identity
```
POC:    no auth at all
Real:   buyer credentials, OAuth, API keys, deal-level permissions
```
Anyone who can reach localhost:4000 can run campaigns. No buyer verification exists.

### 5. No Real LLM Agent Decisions
```
POC:    Ollama generates campaign plans, competitor names, delivery text
Real:   LLM would decide which products to bid on, at what price, whether to accept counters
```
The current codebase has a `planWithLocalLlm()` that generates a plan JSON — but that plan is never used for actual decisions. The gate/score/select pipeline is entirely hardcoded math.

The new `agenticLoop.ts` is a step toward real LLM decisions, but it's still:
- Single-turn (no persistent memory across campaigns)
- No strategic planning (budget allocation, multi-seller strategy)
- No learning from past outcomes

### 6. No Real Multi-Seller Coordination
```
POC:    buyer calls sellers independently, picks best offer
Real:   buyer needs parallel negotiation, deal orchestration, fallback chains
```
The runner-up selection is naive — try ranked list, first that works wins. No simultaneous negotiation, no conditional deals, no package deals across sellers.

### 7. Shared Runtime State (Bug)
```
POC:    both sellers read/write data/inventory.json
Real:   each seller has its own database, never shared
```
This is a bug, not just a simplification. Two sellers overwriting the same file causes data corruption.

### 8. No Replenishment
```
POC:    impressions decrement and stay gone
Real:   new inventory every day, hourly updates, real traffic patterns
```
Once `sports_ctv_prime` hits 0, that product is dead forever until manual reset.

### 9. No Pricing Dynamics
```
POC:    buyer walkaway_cpm is hardcoded to $36
Real:   CPM varies by audience, time of day, season, supply/demand
```
Prices don't change. No auction dynamics beyond "pick max revenue." No second-price auction. No bid shading.

### 10. No Monitoring or Optimization
```
POC:    one-shot campaign, check delivery once
Real:   ongoing optimization, budget reallocation, frequency capping, A/B testing
```
Campaigns run once. No mid-flight optimization, no underdelivery alerts, no budget rebalancing.

---

## What It Actually Takes to Make It Real

### Tier 1 — Fix the POC (days)
- [ ] Separate data files per seller (no shared inventory.json)
- [ ] Add inventory replenishment (daily reset or time-based decay)
- [ ] Make walkaway CPM dynamic based on brief/budget
- [ ] Wire the agentic loop toggle into the dashboard UI
- [ ] Add environment variable for `AGENTIC_MODE` default

### Tier 2 — Real Ad Server Integration (weeks)
- [ ] Replace `products.json` with ad server API integration
  - GAM API for inventory discovery and availability
  - Real floor prices from active deal/line items
- [ ] Replace `generateDeliveryMetrics()` with real reporting API calls
- [ ] Add deal/order creation in ad server via API
- [ ] Implement real authentication (API keys, OAuth)

### Tier 3 — Real Agent Intelligence (weeks)
- [ ] Persistent agent memory (DB-backed conversation history)
- [ ] Multi-round negotiation (LLM decides counter-offer responses)
- [ ] Portfolio optimization (budget allocation across sellers/campaigns)
- [ ] Learning from outcomes (improve bidding strategy over time)
- [ ] Strategic planning (multi-campaign calendar, budget pacing)

### Tier 4 — Production Infrastructure (months)
- [ ] Proper database (Postgres) instead of JSON files
- [ ] MCP/A2A protocol transport using `@adcp/sdk`
- [ ] Monitoring, alerting, observability
- [ ] Load testing and rate limiting
- [ ] Payment/settlement integration
- [ ] Compliance and audit trails
- [ ] Multi-tenant buyer/seller isolation

---

## Bottom Line

**This POC proves a workflow, not a product.** It shows that the discover → negotiate → book → monitor sequence works end-to-end in a local environment. That's valuable for demos and architecture discussions.

But every piece of real data (inventory, pricing, delivery, transactions) is simulated. The agents don't actually think — they follow hardcoded rules with optional LLM text generation on top.

To go from POC to production: replace each simulated component with a real integration, and replace each hardcoded decision with an LLM-powered agent using MCP/A2A tool calls.

**The architecture is sound. The implementations are placeholders.**
