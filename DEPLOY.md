# Deploying AdCP to AWS (and running Ollama)

This repo is deploy-ready. The only remaining work for the vision is **model
fine-tuning** — every other moving part (inventory, auction, gates, mandates,
scoring, dashboard, LLM wiring) is code, and the LLM surface is exactly two
prompts (`planWithLocalLlm` in `buyer-agent/src/server.ts` and the catalog
generator in `scripts/generate-sellers.ts`).

## Architecture

```
                    ┌──────────────┐  80    ┌───────────────┐
 Internet ─────────►│  ALB (HTTP)  ├──────►│  Dashboard    │ (vite preview, :5174)
                    │  path rules  │        └───────────────┘
                    │              ├─► /campaigns /traces /sellers /audit
                    │              │   /register /reset /health /.well-known
                    │              │        ┌───────────────┐
                    │              ├───────►│  Buyer agent  │ (:4000)
                    └──────────────┘        └──────┬────────┘
                                                   │ LLM_API_URL (CloudMap)
                                          ┌────────▼────────┐   ┌──────────────┐
                                          │ Ollama (:11434) │   │ Seller (:4001)│
                                          └─────────────────┘   └──────────────┘
                                    EFS (file-based dataStore: inventory, audit, buys, models)
```

- All services run as ECS Fargate tasks in private subnets behind one ALB.
- Service discovery via CloudMap: `buyer.adcp.local`, `seller.adcp.local`,
  `ollama.adcp.local`.
- `DATA_DIR` points at an EFS access point per service, so the file-based
  `shared/src/dataStore.ts` (inventory, audit, buys) survives restarts.
- The buyer task's IAM role grants `bedrock:InvokeModel`, so switching
  `LLM_PROVIDER=bedrock` needs **zero code or infra changes**.

## Prerequisites

- An AWS account with the CDK bootstrap run once: `npx cdk bootstrap` (per region).
- The AWS CLI installed and configured locally, or an OIDC role for CI.
- Docker (needed to build the ECS images during `cdk deploy`; CI builds them).

## Deploy

```bash
cd infra
npm install
npx cdk deploy --all --require-approval never
```

Outputs include `AlbUrl` (dashboard + buyer routes on the same host).

### GitHub Actions

`deploy.yml` deploys on push to `main` / manual dispatch. It assumes OIDC:

1. Create a role with trust policy for this repo (e.g. GitHub environment `prod`):

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::ACCOUNT:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
      "StringLike": { "token.actions.githubusercontent.com:sub": "repo:OWNER/REPO:ref:refs/heads/main" }
    }
  }]
}
```

2. Attach `AdministratorAccess` (POC) or a scoped policy covering
   CloudFormation, ECR, ECS, EFS, SSM, IAM, VPC, Route53/CloudMap, S3 (cdk bootstrap).
3. Set repo secrets: `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`.

## LLM providers (all config, no code)

| Provider  | SSM param `/adcp/LLM_PROVIDER` | `/adcp/LLM_MODEL`                                          | Notes |
|-----------|-------------------------------|------------------------------------------------------------|-------|
| Ollama    | `ollama` (default)             | any tag Ollama can pull, e.g. `llama3.1`                   | weights persist on EFS; entrypoint pulls on boot |
| Bedrock   | `bedrock`                      | e.g. `anthropic.claude-3-5-haiku-20241022-v1:0`            | IAM role already granted; set `AWS_REGION` via env |
| OpenRouter| `openrouter`                   | e.g. `anthropic/claude-3.5-haiku`                          | set `/adcp/LLM_API_KEY` (SecureString) |

Change a param, then force a task redeploy (or just edit the parameter and
restart the service) — `LLM_PROVIDER`/`LLM_MODEL` are injected as task env at
deploy time.

### Bedrock specifics

- No API key needed; auth is the task role.
- `shared/src/llmClient.ts` uses the Converse API with `toolConfig` for tool
  calling and normalizes responses to the same `LlmResponse` shape as Ollama.
- Only your account must have access to the chosen model in Bedrock's model
  access console.

## Fine-tuning (the only remaining task)

`deploy/ollama/Modelfile.adcp` is the hook. It bakes the production system
prompt into the model:

```bash
# on a machine with the base weights (or a GGUF you trained):
ollama create adcp-planner -f deploy/ollama/Modelfile.adcp
# set SSM /adcp/LLM_MODEL=adcp-planner
```

To push a custom model to a running cluster, build the image after placing
your weights into `deploy/ollama/` and redeploy the `OllamaService`, or train
out-of-band and swap `LLM_MODEL`.

## Local run (no AWS)

```bash
npm install
npm run dev            # buy/sell + dashboard, Ollama or OpenRouter
```

See the README / `.env.example` for provider env vars
(`LLM_PROVIDER`, `LLM_API_URL`, `LLM_MODEL`, `LLM_API_KEY`).

## Verifying a deployment

- `curl <AlbUrl>/health` → 200 from the buyer agent.
- Open `<AlbUrl>` in a browser → dashboard shows sellers + buy results.
- Trigger a buy from the dashboard; the result appears under campaigns/traces.
- `aws ssm get-parameter --name /adcp/LLM_PROVIDER` to confirm config.

## Tear down

```bash
cd infra
npx cdk destroy --all
```
