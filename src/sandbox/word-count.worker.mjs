// Runs inside the sandbox: reads JSON from stdin, writes JSON to stdout. Plain JavaScript on purpose.
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  const { text } = JSON.parse(raw);
  const words = String(text).trim().split(/\s+/).filter(Boolean).length;
  process.stdout.write(JSON.stringify({ words }));
});
