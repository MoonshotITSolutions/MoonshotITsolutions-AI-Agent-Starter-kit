# MoonshotITsolutions-AI-agent-starter-kit

[![CI](https://github.com/moonshotITSolutions/MoonshotITsolutions-AI-Agent-Starter-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/moonshotITSolutions/MoonshotITsolutions-AI-Agent-Starter-kit/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT-blue)
![runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)

A tool-calling AI agent in TypeScript with the controls a company asks about first: access control, approvals, audit, privacy, budgets, observability and resilience. It has **no runtime dependencies** and runs on Node 22.13+ with no build step.

## Quick start

```bash
npm install            # dev tools only, also enables git hooks
npm run demo           # offline demo with the mock model
npm start -- --mock    # interactive CLI, no API key
```

With a real model:

```bash
export ANTHROPIC_API_KEY=...       # or OPENAI_API_KEY with AGENT_PROVIDER=openai
AGENT_PROVIDER=anthropic npm start
```

### Run as a service

```bash
npm run hash-token -- acme alice user chat,mcp     # prints a token once + the entry to store
cp config/policy.example.json config/policy.json   # roles and tool permissions
# put the entry in config/tokens.json as a JSON array
AGENT_POLICY_FILE=config/policy.json AGENT_TOKENS_FILE=config/tokens.json \
AGENT_MEMORY_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))") \
AGENT_STORE=sqlite AGENT_STORE_PATH=data/memory.db AGENT_AUDIT_LOG=data/audit.jsonl \
npm run serve

curl -s localhost:8080/chat -H "authorization: Bearer <token>" -H 'content-type: application/json' \
  -d '{"message":"What is (12 + 8) * 3 ^ 2?"}'
```

Docker: `docker build -t ai-agent-starter-kit . ` and see `k8s/` for a hardened deployment.

## What is inside

| Area | Features |
|---|---|
| Agent | Tool loop with step limit, timeouts, cancellation, streaming, idempotent side effects, context compaction |
| Providers | Anthropic, OpenAI-compatible, mock. Retry with jitter, circuit breaker, fallback provider |
| Safety | Injection screening, tool-output screening, PII and secret redaction, schema validation, optional classifier hook |
| Access | Role policy (default deny), hashed bearer tokens with scopes, per-client tool allow-lists, human approval for sensitive tools |
| Limits | Request and tool rate limits, daily token and cost budgets per user |
| Data | Memory per tenant and user, memory/file/SQLite stores, AES-256-GCM at rest, retention, export and delete |
| Audit | Hash-chained log with a verifier, structured JSON logs with request ids |
| Observability | Prometheus metrics, OTLP trace export |
| MCP | Server over stdio and HTTP, client, scoped tool exposure |
| Isolation | Tools can run in a Node permission-model sandbox |
| Quality | 118 tests, fuzzing, red-team corpus, eval harness with baseline, coverage gate (~98% lines) |
| Delivery | Dockerfile, Kubernetes examples, CI, CodeQL, release workflow with SBOM and provenance |

## Commands

| Command | Purpose |
|---|---|
| `npm test` | All tests |
| `npm run typecheck` | Strict TypeScript |
| `npm run eval` | Scored example prompts, fails on regression |
| `npm run coverage` | Tests with an 85% line gate |
| `npm run scan-secrets` | Look for credentials in the repo |
| `npm run verify-audit -- <file>` | Check audit log integrity |
| `npm run mcp-server` | MCP server on stdio |

## Documentation

[Architecture and decisions](docs/ARCHITECTURE.md) · [Threat model](docs/THREAT_MODEL.md) · [Configuration](docs/CONFIGURATION.md) · [HTTP API](docs/API.md) · [OpenAPI](docs/openapi.yaml) · [MCP support](docs/MCP.md) · [Privacy](docs/PRIVACY.md) · [Runbook](docs/RUNBOOK.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)


## License

MIT, see [LICENSE](LICENSE).
