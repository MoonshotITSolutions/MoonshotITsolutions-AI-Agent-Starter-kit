import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { ConfigError } from "../errors.ts";
import type { Identity } from "../types.ts";

export type TokenScope = "chat" | "mcp" | "admin";

/** A client credential. Only the SHA-256 of the token is stored, never the token itself. */
export type TokenEntry = {
  tokenSha256: string;
  tenantId: string;
  userId: string;
  role: string;
  scopes: TokenScope[];
  /** Optional allowlist that narrows which MCP tools this client can see and call. */
  tools?: string[];
};

export type Authenticated = { identity: Identity; scopes: TokenScope[]; tools?: string[] };

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function validateTokens(value: unknown): TokenEntry[] {
  const problems: string[] = [];
  if (!Array.isArray(value)) throw new ConfigError(["tokens file must contain a JSON array"]);
  value.forEach((entry: Partial<TokenEntry>, i) => {
    const where = `token #${i + 1}`;
    if (!/^[0-9a-f]{64}$/.test(entry?.tokenSha256 ?? "")) problems.push(`${where}: tokenSha256 must be 64 hex characters`);
    for (const key of ["tenantId", "userId", "role"] as const) {
      if (typeof entry?.[key] !== "string" || !entry[key]) problems.push(`${where}: ${key} is required`);
    }
    const scopes = entry?.scopes;
    if (!Array.isArray(scopes) || scopes.length === 0 || scopes.some((s) => !["chat", "mcp", "admin"].includes(s))) {
      problems.push(`${where}: scopes must be a non-empty list of chat, mcp or admin`);
    }
  });
  if (problems.length) throw new ConfigError(problems);
  return value as TokenEntry[];
}

export async function loadTokens(path: string): Promise<TokenEntry[]> {
  return validateTokens(JSON.parse(await readFile(path, "utf8")));
}

/** Check the bearer token against every entry in constant time. Returns null when it matches none. */
export function authenticate(request: IncomingMessage, tokens: TokenEntry[]): Authenticated | null {
  const header = request.headers.authorization ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return null;
  const presented = Buffer.from(hashToken(match[1]!), "hex");
  let found: TokenEntry | undefined;
  for (const entry of tokens) {
    // No early exit: every entry is compared, so timing does not reveal which one matched.
    if (timingSafeEqual(presented, Buffer.from(entry.tokenSha256, "hex")) && !found) found = entry;
  }
  if (!found) return null;
  return {
    identity: { tenantId: found.tenantId, userId: found.userId, role: found.role },
    scopes: found.scopes,
    ...(found.tools ? { tools: found.tools } : {}),
  };
}
