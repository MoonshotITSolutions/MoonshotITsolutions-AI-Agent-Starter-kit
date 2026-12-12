# Threat model

Assets: user data in memory, API keys, the tool surface, the audit trail.

| Threat | Controls | Residual risk |
|---|---|---|
| Prompt injection in user input | Heuristic screening (14 patterns), optional classifier hook, per-role tool limits | Heuristics miss paraphrase, other languages, encoding tricks. Known misses are listed in `test/redteam/corpus.json`. |
| Injection via tool output | Output screening, `[Warning]` prefix, redaction, size cap | Same as above. A model can still be misled. |
| Tool abuse | Policy, schema validation, rate limits, approval for sensitive tools, argument length caps | Approval relies on a human reading the request. |
| Malicious or buggy tool code | Node `--permission` sandbox: no fs, no child processes, empty env, memory and time caps | Does **not** block network. Use `k8s/networkpolicy.yaml`. Node's permission model is not a full security boundary; use containers for hostile code. |
| Credential theft | Hashed tokens, constant-time compare, secrets from files, redaction of registered secrets in logs and output | Secrets are in process memory. |
| Cross-tenant leakage | Store scope is tenant and user; per-user lock; tests cover isolation | A bug in a custom store breaks this. |
| Data at rest | AES-256-GCM encryption wrapper; retention; export and delete | Key management is yours. Audit logs hold redacted arguments, not encrypted. |
| Denial of service and cost | Request and tool rate limits, body size cap, timeouts, daily token and cost budgets | Limits are per process. |
| Log tampering | Hash-chained audit log, `npm run verify-audit` | An attacker who can rewrite the whole file can rebuild the chain. Ship logs off-host. |
| Browser attacks on the HTTP API | Origin allow-list, no cookies, security headers | Put it behind TLS and a gateway. |
