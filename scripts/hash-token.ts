// Create a client credential: prints the token ONCE and the entry to put in the tokens file.
//   node --experimental-strip-types scripts/hash-token.ts <tenantId> <userId> <role> <scope[,scope]> [tool,tool]
import { randomBytes } from "node:crypto";
import { hashToken } from "../src/http/auth.ts";

const [tenantId, userId, role, scopes, tools] = process.argv.slice(2);
if (!tenantId || !userId || !role || !scopes) {
  console.error("usage: hash-token.ts <tenantId> <userId> <role> <chat,mcp,admin> [allowed,tools]");
  process.exit(2);
}
const token = randomBytes(32).toString("base64url");
const entry = {
  tokenSha256: hashToken(token),
  tenantId,
  userId,
  role,
  scopes: scopes.split(","),
  ...(tools ? { tools: tools.split(",") } : {}),
};
console.log(`Token (shown once, give it to the client, never commit it):\n${token}\n`);
console.log("Entry for the tokens file:");
console.log(JSON.stringify(entry, null, 2));
