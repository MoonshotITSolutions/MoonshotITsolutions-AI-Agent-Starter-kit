import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

export type SandboxOptions = {
  /** Absolute path to a plain .mjs worker. It reads JSON on stdin and writes one JSON value to stdout. */
  script: string;
  input: unknown;
  timeoutMs?: number;
  maxOutputBytes?: number;
  maxMemoryMb?: number;
  signal?: AbortSignal;
};

/**
 * Run untrusted code in a separate Node process with Node's permission model:
 * no file reads beyond the script, no file writes, no child processes, no workers,
 * an empty environment, a memory cap, an output cap and a hard timeout.
 *
 * Limits: Node 22 does not restrict network access, so also block egress at the
 * container or network layer (see k8s/networkpolicy.yaml). This is process-level
 * isolation, not a container or a virtual machine.
 */
export function runSandboxed(options: SandboxOptions): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxOut = options.maxOutputBytes ?? 64 * 1024;

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--permission",
        `--allow-fs-read=${options.script}`,
        `--max-old-space-size=${options.maxMemoryMb ?? 64}`,
        options.script,
      ],
      { env: {}, cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] },
    );

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const kill = () => child.kill("SIGKILL");
    const timer = setTimeout(() => {
      kill();
      finish(() => reject(new Error(`Sandboxed tool timed out after ${timeoutMs} ms`)));
    }, timeoutMs);
    const onAbort = () => {
      kill();
      finish(() => reject(options.signal?.reason ?? new Error("Aborted")));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > maxOut) {
        kill();
        finish(() => reject(new Error("Sandboxed tool produced too much output")));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) => {
      finish(() => {
        if (code !== 0) return reject(new Error(`Sandboxed tool failed (exit ${code}): ${stderr.trim().split("\n")[0] ?? ""}`));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("Sandboxed tool returned invalid JSON"));
        }
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(options.input));
  });
}
