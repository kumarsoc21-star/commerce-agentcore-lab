# Commerce AgentCore Lab

**Devscraft** gift-store assistant on **Amazon Bedrock AgentCore** — Runtime orchestration, Gateway MCP tools, and Memory for session context. Same catalog, cart, and policy domain as [commerce-converse-lab](../commerce-converse-lab) and [commerce-agent-lab](../commerce-agent-lab).

**Live showcase:** https://devscraft.click/projects/commerce-agentcore (view-only chat on production; full chat on localhost — see below)

---

## Architecture

Detailed design (Mermaid flow, resource table, API routes): [AWS_ARCHITECTURE.md](AWS_ARCHITECTURE.md)

![Commerce AgentCore AWS architecture](aws_architecture_diagram.png)

[Open full-size diagram](aws_architecture_diagram.png)

---

## Architecture Overview

- **AgentCore Runtime** (`commerce_agentcore_devscraft_assistant`) — Python agent with Bedrock Converse + Gateway tool dispatch
- **AgentCore Gateway** (`commerce-agentcore-tools-gateway`) — MCP server exposing commerce Lambda tools (catalog, cart, policies, support)
- **AgentCore Memory** (`commerce_agentcore_shopper_memory`) — short-term shopper session events (7-day expiry)
- **Bedrock Knowledge Base + S3 Vectors** — Devscraft policy guides via `lookup_policies` Gateway tool
- **DynamoDB** — `agentcore-devscraft-catalog`, `agentcore-devscraft-cart`, `agentcore-devscraft-tickets`
- **HTTP API** — `commerce-agentcore-proxy` Lambda fronts `/chat` (InvokeAgentRuntime), `/cart/*`, `/health`
- **Cognito M2M** — client-credentials token for Runtime → Gateway MCP calls

Compare with sibling labs:

| | converse-lab | agent-lab | agentcore-lab |
|--|--------------|-----------|---------------|
| Orchestration | Custom Lambda loop | Bedrock Agent | AgentCore Runtime |
| Tools | In-process | Action groups | Gateway MCP → Lambda |
| Session / memory | `transcript` in API | Agent `sessionId` | AgentCore Memory STM + `transcript` for writes |
| Policy RAG | `lookup_policies` tool | KB on agent | Gateway `lookup_policies` |
| Write confirmation | `confirmWrites` API flag | Agent confirms in chat | `confirmWrites` + UI Confirm bar |
| Typical light demo cost | ~$1–3/mo | ~$4–10/mo | ~$5–15/mo |

### AgentCore naming rules

| Resource | Pattern | Example |
|----------|---------|---------|
| Memory, Runtime | `[a-zA-Z][a-zA-Z0-9_]{0,47}` | `commerce_agentcore_shopper_memory` |
| Gateway | alphanumeric + hyphens | `commerce-agentcore-tools-gateway` |

Gateway tools are prefixed at invoke time: `DevscraftCommerceTools___find_products` (target name + `___` + tool name).

