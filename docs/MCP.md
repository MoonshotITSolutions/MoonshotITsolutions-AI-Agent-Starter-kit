# MCP support

Implemented by hand (no SDK). Protocol version `2025-06-18`.

**Supported:** `initialize`, `ping`, `tools/list`, `tools/call`, `notifications/initialized`, `notifications/cancelled`; stdio transport (newline-delimited JSON, 1 MiB line cap) and a simple HTTP transport (one request per POST).

**Not supported:** resources, prompts, sampling, roots, logging, list-changed notifications, pagination, batch requests, streaming HTTP responses, OAuth.

**Security behaviour:** tools that need human approval are never listed or callable over MCP; the role policy and a per-token tool allow-list narrow what each client sees; arguments are schema-validated.

Not yet tested against the official MCP client or inspector. Do that before depending on it.
