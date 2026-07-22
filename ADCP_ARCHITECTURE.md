# ADCP Agentic Inventory Gateway Architecture

## 1. What We Are Making

We are building an AdCP-compliant sales agent for publishers, SSPs, CTV sellers, or ad networks.

The goal is simple:

> Make ad inventory discoverable, negotiable, bookable, and monitorable by AI buyer agents through the Ad Context Protocol.

In practical terms, this means the system exposes a seller's inventory as structured AdCP tasks over MCP first, with A2A support as a later extension. Buyer agents can ask what inventory exists, check rules and pricing, create a media buy, and monitor delivery without a human sales ops person manually translating every request.

## 2. Why This Architecture Exists

Traditional programmatic systems are built for DSPs, SSPs, ad servers, and human operators. Agentic buying needs a cleaner machine interface.

AdCP provides that interface:

- Buyer agents need standard ways to discover inventory and create buys.
- Sellers need guardrails for floor price, brand safety, eligibility, pacing, and audit.
- Agencies and advertisers need proof that the transaction happened according to policy.
- Publishers and SSPs need a fast path to become "agent-buyable" without rebuilding their entire ad stack.

This gateway sits between buyer agents and existing seller systems.

## 3. High-Level Architecture

```text
Buyer Agent / Agency Agent / Media Orchestrator
                     |
                     | MCP or A2A
                     v
          ADCP Sales Agent Endpoint
                     |
        +------------+-------------+
        |                          |
        v                          v
 Capability + Policy Layer     Workflow Layer
        |                          |
        v                          v
 Inventory Catalog           Media Buy Engine
        |                          |
        v                          v
 Pricing / Brand Safety      Order + Deal Adapter
        |                          |
        +------------+-------------+
                     |
                     v
       Publisher / SSP / Ad Server Systems
                     |
                     v
      Delivery Monitor + Audit Trail + Reports
```

## 4. Core Components

### 4.1 Buyer Agent

The buyer agent represents an advertiser, agency, or media orchestration platform. It sends natural-language or structured campaign intent, such as:

- Target audience.
- Budget.
- Dates.
- Geography.
- Channel.
- Brand safety requirements.
- Desired outcomes.

The buyer agent does not directly query the publisher database. It calls the seller's AdCP tasks.

### 4.2 ADCP Sales Agent

This is the main hackathon build.

It exposes the seller's capabilities through AdCP-compatible tasks. It is not just a chatbot. It is a protocol server that receives structured task calls, validates them, applies business rules, and talks to seller systems.

Minimum tasks:

- `get_adcp_capabilities`: tells buyer agents what this seller endpoint supports.
- `get_products`: returns available ad products and inventory packages.
- `create_media_buy`: creates a proposed or booked media buy.
- `get_media_buy_delivery`: returns delivery, pacing, spend, and leakage signals.

Nice-to-have tasks:

- `update_media_buy`: changes budget, dates, targeting, or status.
- `list_accounts`: lists authorized buyer or agency accounts.
- `sync_accounts`: maps buyer identity to seller-side account IDs.
- `build_creative` or `preview_creative`: validates creative fit if creative support is included.

### 4.3 Capability Registry

The capability registry tells the outside world what the agent can do.

It returns:

- Supported AdCP version.
- Supported tasks.
- Supported media channels.
- Supported buying modes.
- Required authentication.
- Required fields for each task.
- Contact and escalation metadata.

This is the first task buyer agents call because they need to know how to interact safely with the seller.

### 4.4 Inventory Catalog

The inventory catalog is the normalized view of sellable media.

It can be backed by:

- Publisher CMS metadata.
- SSP inventory.
- Ad server placements.
- Direct-sold packages.
- CTV or video inventory.
- Sponsored content inventory.
- Audience or contextual segments.

Each product should include:

- Product ID.
- Name.
- Description.
- Channel.
- Format.
- Available dates.
- Floor price.
- Estimated reach.
- Targeting options.
- Brand safety constraints.
- Creative requirements.
- Booking rules.

### 4.5 Policy And Guardrail Engine

This is where the system protects seller revenue and reputation.

It checks:

- Floor price.
- Minimum spend.
- Allowed advertiser categories.
- Blocked brands or competitors.
- Geo and audience restrictions.
- Inventory availability.
- Creative format compatibility.
- Frequency, pacing, and date constraints.
- Publisher-specific brand safety rules.

The agent should never create a buy only because the buyer agent asked nicely. It must pass policy first.

### 4.6 Pricing And Negotiation Layer

This layer calculates whether a proposed buy is acceptable.

It can support:

- Fixed CPM.
- Floor-price validation.
- Package-level pricing.
- Volume discounts.
- Preferred deal pricing.
- Human approval for below-floor or sensitive requests.

