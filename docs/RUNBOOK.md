# Runbook

**Deploy:** build the image, mount `policy.json`, `tokens.json` and secret files, apply `k8s/`. Check `/readyz`.

**Rotate a client token:** run `npm run hash-token`, add the new entry, deploy, then remove the old one.
**Rotate the model API key:** replace the secret file and restart.
**Rotate the encryption key:** not automatic. Export, change the key on a fresh store, re-import. Plan this before launch.

**Verify the audit log:** `npm run verify-audit -- /data/audit.jsonl` exits non-zero if the chain is broken.

| Symptom | Likely cause | Action |
|---|---|---|
| Many `429` | Rate limit or daily budget | Check `agent_requests_total`; raise limits or investigate abuse |
| `503`/errors from provider, breaker open | Provider outage | Fallback provider takes over if configured; check logs for `circuit` |
| Requests fail with audit errors | Disk full or read-only | Fix storage. The service fails closed on purpose |
| Pod will not start | Config problem | Logs list every invalid setting at once |
| Tool timeouts | Slow tool or sandbox limits | Check `agent_tool_duration_seconds` |

**Backups:** back up `/data/memory.db` and `/data/audit.jsonl`. Memory is encrypted if a key was set; keep the key separately.