> **Frontend not in this repo.** The public demo is static HTML in [my-portfolio-lab](../my-portfolio-lab) at [devscraft.click/projects/commerce-agentcore](https://devscraft.click/projects/commerce-agentcore). CloudFront proxies `/agentcore-lab/*` to this stack's HTTP API.

---

## Portfolio integration

Already wired in [my-portfolio-lab](../my-portfolio-lab):

| Item | Value |
|------|-------|
| Showcase page | `/projects/commerce-agentcore` |
| CloudFront proxy | `/agentcore-lab/*` → HTTP API |
| `COMMERCE_AGENTCORE_API_ID` | `a5rhjom8ff` (in `portfolio-stack.ts`) |

The showcase sidebar **AgentCore platform** panel shows Runtime ID, Gateway ID, Memory ID, Knowledge Base ID, session ID, and memory event count. Public site disables chat to control cost; localhost enables full chat.

**Local interactive demo:**

```bash
cd my-portfolio-lab/website
npm run dev
# open http://localhost:8080/projects/commerce-agentcore
```

---

## Project Structure

```
commerce-agentcore-lab/
├── README.md
├── AWS_ARCHITECTURE.md
├── converse-content/store-guides/
├── runtime/                         # AgentCore Runtime code (bundled for Linux ARM64)
│   ├── agent_entry.py
│   ├── agent_loop.py
│   ├── gateway_client.py
│   ├── memory_client.py
│   └── requirements.txt
└── cdk/
    ├── bin/cdk.ts
    ├── lib/commerce-agentcore-platform-stack.ts
    └── lambda/
        ├── gateway_tools_handler.py   # Gateway MCP target
        ├── runtime_proxy_handler.py   # HTTP → InvokeAgentRuntime
        ├── dynamo_store.py
        ├── bootstrap_catalog.py
        ├── data/catalog.json
        └── gateway_tools_schema.json
```

---

## Stack — CommerceAgentcorePlatformStack

| Resource | Name / ID |
|----------|-----------|
| Runtime | `commerce_agentcore_devscraft_assistant` |
| Gateway | `commerce-agentcore-tools-gateway` |
| Memory | `commerce_agentcore_shopper_memory` |
| Gateway tools Lambda | `commerce-agentcore-gateway-tools` |
| HTTP proxy Lambda | `commerce-agentcore-proxy` |
| HTTP API | `CommerceAgentcoreApi` |
| KB | `commerce-agentcore-core-kb` |

### Gateway MCP tools

| Tool | Purpose |
|------|---------|
| `find_products` | Catalog search by dept, price, keywords |
| `read_cart` | Current cart for `shopperRef` |
| `place_in_cart` | Add line (confirmation required) |
| `remove_from_cart` | Remove line (confirmation required) |
| `clear_cart` | Empty cart (confirmation required) |
| `lookup_policies` | RAG over Devscraft policy guides |
| `open_support_case` | Open support ticket (confirmation required) |

At invoke time, tools are called as `DevscraftCommerceTools___<tool_name>`.

### Stack outputs

| Output | Use |
|--------|-----|
| `ApiUrl` | Direct HTTP API base URL |
| `HttpApiId` | `COMMERCE_AGENTCORE_API_ID` in portfolio CDK |
| `RuntimeArn` | AgentCore Runtime ARN |
| `GatewayId`, `GatewayUrl` | Gateway identifiers |
| `MemoryId` | AgentCore Memory resource |
| `KnowledgeBaseId` | Bedrock KB for policies |
| `CatalogTableName` | DynamoDB catalog table |
| `ProxyFunctionName` | HTTP proxy Lambda name |

---

## Prerequisites

- Node.js 18+
- AWS CDK CLI 2.x
- AWS CLI configured
- Bedrock model access — enable **Claude Haiku 4.5** in us-east-1
- AgentCore available in your region (tested: `us-east-1`)

---

## Deploy

```bash
cd commerce-agentcore-lab/cdk
npm install
npm run build
cdk bootstrap          # once per account/region
cdk deploy CommerceAgentcorePlatformStack --require-approval never
```

First deploy takes several minutes (KB ingestion, Gateway target sync, Runtime publish). Runtime dependencies are bundled for **Linux ARM64** (AgentCore Runtime target).

After deploy:

```bash
aws cloudformation describe-stacks --stack-name CommerceAgentcorePlatformStack \
  --query 'Stacks[0].Outputs'
```

Light demo traffic on Haiku 4.5 is roughly **$5–15/month** plus idle infra.

### Wire to portfolio site (already done)

If you redeploy to a new account or API:

1. Copy `HttpApiId` from stack output
2. Set `COMMERCE_AGENTCORE_API_ID` in `my-portfolio-lab/cdk/lib/portfolio-stack.ts`
3. Optionally set `AGENTCORE_API_HOST` in `my-portfolio-lab/website/dev-server.mjs` for local dev
4. `cd my-portfolio-lab/cdk && cdk deploy`

---

## HTTP API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Runtime + Gateway + Memory status |
| POST | `/chat` | InvokeAgentRuntime |
| GET | `/cart` | Read cart (`shopperRef` query param) |
| POST | `/cart/place` | Add line (`itemSku`, `cartQty`) |
| POST | `/cart/remove` | Remove line |
| POST | `/cart/clear` | Empty cart |

### GET `/health`

```json
{
  "status": "ok",
  "engine": "bedrock-agentcore",
  "runtimeArn": "arn:aws:bedrock-agentcore:...:runtime/commerce_agentcore_devscraft_assistant-...",
  "memoryId": "commerce_agentcore_shopper_memory-...",
  "gatewayId": "commerce-agentcore-tools-gateway-...",
  "knowledgeBaseId": "VP8HV3WPAB",
  "policyKb": "ready"
}
```

### POST `/chat`

Request:

```json
{
  "utterance": "Apple gift for Marcus under $100",
  "shopperRef": "demo-shopper",
  "sessionId": "uuid-at-least-33-chars-required-by-agentcore",
  "confirmWrites": false,
  "transcript": null
}
```

Response:

```json
{
  "reply": "...",
  "sessionId": "uuid-for-continuity",
  "listings": [],
  "sources": [],
  "cart": { "lines": [], "lineCount": 0, "grandTotal": 0 },
  "toolTrace": [{ "name": "find_products", "phase": "executed" }],
  "transcript": [],
  "memoryHint": { "eventCount": 2, "memoryId": "commerce_agentcore_shopper_memory-..." }
}
```

Pass `sessionId` on follow-up turns (must be ≥ 33 characters). Cart tools use `shopperRef` from the request.

### Write confirmation

Cart mutations (`place_in_cart`, `remove_from_cart`, `clear_cart`, `open_support_case`) require confirmation:

1. First `/chat` turn — tool returns `confirmation_required`; showcase UI shows Confirm bar
2. Second turn — send `confirmWrites: true` with the prior `transcript` (or reply **yes** / **confirm** in the UI)

---

## Memory

The Runtime records user/assistant turns to AgentCore Memory STM (`memory_client.py`). The showcase UI displays **Memory events** count from `memoryHint.eventCount` after each chat turn.

Check events via AWS CLI:

```bash
aws bedrock-agentcore list-events \
  --memory-id commerce_agentcore_shopper_memory-ObiYZcEuyL \
  --session-id YOUR_SESSION_UUID \
  --actor-id portfolio-demo \
  --include-payloads \
  --region us-east-1
```

Memory is write-only in this lab (events are stored; not yet injected back into the Converse prompt).

---

## Live demo (local)

```bash
cd my-portfolio-lab/website
npm run dev
# http://localhost:8080/projects/commerce-agentcore
```

**Quick UI test:** confirm status line shows **Memory on** → send a product search → use **Add to cart** → test **clear cart** with the Confirm bar → check **AgentCore platform** panel for IDs and growing memory event count.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Product search fails / "trouble accessing product search tool" | Gateway tool name prefix mismatch | Ensure `GATEWAY_TARGET_PREFIX=DevscraftCommerceTools___` on Runtime |
| Cart clear does not apply | Missing `confirmWrites` + `transcript` | Use Confirm bar or send second turn with `confirmWrites: true` |
| Assistant says "Reply with confirmWrites=true" | Stale Runtime system prompt | Redeploy Runtime bundle |
| `memoryHint: null` | Runtime IAM or missing `MEMORY_ID` | Check Runtime role has `CreateEvent` / `ListEvents` |
| Deploy fails on Runtime bundle | macOS `.so` in pip bundle | CDK bundles for `manylinux2014_aarch64` — redeploy from stack |
| Gateway create fails | Invalid name (underscores) | Gateway names must use hyphens only |
| Runtime/Memory create fails | Invalid name (hyphens) | Runtime/Memory names must use underscores only |
| Chat disabled on site | Production cost guard | Use `localhost:8080` with `npm run dev` |

---

## Cleanup

```bash
cd cdk && cdk destroy CommerceAgentcorePlatformStack
```

If destroy fails on Memory or Runtime, delete stuck AgentCore resources in the console or via `aws bedrock-agentcore-control delete-memory`, then retry stack deletion.
