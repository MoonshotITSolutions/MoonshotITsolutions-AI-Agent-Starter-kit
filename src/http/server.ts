import { randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { AuditSink } from "../audit.ts";
import { redactSecretsOnly } from "../guardrails.ts";
import type { Logger } from "../logger.ts";
import { handleRequest, selectMcpTools } from "../mcp/server.ts";
import type { PolicyEngine } from "../policy.ts";
import type { AgentService } from "../service.ts";
import type { Metrics } from "../telemetry.ts";
import type { Tool } from "../types.ts";
import { authenticate, type Authenticated, type TokenEntry, type TokenScope } from "./auth.ts";

export type HttpServerOptions = {
  service: AgentService;
  tokens: TokenEntry[];
  /** Tools offered over POST /mcp (filtered per client). */
  mcpTools: Tool[];
  policy?: PolicyEngine;
  metrics: Metrics;
  logger: Logger;
  audit?: AuditSink;
  maxRequestBytes?: number;
  /** Browser origins allowed to call the API. Requests with any other Origin header are refused. */
  allowedOrigins?: string[];
  tls?: { cert: string; key: string };
  ready?: () => Promise<boolean>;
};

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'",
};

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const isText = typeof body === "string";
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": isText ? "text/plain; charset=utf-8" : "application/json",
    ...headers,
  });
  res.end(isText ? body : JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "unsupported_media_type");
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > maxBytes) throw new HttpError(413, "request_too_large");
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBytes) throw new HttpError(413, "request_too_large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

export function createHttpServer(options: HttpServerOptions): http.Server {
  const maxBytes = options.maxRequestBytes ?? 64 * 1024;
  const origins = options.allowedOrigins ?? [];

  const require_ = (req: http.IncomingMessage, scope: TokenScope): Authenticated => {
    const auth = authenticate(req, options.tokens);
    if (!auth) throw new HttpError(401, "unauthorized");
    if (!auth.scopes.includes(scope) && !auth.scopes.includes("admin")) throw new HttpError(403, "forbidden");
    return auth;
  };

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    const origin = req.headers.origin;
    if (origin && !origins.includes(origin)) throw new HttpError(403, "origin_not_allowed");

    switch (route) {
      case "GET /healthz":
        return send(res, 200, { status: "ok" });

      case "GET /readyz": {
        const ok = options.ready ? await options.ready() : true;
        return send(res, ok ? 200 : 503, { status: ok ? "ready" : "not_ready" });
      }

      case "GET /metrics": {
        require_(req, "admin");
        return send(res, 200, options.metrics.render());
      }

      case "POST /chat": {
        const auth = require_(req, "chat");
        const body = (await readJson(req, maxBytes)) as { message?: unknown; stream?: unknown };
        if (typeof body?.message !== "string" || !body.message.trim()) throw new HttpError(400, "message_required");
        const requestId = randomUUID();
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });

        if (body.stream === true) {
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            "content-type": "text/event-stream",
            "x-request-id": requestId,
          });
          try {
            const result = await options.service.chat(auth.identity, body.message, {
              requestId,
              signal: controller.signal,
              onText: (text) => void res.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`),
            });
            const { text: _text, ...summary } = result;
            res.write(`event: done\ndata: ${JSON.stringify(summary)}\n\n`);
          } catch {
            res.write(`event: error\ndata: ${JSON.stringify({ error: "request_failed", requestId })}\n\n`);
          }
          return void res.end();
        }

        const result = await options.service.chat(auth.identity, body.message, {
          requestId,
          signal: controller.signal,
        });
        const status =
          result.reason === "rate_limited" || result.reason === "budget_exceeded"
            ? 429
            : result.reason === "input_blocked"
              ? 422
              : 200;
        const headers: Record<string, string> = { "x-request-id": requestId };
        if (result.retryAfterMs) headers["retry-after"] = String(Math.ceil(result.retryAfterMs / 1000));
        return send(res, status, { reply: result.text, steps: result.steps, blocked: result.blocked, reason: result.reason, requestId }, headers);
      }

      case "POST /mcp": {
        const auth = require_(req, "mcp");
        const message = await readJson(req, maxBytes);
        const tools = selectMcpTools(options.mcpTools, {
          ...(options.policy ? { policy: options.policy } : {}),
          role: auth.identity.role,
          ...(auth.tools ? { allowlist: auth.tools } : {}),
        });
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const response = await handleRequest(tools, message, { identity: auth.identity, signal: controller.signal });
        if (response === null) {
          res.writeHead(202, SECURITY_HEADERS);
          return void res.end();
        }
        return send(res, 200, response);
      }

      case "GET /me/data": {
        const auth = require_(req, "chat");
        await options.audit?.append(auth.identity, "data_export", {});
        const data = await options.service.exportData(auth.identity);
        return send(res, data ? 200 : 404, data ?? { error: "no_data" });
      }

      case "DELETE /me/data": {
        const auth = require_(req, "chat");
        await options.audit?.append(auth.identity, "data_delete", {});
        const deleted = await options.service.deleteData(auth.identity);
        return send(res, 200, { deleted });
      }

      default:
        throw new HttpError(404, "not_found");
    }
  };

  const listener: http.RequestListener = (req, res) => {
    handler(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        const headers: Record<string, string> = error.status === 401 ? { "www-authenticate": 'Bearer realm="agent"' } : {};
        if (!res.headersSent) send(res, error.status, { error: error.code }, headers);
        else res.end();
        return;
      }
      options.logger.error("unhandled request error", {
        error: redactSecretsOnly(error instanceof Error ? error.message : String(error)),
      });
      if (!res.headersSent) send(res, 500, { error: "internal_error" });
      else res.end();
    });
  };

  const server = options.tls ? https.createServer(options.tls, listener) : http.createServer(listener);
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return server;
}
