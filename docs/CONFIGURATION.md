# Configuration

All settings are environment variables. Invalid values are reported together at startup. Secrets can come from the environment or files in `AGENT_SECRETS_DIR` (one file per name, suited to Kubernetes secrets).

| Variable | Default | Purpose |
|---|---|---|
| `AGENT_PROVIDER` | `mock` | `anthropic`, `openai`, or `mock` |
| `AGENT_MODEL` | provider default | Model name |
| `AGENT_BASE_URL` | provider default | Custom endpoint (OpenAI-compatible servers) |
| `AGENT_FALLBACK_PROVIDER`, `_MODEL`, `_BASE_URL` | none | Second provider used when the first keeps failing |
| `AGENT_HOST`, `AGENT_PORT` | `127.0.0.1`, `8080` | Listen address |
| `AGENT_TLS_CERT_FILE`, `AGENT_TLS_KEY_FILE` | none | Enable HTTPS |
| `AGENT_ALLOWED_ORIGINS` | none | Comma list of browser origins allowed |
| `AGENT_MAX_REQUEST_BYTES` | `65536` | Body size cap |
| `AGENT_POLICY_FILE` | required for server | Role policy (`config/policy.example.json`) |
| `AGENT_TOKENS_FILE` | required for server | Hashed client tokens (`config/tokens.example.json`) |
| `AGENT_STORE` | `file` | `memory`, `file`, `sqlite` |
| `AGENT_STORE_PATH` | `./data` | File or directory for the store |
| `AGENT_RETENTION_DAYS` | off | Delete memory older than this |
| `AGENT_AUDIT_LOG` | off | Path of the audit log |
| `AGENT_REQUESTS_PER_MINUTE`, `AGENT_TOOL_CALLS_PER_MINUTE` | off | Rate limits per user |
| `AGENT_MAX_TOKENS_PER_DAY`, `AGENT_MAX_USD_PER_DAY` | off | Daily budgets per user (UTC day) |
| `AGENT_PRICE_INPUT_PER_MTOK`, `AGENT_PRICE_OUTPUT_PER_MTOK` | off | Prices used for cost tracking |
| `AGENT_MAX_STEPS` | `8` | Tool-loop step limit |
| `AGENT_MAX_CONTEXT_TOKENS` | `8000` | Memory is compacted above this |
| `AGENT_CUSTOM_PATTERNS` | none | JSON array of extra redaction patterns |
| `AGENT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | off | Send traces here (OTLP/HTTP JSON) |
| `AGENT_SECRETS_DIR` | none | Directory of secret files |

Secrets: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AGENT_API_KEY`, `AGENT_FALLBACK_API_KEY`, `AGENT_MEMORY_KEY` (base64, 32 bytes; turns on encryption at rest).

Create a client token: `npm run hash-token -- acme alice user chat,mcp`, put the printed entry in the tokens file, and give the token to the client.
