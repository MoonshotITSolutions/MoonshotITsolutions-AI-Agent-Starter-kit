// Check that an audit log has not been edited: node --experimental-strip-types scripts/verify-audit.ts <file>
import { AuditLog } from "../src/audit.ts";

const path = process.argv[2];
if (!path) {
  console.error("usage: verify-audit.ts <audit-log-file>");
  process.exit(2);
}
const result = await AuditLog.verify(path).catch((e: Error) => {
  console.error(`Cannot read ${path}: ${e.message}`);
  process.exit(2);
});
console.log(result.ok ? `OK: ${result.entries} entries, chain intact.` : `TAMPERED: chain broken at entry ${result.brokenAt}.`);
process.exit(result.ok ? 0 : 1);
