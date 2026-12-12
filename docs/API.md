# HTTP API

All routes except `/healthz` and `/readyz` need `Authorization: Bearer <token>`. Machine-readable spec: `openapi.yaml`.

| Route | Scope | Notes |
|---|---|---|
| `GET /healthz`, `GET /readyz` | none | Liveness, readiness |
| `GET /metrics` | admin | Prometheus text |
| `POST /chat` | chat | Body `{"message": "...", "stream": false}`. With `stream: true` returns Server-Sent Events (`delta`, `done`). |
| `POST /mcp` | mcp | One JSON-RPC 2.0 request per call (no batches) |
| `GET /me/data` | chat | Export the caller's stored data |
| `DELETE /me/data` | chat | Delete it |

Errors: `400` bad request, `401` no or wrong token, `403` scope or origin, `404`, `413` too large, `415` not JSON, `422` input blocked, `429` rate limit or budget (with `Retry-After`), `500` internal (no details).
Every response carries `X-Request-Id`; the same id appears in logs, audit and traces.
