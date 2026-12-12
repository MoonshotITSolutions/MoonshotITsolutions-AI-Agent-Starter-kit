import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { ConfigError } from "./errors.ts";

// HTTP server entry point: `npm run serve`.
try {
  const config = await loadConfig();
  const missing: string[] = [];
  if (!config.policyFile) missing.push("AGENT_POLICY_FILE (role-based tool permissions are required in server mode)");
  if (!config.tokensFile) missing.push("AGENT_TOKENS_FILE (client credentials are required in server mode)");
  if (missing.length) throw new ConfigError(missing.map((m) => `set ${m}`));

  const app = await buildApp(config);
  app.server.listen(config.port, config.host, () => {
    app.logger.info("server listening", {
      host: config.host,
      port: config.port,
      tls: Boolean(config.tls),
      provider: config.provider.provider,
      store: config.store.kind,
    });
  });

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      app.logger.info("shutting down", { signal });
      app.shutdown().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : `Failed to start: ${(error as Error).message}`);
  process.exit(1);
}
