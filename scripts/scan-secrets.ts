// Fails when a tracked file contains something that looks like a credential.
//   npm run scan-secrets
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SECRET_PATTERNS } from "../src/guardrails.ts";

function files(): string[] {
  try {
    return execFileSync("git", ["ls-files"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
  } catch {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (["node_modules", ".git", "data"].includes(name)) continue;
        const p = join(dir, name);
        statSync(p).isDirectory() ? walk(p) : out.push(p);
      }
    };
    walk(".");
    return out;
  }
}

// Test files contain deliberate fake keys.
const ignore = [/^test\//, /^scripts\/scan-secrets\.ts$/, /^src\/guardrails\.ts$/, /\.lock$|package-lock\.json$/];
let found = 0;
for (const file of files()) {
  if (ignore.some((r) => r.test(file))) continue;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  for (const { name, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(text)) {
      console.error(`Possible ${name} in ${file}`);
      found++;
    }
  }
}
if (found) {
  console.error(`${found} possible secret(s) found.`);
  process.exit(1);
}
console.log("No secrets found.");
