# Privacy and data handling

- **What is stored:** per tenant and user, the conversation (trimmed and summarised), notes, and an idempotency cache. Nothing else.
- **What leaves the system:** prompts and tool results go to the configured model provider. PII and secret patterns are redacted from logs, the audit log and tool output, but **not** from the text sent to the model for the user's own request.
- **Encryption:** set `AGENT_MEMORY_KEY` to encrypt memory at rest (AES-256-GCM). Without a key, files are plaintext.
- **Retention:** `AGENT_RETENTION_DAYS` deletes old memory.
- **User rights:** `GET /me/data` exports, `DELETE /me/data` erases. Audit entries keep only redacted metadata and are not erased.
- **Compliance:** this repository gives technical building blocks. It is not a certification, and legal duties such as notices, DPAs and breach handling remain yours.