For the hackathon, start with deterministic rules:

```text
if proposed_cpm >= floor_cpm
and budget >= minimum_budget
and advertiser_category is allowed
and requested_dates have availability
then approve or reserve
else return structured rejection reason
```

### 4.7 Media Buy Engine

The media buy engine turns a valid request into an internal order, deal, or reservation.

It handles:

- Draft media buy creation.
- Approval status.
- Booking ID generation.
- Budget and date storage.
- Targeting and product mapping.
- Deal or order handoff to downstream systems.

For the demo, this can create an internal mock order. For production, it integrates with GAM, FreeWheel, Magnite, PubMatic, OpenDirect, Deals API, or a publisher's direct sales system.

### 4.8 Delivery Monitor

The delivery monitor catches revenue leakage after the buy is created.

It tracks:

- Impressions booked.
- Impressions delivered.
- Spend.
- Pacing.
- Under-delivery.
- Over-delivery.
- Line item status.
- Rejected creatives.
- Missing deal activation.
- Lost inventory opportunity.

It gives the hackathon pitch a strong business hook: the system does not only book inventory; it watches whether money leaks out after booking.

### 4.9 Audit Trail

Every important action should be recorded.

Audit events:

- Capability request.
- Product search.
- Pricing decision.
- Policy rejection.
- Media buy creation.
- Human approval.
- Delivery status change.
- Integration failure.
- Report export.

Each event should store:

- Timestamp.
- Buyer identity.
- Seller identity.
- Task name.
- Request ID.
- Input summary.
- Decision.
- Reason.
- Linked media buy ID.

### 4.10 Admin Console

The admin console is used by seller operators.

MVP screens:

- Inventory products.
- Floor prices.
- Brand safety rules.
- Incoming buyer-agent requests.
- Media buys.
- Delivery monitor.
- Audit log.

This is what makes the demo feel real for a publisher or SSP.

## 5. Suggested Technical Architecture

```text
Frontend Admin Console
        |
        v
Backend API
        |
        +--> MCP Server / AdCP Task Handlers
        +--> Auth + Buyer Identity
        +--> Inventory Service
        +--> Policy Service
        +--> Pricing Service
        +--> Media Buy Service
        +--> Delivery Monitor Service
        +--> Audit Service
        |
        +--> PostgreSQL
        +--> Redis / Queue
        +--> Mock Ad Server Adapter
        +--> External Seller Ad Stack
```

Recommended hackathon stack:

- Frontend: React or Next.js.
- Backend: Node.js with TypeScript or Python FastAPI.
- Protocol endpoint: MCP server exposing AdCP task handlers.
- Database: PostgreSQL or SQLite for demo speed.
- Queue: Redis or in-process worker for demo.
- Auth: API key or signed token for the MVP.
- Demo data: seeded publishers, packages, floor prices, buyers, and delivery stats.

## 6. Data Model

Minimum tables or collections:

- `buyers`: buyer agents, agencies, advertisers, credentials.
- `sellers`: publisher or SSP accounts.
- `products`: sellable inventory packages.
- `product_rules`: floor price, allowed categories, blocked categories, min budget.
- `media_buys`: created buys, status, budget, dates, buyer, seller, product.
- `delivery_snapshots`: impressions, spend, pacing, leakage status.
- `audit_events`: immutable event history.
- `integration_logs`: downstream handoff attempts and failures.

## 7. Main ADCP Task Flow

### Step 1: Discover Capabilities

```text
Buyer Agent -> get_adcp_capabilities -> Sales Agent
Sales Agent -> supported tasks, schemas, channels, auth, version
```

Purpose: the buyer agent learns what this seller supports.

### Step 2: Discover Inventory

```text
Buyer Agent -> get_products(campaign brief)
Sales Agent -> Inventory Catalog
Inventory Catalog -> matching packages
Sales Agent -> ranked products with prices and rules
```

Purpose: make publisher or SSP inventory visible to AI buyers.

### Step 3: Validate Guardrails

```text
Buyer Agent -> create_media_buy(proposal)
Sales Agent -> Policy Engine
Policy Engine -> Pricing Engine
Pricing Engine -> approve, reject, or require review
```

Purpose: prevent bad deals, unsafe brands, below-floor pricing, or invalid targeting.

### Step 4: Create Media Buy

```text
Approved Proposal -> Media Buy Engine
Media Buy Engine -> Order / Deal Adapter
Order / Deal Adapter -> Mock or real seller system
Media Buy Engine -> media_buy_id
```

Purpose: turn agent intent into a real sell-side object.

### Step 5: Monitor Delivery

