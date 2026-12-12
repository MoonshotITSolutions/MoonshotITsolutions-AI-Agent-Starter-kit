// Conventional Commits check, used by the commit-msg hook and by CI.
//   node scripts/check-commit-msg.mjs <file-with-message>   or   echo "feat: x" | node scripts/check-commit-msg.mjs
import { readFileSync } from "node:fs";

export const PATTERN = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w./-]+\))?!?: .{1,100}$/;

export function isValid(message) {
  const first = message.split("\n")[0].trim();
  if (/^(Merge|Revert|fixup!|squash!)/.test(first)) return true;
  return PATTERN.test(first);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const message = readFileSync(process.argv[2] ?? 0, "utf8");
  if (!isValid(message)) {
    console.error('Commit message must look like "type(scope): summary", for example "feat(agent): add approval step".');
    console.error("Types: feat fix docs style refactor perf test build ci chore revert");
    process.exit(1);
  }
}
