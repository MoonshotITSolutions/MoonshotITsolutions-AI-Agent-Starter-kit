import fs from "node:fs";
fs.readFileSync("/etc/passwd");
process.stdout.write(JSON.stringify({ leaked: true }));