```text
Buyer Agent -> get_media_buy_delivery(media_buy_id)
Sales Agent -> Delivery Monitor
Delivery Monitor -> pacing, delivery, spend, leakage warnings
```

Purpose: show whether booked revenue is actually being delivered.

## 8. End-To-End Demo Story

Use this flow for the hackathon presentation:

1. Buyer agent says: "Find premium CTV inventory for a fintech advertiser in India for August with brand-safe content and a 20 lakh budget."
2. Sales agent returns eligible products with floor price, reach, formats, and constraints.
3. Buyer selects a package and proposes CPM, dates, and targeting.
4. Policy engine checks floor price, category rules, and availability.
5. Media buy is created with a booking ID.
6. Admin console shows the new buy and audit trail.
7. Delivery monitor shows pacing and flags under-delivery risk.
8. Final pitch: the publisher is now agent-buyable, guarded, auditable, and revenue-leakage aware.

## 9. Five-Day Build Plan

### Day 1: Foundation

- Finalize demo scope and user story.
- Create backend project.
- Create frontend admin console.
- Seed inventory, buyers, sellers, prices, and delivery data.
- Implement database schema.

Output: running app with demo data.

### Day 2: ADCP Task Layer

- Implement MCP server.
- Add `get_adcp_capabilities`.
- Add `get_products`.
- Validate task input and output using JSON schema.
- Add request IDs and audit logging.

Output: buyer agent can discover seller capabilities and products.

### Day 3: Policy, Pricing, And Booking

- Implement floor-price rules.
- Implement brand safety checks.
- Implement availability checks.
- Add `create_media_buy`.
- Create mock order or deal object.
- Add status lifecycle: draft, approved, booked, rejected, needs_review.

Output: buyer agent can create a guarded media buy.

### Day 4: Delivery Monitor And Admin UI

- Add `get_media_buy_delivery`.
- Build dashboard for inventory, media buys, delivery, and audit.
- Add leakage detection rules.
- Add visual status indicators.
- Add integration logs.

Output: seller can see bookings, delivery health, and audit history.

### Day 5: Demo Hardening

- Polish UI.
- Add sample buyer prompts.
- Add happy path and rejection path.
- Add screenshots or architecture slide.
- Add deployment script.
- Rehearse end-to-end story.

Output: polished hackathon demo.

## 10. MVP Scope

Build only what proves the idea:

- One seller.
- A few inventory products.
- One buyer agent flow.
- MCP transport.
- Four core tasks.
- Rule-based policy engine.
- Mock ad server adapter.
- Admin dashboard.
- Delivery monitor.
- Audit trail.

Avoid in the MVP:

- Real payment flow.
- Full DSP/SSP integration.
- Complex AI negotiation.
- Multi-tenant billing.
- Real-time bidding.
- Full A2A implementation.

## 11. Production Evolution

After the demo, the same architecture can become a client accelerator.

Phase 1:

- White-label seller agent.
- Configurable inventory mapping.
- Client-specific policy rules.
- Production authentication.

Phase 2:

- Real ad server integration.
- OpenDirect or Deals API handoff.
- Buyer account sync.
- Human approval workflows.
- Multi-publisher support.

Phase 3:

- A2A support.
- Advanced negotiation.
- Trusted match or serve-time activation.
- Agent registry integration.
- Compliance validation.

## 12. Risks And Mitigations

| Risk | Why It Matters | Mitigation |
| --- | --- | --- |
| Adoption is early | Buyers and sellers may move slowly | Build as enablement accelerator, not standalone product |
| Bad agent decisions | Buyer agents may send unsafe or invalid requests | Policy engine, schemas, audit, human approval |
| Revenue leakage | Booked deals may not activate correctly | Delivery monitor and integration logs |
| Seller trust | Publishers will not expose inventory without controls | Floor price, category rules, permissions |
| Protocol changes | AdCP is evolving | Versioned task handlers and schema validation |
| Integration complexity | Every seller stack is different | Adapter pattern for ad servers and SSPs |

## 13. Why This Fits Cybage

This is a services-led wedge, not a pure product bet.

One build creates three reusable assets:

- A white-label sell-side accelerator for publishers, SSPs, CTV players, and ad networks.
- A buy-side reference implementation for agencies and media orchestration teams.
- An agentic-readiness consulting story for AdTech clients.

The strategic point: clients do not need to believe the entire market flips overnight. They only need to believe AI buyers are coming and their inventory should be ready when those buyers arrive.

## 14. References

- AdCP documentation: https://docs.adcontextprotocol.org/dist/docs/2.5.3/intro
- AdCP GitHub repository: https://github.com/adcontextprotocol/adcp
- IAB Tech Lab AAMP page: https://iabtechlab.com/standards/aamp-agentic-advertising-management-protocols/
