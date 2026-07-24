# ADCP AI-to-AI Media Buying POC

A runnable local proof of concept for a buyer agent discovering a seller through `adagents.json`, using the Ad Context Protocol media-buy task shapes, negotiating a floor price, booking, and monitoring deterministic simulated delivery.

## Architecture

`Dashboard → Buyer Agent (:4000) → Seller ADCP Agent (:4001) → catalog / guardrail / delivery simulator`

The seller exposes discovery at `/.well-known/adagents.json` and the ADCP media-buy task endpoints `get_products`, `create_media_buy`, and `get_media_buy_delivery`. Every call is structured-audited with request and correlation IDs.

## Run

Requires Node 22+.

```bash
npm install
npm run dev
```

Open http://localhost:5174 and click **Run AI-to-AI Buy**. Or, with the services running:

```bash
npm run demo
```

Validation:

```bash
npm run lint && npm run typecheck && npm test && npm run build
```

Docker:

```bash
docker compose up --build
```

## Workflow

The buyer validates a campaign brief, reads discovery metadata, requests products with the ADCP v3 `buying_mode: "brief"` shape, ranks inventory by reach/CTR/viewability, deliberately begins below the seller’s floor, and adjusts to the deterministic counter-offer within at most three attempts. The confirmed media buy is then queried for simulated spend, impressions, CTR, viewability, completion, leakage, pacing, and daily progress.

## Folder layout

- `buyer-agent/` orchestration, retries-ready HTTP client, negotiation and monitoring
- `seller-agent/` ADCP task handlers, floor enforcement and audit trail
- `shared/` typed models and request validation
- `catalog/` realistic CTV, OTT, display, DOOH and audio inventory
- `dashboard/` React/Vite operator view
- `tests/` end-to-end workflow test

## Configuration

`SELLER_URL` changes the buyer’s seller endpoint (defaults to `http://localhost:4001`). `PORT` changes either server’s port. The POC is deliberately deterministic and does not activate real media.

## Future work

Use the SDK’s transport/server adapters for remote MCP/A2A authentication, persist audit and buy state, add approval UI, multi-seller optimization, and real publisher activation.
