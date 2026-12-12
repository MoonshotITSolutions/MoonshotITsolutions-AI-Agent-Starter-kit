# Architecture

```
client ──HTTP──▶ http/server ──▶ AgentService ──▶ Agent loop ──▶ LLM (resilient: retry, breaker, fallback)
 (token auth,     (limits,        (per-user lock,   │   ▲
  scopes)          headers)        load/save)       ▼   │
                                              tool call pipeline
              MemoryStore ◀── (encrypted)      policy → schema → rate limit → approval → sandbox/tool → output screening
              AuditLog (hash chain)            every step audited, metrics + traces emitted
```

| Module | Responsibility |
|---|---|
| `agent.ts` | The loop: guardrails, budgets, tool pipeline, streaming, cancellation. |
| `service.ts` | Serves one user at a time: lock, load memory, run, save, export, delete. |
| `guardrails.ts` | Injection screening, PII and secret redaction, schema validation. |
| `policy.ts` | Role to tool permissions. Default deny. |
| `store.ts` | Memory stores (memory, file, SQLite), AES-256-GCM wrapper, retention. |
| `llm/*` | Provider adapters (Anthropic, OpenAI-compatible, mock) and resilience. |
| `mcp/*` | MCP server (stdio and HTTP) and a client. |
| `sandbox.ts` | Runs risky tools in a child process with the Node permission model. |
| `audit.ts`, `logger.ts`, `telemetry.ts` | Audit chain, JSON logs, metrics, traces. |

## Decisions

Short records of why the code looks the way it does.

1. **Zero runtime dependencies.** Fewer supply-chain risks and a tiny audit surface. Cost: hand-written MCP, SSE and OTLP code that is less complete than official SDKs. Swap them in if you need full coverage.
2. **TypeScript through Node type stripping.** No build step. Cost: no enums or parameter properties; Node 22.13 or newer.
3. **Default deny.** Unknown roles and tools are refused. Tools needing approval are never exposed over MCP.
4. **Fail closed.** If the audit log cannot be written, the request fails instead of continuing unrecorded.
5. **Heuristic injection defence is one layer, not the defence.** The real controls are least-privilege tools, approval and output screening. See `THREAT_MODEL.md`.
6. **Single-writer SQLite.** Simple and fast for one replica. Scaling out needs a shared store behind the `MemoryStore` interface.
